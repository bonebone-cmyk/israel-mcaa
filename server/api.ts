import { Router, type NextFunction, type Request, type Response } from './router';
import { randomBytes } from 'node:crypto';
import {
  db, audit, allSettings, athleteView, athletesForTeam, athletesForUser, createSession, deleteSession, getAthlete, getSetting,
  getTeam, getUser, getUserByName, hashPassword, listTeams, publicUser, setSetting, teamView, userForToken, verifyPassword,
  DEFAULT_LEAGUE_SETTINGS, parseAttrs, type AthleteRow, type UserRow,
} from './db';
import { ALL_POSITIONS, type PositionGroup } from '../shared/constants';
import { ATTRIBUTE_KEYS, clampAttr, computeOverall, standardCpuAttributes } from '../shared/attributes';
import { STAT_FIELDS } from './game/stats';
import type { LobbyManager } from './lobby';

export interface GuestSession {
  key: string;
  name: string;
}
/** guest sessions live in the database so they survive restarts / Durable Object evictions */
export const guestSessions = {
  get(token: string): GuestSession | undefined {
    const r = db.prepare('SELECT key, name FROM guest_sessions WHERE token = ?').get(token) as GuestSession | undefined;
    return r ? { key: r.key, name: r.name } : undefined;
  },
  set(token: string, g: GuestSession) {
    db.prepare('INSERT INTO guest_sessions (token, key, name) VALUES (?, ?, ?)').run(token, g.key, g.name);
  },
  delete(token: string) {
    db.prepare('DELETE FROM guest_sessions WHERE token = ?').run(token);
  },
};

const adminCount = () => (db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get() as { n: number }).n;

type AuthedRequest = Request & { user?: UserRow; guest?: GuestSession };

function tokenOf(req: Request) {
  const h = req.headers.authorization;
  if (h?.startsWith('Bearer ')) return h.slice(7);
  return undefined;
}

function auth(req: AuthedRequest, res: Response, next: NextFunction) {
  const u = userForToken(tokenOf(req));
  if (!u) return res.status(401).json({ error: 'Not logged in' });
  req.user = u;
  next();
}
function admin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Administrator permission required' });
  next();
}
function creator(req: AuthedRequest, res: Response, next: NextFunction) {
  if (req.user?.role !== 'admin' && !req.user?.can_create_players) return res.status(403).json({ error: 'Player creator permission required' });
  next();
}

const str = (v: unknown, max = 80) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isPos = (v: unknown): v is PositionGroup => typeof v === 'string' && (ALL_POSITIONS as string[]).includes(v);
const color = (v: unknown, def: string) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : def);

function aggregateStats(rows: { stats: string }[]) {
  const tot: Record<string, number> = {};
  for (const f of STAT_FIELDS) tot[f] = 0;
  for (const r of rows) {
    const s = JSON.parse(r.stats);
    for (const f of STAT_FIELDS) {
      if (f.endsWith('Long')) tot[f] = Math.max(tot[f], s[f] ?? 0);
      else tot[f] += s[f] ?? 0;
    }
  }
  return tot;
}

export function createApi(lobbies: () => LobbyManager) {
  const r = new Router();

  // ------------------------------------------------------------ first-run setup
  // When no administrator exists yet (fresh Cloudflare deploy without ADMIN_PASSWORD), the first visitor
  // creates the admin account. Once an admin exists this endpoint is permanently closed.
  r.get('/setup', (_req, res) => {
    res.json({ needsAdmin: adminCount() === 0 });
  });
  r.post('/setup', (req, res) => {
    if (adminCount() > 0) return res.status(403).json({ error: 'Setup is already complete' });
    const username = str(req.body?.username, 40);
    const password = String(req.body?.password ?? '');
    if (!/^[A-Za-z0-9_.-]{3,40}$/.test(username)) return res.status(400).json({ error: 'Username: 3-40 letters, numbers, _ . -' });
    if (password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    const info = db.prepare("INSERT INTO users (username, password_hash, display_name, role, can_create_players) VALUES (?, ?, ?, 'admin', 1)").run(username, hashPassword(password), str(req.body?.displayName, 40) || 'League Admin');
    audit(Number(info.lastInsertRowid), 'bootstrap_admin', { username, via: 'setup' });
    const token = createSession(Number(info.lastInsertRowid));
    res.json({ token, user: publicUser(getUser(Number(info.lastInsertRowid))!) });
  });

  // ------------------------------------------------------------ auth
  r.post('/auth/login', (req, res) => {
    const u = getUserByName(str(req.body?.username, 40));
    if (!u || !verifyPassword(String(req.body?.password ?? ''), u.password_hash)) return res.status(401).json({ error: 'Invalid username or password' });
    const token = createSession(u.id);
    res.json({ token, user: publicUser(u) });
  });
  r.post('/auth/guest', (req, res) => {
    if (getSetting('allow_guests') !== '1') return res.status(403).json({ error: 'Guest play is disabled by the league administrators' });
    const name = str(req.body?.name, 20).replace(/[^\w .-]/g, '') || 'Guest';
    const token = 'guest_' + randomBytes(18).toString('hex');
    const key = 'g:' + randomBytes(6).toString('hex');
    guestSessions.set(token, { key, name: `${name} (guest)` });
    res.json({ token, guest: { key, name: `${name} (guest)` } });
  });
  r.post('/auth/logout', (req, res) => {
    const t = tokenOf(req);
    if (t) { deleteSession(t); guestSessions.delete(t); }
    res.json({ ok: true });
  });
  r.post('/auth/password', auth, (req: AuthedRequest, res) => {
    const u = getUserByName(req.user!.username)!;
    if (!verifyPassword(String(req.body?.current ?? ''), u.password_hash)) return res.status(400).json({ error: 'Current password is incorrect' });
    const next = String(req.body?.next ?? '');
    if (next.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters' });
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(next), u.id);
    res.json({ ok: true });
  });

  // ------------------------------------------------------------ profile
  r.get('/me', (req, res) => {
    const t = tokenOf(req);
    const g = t ? guestSessions.get(t) : undefined;
    if (g) return res.json({ guest: g });
    const u = userForToken(t);
    if (!u) return res.status(401).json({ error: 'Not logged in' });
    const athletes = athletesForUser(u.id).map((a) => {
      const rows = db.prepare(`SELECT s.stats FROM athlete_game_stats s JOIN games g ON g.id = s.game_id WHERE s.athlete_id = ? AND g.mode = 'official' AND g.status = 'approved'`).all(a.id) as { stats: string }[];
      return { ...athleteView(a), career: aggregateStats(rows), officialGames: rows.length };
    });
    const history = db.prepare(`SELECT DISTINCT g.id, g.mode, g.status, g.home_name, g.away_name, g.home_score, g.away_score, g.ended_at
      FROM games g JOIN athlete_game_stats s ON s.game_id = g.id JOIN athletes a ON a.id = s.athlete_id WHERE a.user_id = ? ORDER BY g.id DESC LIMIT 30`).all(u.id);
    res.json({ user: publicUser(u), team: u.team_id ? teamView(getTeam(u.team_id)!) : null, coachTeam: u.coach_team_id ? teamView(getTeam(u.coach_team_id)!) : null, athletes, history, eligible: !u.suspended });
  });

  r.get('/teams', (_req, res) => {
    res.json(listTeams().map(teamView));
  });
  r.get('/teams/:id', (req, res) => {
    const t = getTeam(Number(req.params.id));
    if (!t) return res.status(404).json({ error: 'Team not found' });
    const games = db.prepare(`SELECT id, mode, status, home_name, away_name, home_score, away_score, ended_at FROM games WHERE (home_team_id = ? OR away_team_id = ?) AND status IN ('approved','unofficial') ORDER BY id DESC LIMIT 30`).all(t.id, t.id);
    const coaches = db.prepare('SELECT id, display_name FROM users WHERE coach_team_id = ?').all(t.id);
    res.json({ ...teamView(t), athletes: athletesForTeam(t.id).map(athleteView), games, coaches });
  });

  r.get('/leaderboards', (_req, res) => {
    const rows = db.prepare(`SELECT s.athlete_id, s.stats, a.name, a.position, a.team_id FROM athlete_game_stats s
      JOIN games g ON g.id = s.game_id JOIN athletes a ON a.id = s.athlete_id WHERE g.mode = 'official' AND g.status = 'approved'`).all() as { athlete_id: number; stats: string; name: string; position: string; team_id: number }[];
    const by = new Map<number, { name: string; position: string; team: string; games: number; rows: { stats: string }[] }>();
    for (const row of rows) {
      let e = by.get(row.athlete_id);
      if (!e) { e = { name: row.name, position: row.position, team: getTeam(row.team_id)?.abbr ?? '', games: 0, rows: [] }; by.set(row.athlete_id, e); }
      e.games++;
      e.rows.push(row);
    }
    const list = [...by.entries()].map(([id, e]) => ({ id, name: e.name, position: e.position, team: e.team, games: e.games, s: aggregateStats(e.rows) }));
    const top = (f: string) => list.filter((x) => x.s[f] > 0).sort((a, b) => b.s[f] - a.s[f]).slice(0, 10).map((x) => ({ id: x.id, name: x.name, team: x.team, value: +x.s[f].toFixed(1), games: x.games }));
    res.json({
      passYds: top('passYds'), passTD: top('passTD'), rushYds: top('rushYds'), rushTD: top('rushTD'), recYds: top('recYds'), rec: top('rec'),
      tackles: top('tackles'), sacks: top('sacks'), ints: top('ints'), fgm: top('fgm'),
    });
  });

  r.get('/games/:id', (req, res) => {
    const g = db.prepare('SELECT * FROM games WHERE id = ?').get(Number(req.params.id)) as Record<string, unknown> | undefined;
    if (!g) return res.status(404).json({ error: 'Game not found' });
    if (g.status === 'pending' || g.status === 'rejected') {
      const u = userForToken(tokenOf(req));
      if (u?.role !== 'admin') return res.json({ ...g, summary: null, note: 'Awaiting administrator approval' });
    }
    res.json({ ...g, summary: g.summary ? JSON.parse(String(g.summary)) : null });
  });

  // ------------------------------------------------------------ coach tools
  r.put('/coach/teams/:id/depth', auth, (req: AuthedRequest, res) => {
    const teamId = Number(req.params.id);
    const u = req.user!;
    if (u.role !== 'admin' && u.coach_team_id !== teamId) return res.status(403).json({ error: 'Only this team\'s coach can set its depth chart' });
    const ids = Array.isArray(req.body?.order) ? req.body.order.map(Number).filter((n: number) => Number.isInteger(n)) : [];
    const valid = new Set(athletesForTeam(teamId).map((a) => a.id));
    const order = ids.filter((i: number) => valid.has(i));
    db.prepare('UPDATE teams SET depth_chart = ? WHERE id = ?').run(JSON.stringify(order), teamId);
    audit(u.id, 'depth_chart', { teamId, order });
    res.json({ ok: true, order });
  });

  // ------------------------------------------------------------ admin: users
  r.get('/admin/users', auth, creator, (_req, res) => {
    res.json((db.prepare('SELECT * FROM users ORDER BY username').all() as unknown as UserRow[]).map(publicUser));
  });
  r.post('/admin/users', auth, admin, (req: AuthedRequest, res) => {
    const username = str(req.body?.username, 32);
    if (!/^[\w.-]{3,32}$/.test(username)) return res.status(400).json({ error: 'Username must be 3-32 letters, numbers, dots, dashes or underscores' });
    if (getUserByName(username)) return res.status(400).json({ error: 'Username already exists' });
    const password = String(req.body?.password || randomBytes(6).toString('base64url'));
    const role = req.body?.role === 'admin' ? 'admin' : 'member';
    const info = db.prepare('INSERT INTO users (username, password_hash, display_name, discord_id, role, can_create_players, team_id, coach_team_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      username, hashPassword(password), str(req.body?.displayName, 40) || username, str(req.body?.discordId, 40) || null, role,
      req.body?.canCreatePlayers ? 1 : 0, req.body?.teamId ? Number(req.body.teamId) : null, req.body?.coachTeamId ? Number(req.body.coachTeamId) : null,
    );
    audit(req.user!.id, 'create_user', { id: info.lastInsertRowid, username, role });
    res.json({ id: Number(info.lastInsertRowid), username, initialPassword: password });
  });
  r.patch('/admin/users/:id', auth, admin, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const u = getUser(id);
    if (!u) return res.status(404).json({ error: 'User not found' });
    const b = req.body ?? {};
    const changes: Record<string, unknown> = {};
    if (b.displayName !== undefined) changes.display_name = str(b.displayName, 40) || u.username;
    if (b.discordId !== undefined) changes.discord_id = str(b.discordId, 40) || null;
    if (b.role !== undefined) changes.role = b.role === 'admin' ? 'admin' : 'member';
    if (b.canCreatePlayers !== undefined) changes.can_create_players = b.canCreatePlayers ? 1 : 0;
    if (b.teamId !== undefined) changes.team_id = b.teamId ? Number(b.teamId) : null;
    if (b.coachTeamId !== undefined) changes.coach_team_id = b.coachTeamId ? Number(b.coachTeamId) : null;
    if (b.suspended !== undefined) changes.suspended = b.suspended ? 1 : 0;
    if (b.password) changes.password_hash = hashPassword(String(b.password));
    const keys = Object.keys(changes);
    if (keys.length) db.prepare(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...(keys.map((k) => changes[k]) as (string | number | null)[]), id);
    audit(req.user!.id, 'update_user', { id, fields: keys.filter((k) => k !== 'password_hash'), passwordReset: !!b.password });
    res.json(publicUser(getUser(id)!));
  });

  // ------------------------------------------------------------ admin: teams
  r.get('/admin/teams', auth, creator, (_req, res) => res.json(listTeams(true).map(teamView)));
  const teamFields = (b: Record<string, unknown>) => ({
    name: str(b.name, 60), abbr: str(b.abbr, 5).toUpperCase(), primary_color: color(b.primary, '#8b0000'), secondary_color: color(b.secondary, '#ffffff'),
    alt_color: color(b.alt, '#222222'), stadium: str(b.stadium, 80),
    logo: typeof b.logo === 'string' && b.logo.startsWith('data:image/') && b.logo.length < 300_000 ? b.logo : undefined,
  });
  r.post('/admin/teams', auth, admin, (req: AuthedRequest, res) => {
    const f = teamFields(req.body ?? {});
    if (!f.name || !f.abbr) return res.status(400).json({ error: 'Name and abbreviation are required' });
    const info = db.prepare('INSERT INTO teams (name, abbr, primary_color, secondary_color, alt_color, stadium, logo) VALUES (?, ?, ?, ?, ?, ?, ?)').run(f.name, f.abbr, f.primary_color, f.secondary_color, f.alt_color, f.stadium, f.logo ?? null);
    audit(req.user!.id, 'create_team', { id: info.lastInsertRowid, ...f, logo: f.logo ? '(uploaded)' : null });
    res.json(teamView(getTeam(Number(info.lastInsertRowid))!));
  });
  r.patch('/admin/teams/:id', auth, admin, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const t = getTeam(id);
    if (!t) return res.status(404).json({ error: 'Team not found' });
    const b = req.body ?? {};
    const f = teamFields({ name: b.name ?? t.name, abbr: b.abbr ?? t.abbr, primary: b.primary ?? t.primary_color, secondary: b.secondary ?? t.secondary_color, alt: b.alt ?? t.alt_color, stadium: b.stadium ?? t.stadium, logo: b.logo });
    const logo = b.logo === null ? null : f.logo ?? t.logo;
    db.prepare('UPDATE teams SET name = ?, abbr = ?, primary_color = ?, secondary_color = ?, alt_color = ?, stadium = ?, logo = ?, archived = ? WHERE id = ?').run(
      f.name, f.abbr, f.primary_color, f.secondary_color, f.alt_color, f.stadium, logo, b.archived === undefined ? t.archived : b.archived ? 1 : 0, id);
    audit(req.user!.id, 'update_team', { id, fields: Object.keys(b).map((k) => (k === 'logo' ? 'logo' : k)) });
    res.json(teamView(getTeam(id)!));
  });

  // ------------------------------------------------------------ admin: athletes (admins + authorized player creators only)
  r.get('/admin/athletes', auth, creator, (req, res) => {
    const archived = req.query.archived === '1';
    const rows = db.prepare(`SELECT * FROM athletes ${archived ? '' : 'WHERE archived = 0'} ORDER BY team_id, position, number`).all() as unknown as AthleteRow[];
    res.json(rows.map(athleteView));
  });
  r.get('/athletes/:id', (req, res) => {
    const a = getAthlete(Number(req.params.id));
    if (!a) return res.status(404).json({ error: 'Athlete not found' });
    res.json(athleteView(a));
  });
  const athleteFields = (b: Record<string, unknown>, prev?: AthleteRow) => {
    const position = isPos(b.position) ? b.position : prev?.position ?? 'WR';
    const secondary = b.secondary === null || b.secondary === '' ? null : isPos(b.secondary) ? b.secondary : prev?.secondary ?? null;
    const attrs = prev ? parseAttrs(prev.attributes) : standardCpuAttributes(position, 70);
    if (b.attributes && typeof b.attributes === 'object') {
      for (const k of ATTRIBUTE_KEYS) {
        const v = (b.attributes as Record<string, unknown>)[k];
        if (typeof v === 'number' && Number.isFinite(v)) attrs[k] = clampAttr(v);
      }
    }
    return {
      name: str(b.name ?? prev?.name, 40), number: Math.max(0, Math.min(99, Math.round(Number(b.number ?? prev?.number ?? 0)))),
      position, secondary, height: Math.max(60, Math.min(90, Math.round(Number(b.height ?? prev?.height ?? 72)))),
      weight: Math.max(140, Math.min(400, Math.round(Number(b.weight ?? prev?.weight ?? 200)))),
      appearance: JSON.stringify(typeof b.appearance === 'object' && b.appearance ? b.appearance : JSON.parse(prev?.appearance ?? '{}')),
      archetype: str(b.archetype ?? prev?.archetype, 40), attributes: JSON.stringify(attrs),
      user_id: b.userId === undefined ? prev?.user_id ?? null : b.userId ? Number(b.userId) : null,
      team_id: b.teamId === undefined ? prev?.team_id ?? null : b.teamId ? Number(b.teamId) : null,
    };
  };
  r.post('/admin/athletes', auth, creator, (req: AuthedRequest, res) => {
    const f = athleteFields(req.body ?? {});
    if (!f.name) return res.status(400).json({ error: 'Athlete name is required' });
    const info = db.prepare('INSERT INTO athletes (user_id, team_id, name, number, position, secondary, height, weight, appearance, archetype, attributes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      f.user_id, f.team_id, f.name, f.number, f.position, f.secondary, f.height, f.weight, f.appearance, f.archetype, f.attributes);
    const a = getAthlete(Number(info.lastInsertRowid))!;
    audit(req.user!.id, 'create_athlete', { id: a.id, name: a.name, position: a.position, ovr: computeOverall(parseAttrs(a.attributes), a.position), userId: a.user_id, teamId: a.team_id });
    res.json(athleteView(a));
  });
  r.patch('/admin/athletes/:id', auth, creator, (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const prev = getAthlete(id);
    if (!prev) return res.status(404).json({ error: 'Athlete not found' });
    const b = req.body ?? {};
    if (lobbies().athleteInLiveOfficialGame(id)) return res.status(409).json({ error: 'This athlete is in a live official game. Builds are locked until the game ends.' });
    const onlyLockChange = Object.keys(b).every((k) => k === 'locked' || k === 'archived');
    if (prev.locked && !onlyLockChange && !(b.locked === false)) return res.status(409).json({ error: 'Build is locked. Unlock it before editing.' });
    if ((b.locked !== undefined || b.archived !== undefined) && req.user!.role !== 'admin' && !req.user!.can_create_players) return res.status(403).json({ error: 'Permission denied' });
    const f = athleteFields(b, prev);
    const before = parseAttrs(prev.attributes);
    const after = JSON.parse(f.attributes);
    const attrChanges: Record<string, [number, number]> = {};
    for (const k of ATTRIBUTE_KEYS) if (before[k] !== after[k]) attrChanges[k] = [before[k], after[k]];
    db.prepare(`UPDATE athletes SET user_id = ?, team_id = ?, name = ?, number = ?, position = ?, secondary = ?, height = ?, weight = ?, appearance = ?, archetype = ?, attributes = ?,
      locked = ?, archived = ?, updated_at = datetime('now') WHERE id = ?`).run(
      f.user_id, f.team_id, f.name || prev.name, f.number, f.position, f.secondary, f.height, f.weight, f.appearance, f.archetype, f.attributes,
      b.locked === undefined ? prev.locked : b.locked ? 1 : 0, b.archived === undefined ? prev.archived : b.archived ? 1 : 0, id);
    audit(req.user!.id, 'update_athlete', { id, name: prev.name, attributeChanges: attrChanges, fields: Object.keys(b).filter((k) => k !== 'attributes') });
    res.json(athleteView(getAthlete(id)!));
  });
  r.post('/admin/athletes/:id/duplicate', auth, creator, (req: AuthedRequest, res) => {
    const prev = getAthlete(Number(req.params.id));
    if (!prev) return res.status(404).json({ error: 'Athlete not found' });
    const info = db.prepare('INSERT INTO athletes (user_id, team_id, name, number, position, secondary, height, weight, appearance, archetype, attributes) VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      prev.team_id, `${prev.name} (copy)`, prev.number, prev.position, prev.secondary, prev.height, prev.weight, prev.appearance, prev.archetype, prev.attributes);
    audit(req.user!.id, 'duplicate_athlete', { from: prev.id, id: info.lastInsertRowid });
    res.json(athleteView(getAthlete(Number(info.lastInsertRowid))!));
  });
  r.post('/admin/athletes/import', auth, creator, (req: AuthedRequest, res) => {
    const list = Array.isArray(req.body) ? req.body : Array.isArray(req.body?.athletes) ? req.body.athletes : null;
    if (!list || list.length > 500) return res.status(400).json({ error: 'Send a JSON array of up to 500 athletes' });
    const created: number[] = [];
    const errors: string[] = [];
    list.forEach((b: Record<string, unknown>, i: number) => {
      const f = athleteFields(b ?? {});
      if (!f.name) { errors.push(`#${i + 1}: missing name`); return; }
      const info = db.prepare('INSERT INTO athletes (user_id, team_id, name, number, position, secondary, height, weight, appearance, archetype, attributes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        f.user_id, f.team_id, f.name, f.number, f.position, f.secondary, f.height, f.weight, f.appearance, f.archetype, f.attributes);
      created.push(Number(info.lastInsertRowid));
    });
    audit(req.user!.id, 'import_athletes', { count: created.length, ids: created });
    res.json({ created: created.length, errors });
  });

  // ------------------------------------------------------------ admin: settings
  r.get('/admin/settings', auth, admin, (_req, res) => res.json(allSettings()));
  r.patch('/admin/settings', auth, admin, (req: AuthedRequest, res) => {
    const b = req.body ?? {};
    const changed: Record<string, string> = {};
    for (const k of Object.keys(DEFAULT_LEAGUE_SETTINGS)) {
      if (b[k] === undefined) continue;
      let v = String(b[k]);
      if (k === 'cpu_ovr') v = String(Math.max(40, Math.min(99, Math.round(Number(v) || 75))));
      if (k === 'absent_policy') v = v === 'athlete' ? 'athlete' : 'standard';
      if (k === 'allow_guests' || k === 'official_overtime') v = v === '1' || v === 'true' ? '1' : '0';
      if (k.endsWith('_sec')) v = String(Math.max(0, Math.min(1800, Math.round(Number(v) || 0))));
      setSetting(k, v);
      changed[k] = v;
    }
    audit(req.user!.id, 'update_settings', changed);
    res.json(allSettings());
  });

  // ------------------------------------------------------------ admin: games
  r.get('/admin/games', auth, admin, (_req, res) => {
    res.json(db.prepare('SELECT id, mode, status, home_team_id, away_team_id, home_name, away_name, home_score, away_score, scheduled_at, lobby_code, started_at, ended_at FROM games ORDER BY id DESC LIMIT 200').all());
  });
  r.post('/admin/games', auth, admin, (req: AuthedRequest, res) => {
    const home = getTeam(Number(req.body?.homeTeamId));
    const away = getTeam(Number(req.body?.awayTeamId));
    if (!home || !away || home.id === away.id) return res.status(400).json({ error: 'Choose two different teams' });
    const result = lobbies().createOfficialLobby(req.user!, home, away, str(req.body?.scheduledAt, 40) || null);
    audit(req.user!.id, 'schedule_official_game', { gameId: result.gameId, code: result.code, home: home.name, away: away.name });
    res.json(result);
  });
  const review = (status: 'approved' | 'rejected') => (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const g = db.prepare('SELECT status FROM games WHERE id = ?').get(id) as { status: string } | undefined;
    if (!g) return res.status(404).json({ error: 'Game not found' });
    if (g.status !== 'pending' && !(g.status === 'approved' && status === 'rejected') && !(g.status === 'rejected' && status === 'approved')) return res.status(400).json({ error: `Game is ${g.status}` });
    db.prepare('UPDATE games SET status = ?, reviewed_by = ? WHERE id = ?').run(status, req.user!.id, id);
    audit(req.user!.id, `game_${status}`, { gameId: id, note: str(req.body?.note, 200) });
    res.json({ ok: true, status });
  };
  r.post('/admin/games/:id/approve', auth, admin, review('approved'));
  r.post('/admin/games/:id/reject', auth, admin, review('rejected'));
  r.get('/admin/games/:id/export.json', auth, admin, (req, res) => {
    const g = db.prepare('SELECT * FROM games WHERE id = ?').get(Number(req.params.id)) as Record<string, unknown> | undefined;
    if (!g) return res.status(404).json({ error: 'Game not found' });
    res.setHeader('Content-Disposition', `attachment; filename="mcaa-game-${g.id}.json"`);
    res.json({ ...g, summary: g.summary ? JSON.parse(String(g.summary)) : null, settings: g.settings ? JSON.parse(String(g.settings)) : null });
  });
  r.get('/admin/games/:id/export.csv', auth, admin, (req, res) => {
    const g = db.prepare('SELECT * FROM games WHERE id = ?').get(Number(req.params.id)) as { id: number; summary: string | null } | undefined;
    if (!g || !g.summary) return res.status(404).json({ error: 'No statistics for this game' });
    const sum = JSON.parse(g.summary) as { lines: { name: string; team: number; registered: boolean; cpu: boolean; dbAthleteId: number | null; pos: string; s: Record<string, number> }[]; teams: { abbr: string }[] };
    const header = ['game_id', 'athlete_id', 'name', 'team', 'position', 'type', ...STAT_FIELDS];
    const lines = sum.lines.map((l) => [g.id, l.dbAthleteId ?? '', `"${l.name.replace(/"/g, '""')}"`, sum.teams[l.team]?.abbr ?? '', l.pos, l.cpu ? 'cpu' : l.registered ? 'registered' : 'guest', ...STAT_FIELDS.map((f) => +(l.s[f] ?? 0).toFixed(2))].join(','));
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="mcaa-game-${g.id}.csv"`);
    res.send([header.join(','), ...lines].join('\n'));
  });
  r.get('/admin/export/stats.csv', auth, admin, (_req, res) => {
    const rows = db.prepare(`SELECT s.game_id, s.athlete_id, a.name, a.position, t.abbr, s.stats FROM athlete_game_stats s JOIN games g ON g.id = s.game_id
      JOIN athletes a ON a.id = s.athlete_id LEFT JOIN teams t ON t.id = s.team_id WHERE g.mode = 'official' AND g.status = 'approved' ORDER BY s.game_id`).all() as { game_id: number; athlete_id: number; name: string; position: string; abbr: string; stats: string }[];
    const header = ['game_id', 'athlete_id', 'name', 'team', 'position', ...STAT_FIELDS];
    const lines = rows.map((r) => { const s = JSON.parse(r.stats); return [r.game_id, r.athlete_id, `"${r.name.replace(/"/g, '""')}"`, r.abbr ?? '', r.position, ...STAT_FIELDS.map((f) => +(s[f] ?? 0).toFixed(2))].join(','); });
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="mcaa-official-stats.csv"');
    res.send([header.join(','), ...lines].join('\n'));
  });
  r.get('/admin/export/stats.json', auth, admin, (_req, res) => {
    const rows = db.prepare(`SELECT s.game_id, s.athlete_id, a.name, a.position, s.team_id, s.stats FROM athlete_game_stats s JOIN games g ON g.id = s.game_id
      JOIN athletes a ON a.id = s.athlete_id WHERE g.mode = 'official' AND g.status = 'approved' ORDER BY s.game_id`).all() as { stats: string }[];
    res.setHeader('Content-Disposition', 'attachment; filename="mcaa-official-stats.json"');
    res.json(rows.map((r) => ({ ...r, stats: JSON.parse(r.stats) })));
  });
  r.get('/admin/audit', auth, admin, (_req, res) => {
    res.json(db.prepare('SELECT a.*, u.username FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 300').all());
  });
  r.get('/admin/logs', auth, admin, (_req, res) => {
    res.json(db.prepare('SELECT * FROM event_log ORDER BY id DESC LIMIT 500').all());
  });
  return r;
}

export function resolveToken(token: string | undefined): { user?: UserRow; guest?: GuestSession } {
  if (!token) return {};
  const g = guestSessions.get(token);
  if (g) return { guest: g };
  const user = userForToken(token);
  return user ? { user } : {};
}
