import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { env } from './env';
import { ATTRIBUTE_KEYS, blankAttributes, clampAttr, computeOverall, type Attributes } from '../shared/attributes';
import type { PositionGroup } from '../shared/constants';

export interface UserRow {
  id: number;
  username: string;
  display_name: string;
  discord_id: string | null;
  role: 'member' | 'admin';
  can_create_players: number;
  team_id: number | null;
  coach_team_id: number | null;
  suspended: number;
  created_at: string;
}
export interface TeamRow {
  id: number;
  name: string;
  abbr: string;
  primary_color: string;
  secondary_color: string;
  alt_color: string;
  logo: string | null;
  stadium: string;
  depth_chart: string; // json: athlete ids in order
  archived: number;
}
export interface AthleteRow {
  id: number;
  user_id: number | null;
  team_id: number | null;
  name: string;
  number: number;
  position: PositionGroup;
  secondary: PositionGroup | null;
  height: number; // inches
  weight: number; // lbs
  appearance: string; // json
  archetype: string;
  attributes: string; // json
  locked: number;
  archived: number;
  created_at: string;
  updated_at: string;
}

/**
 * Minimal synchronous SQL interface. Implemented by node:sqlite (server/node-db.ts) and by the
 * Cloudflare Durable Object SQLite storage (cloudflare/worker.ts).
 */
export interface SqlStatement {
  get(...params: unknown[]): Record<string, any> | undefined;
  all(...params: unknown[]): Record<string, any>[];
  run(...params: unknown[]): { lastInsertRowid: number | bigint; changes: number | bigint };
}
export interface SqlDb {
  prepare(sql: string): SqlStatement;
  exec(sql: string): void;
}

export let db: SqlDb;

const SCHEMA = `
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL,
      discord_id TEXT,
      role TEXT NOT NULL DEFAULT 'member',
      can_create_players INTEGER NOT NULL DEFAULT 0,
      team_id INTEGER REFERENCES teams(id),
      coach_team_id INTEGER REFERENCES teams(id),
      suspended INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS teams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      abbr TEXT NOT NULL,
      primary_color TEXT NOT NULL DEFAULT '#8b0000',
      secondary_color TEXT NOT NULL DEFAULT '#ffffff',
      alt_color TEXT NOT NULL DEFAULT '#222222',
      logo TEXT,
      stadium TEXT NOT NULL DEFAULT '',
      depth_chart TEXT NOT NULL DEFAULT '[]',
      archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS athletes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id),
      team_id INTEGER REFERENCES teams(id),
      name TEXT NOT NULL,
      number INTEGER NOT NULL DEFAULT 0,
      position TEXT NOT NULL,
      secondary TEXT,
      height INTEGER NOT NULL DEFAULT 72,
      weight INTEGER NOT NULL DEFAULT 200,
      appearance TEXT NOT NULL DEFAULT '{}',
      archetype TEXT NOT NULL DEFAULT '',
      attributes TEXT NOT NULL,
      locked INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS games (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mode TEXT NOT NULL,
      home_team_id INTEGER,
      away_team_id INTEGER,
      home_name TEXT NOT NULL,
      away_name TEXT NOT NULL,
      home_score INTEGER,
      away_score INTEGER,
      status TEXT NOT NULL,
      scheduled_at TEXT,
      lobby_code TEXT,
      summary TEXT,
      settings TEXT,
      started_at TEXT,
      ended_at TEXT,
      reviewed_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS athlete_game_stats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
      athlete_id INTEGER NOT NULL REFERENCES athletes(id),
      team_id INTEGER,
      stats TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      action TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS event_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lobby_code TEXT,
      kind TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS guest_sessions (
      token TEXT PRIMARY KEY,
      key TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
`;

/** Install a driver and create tables. Statements are run one at a time (portable across drivers). */
export function openDb(driver: SqlDb) {
  db = driver;
  for (const stmt of SCHEMA.split(';')) if (stmt.trim()) db.exec(stmt);
  // guest sessions are short-lived conveniences; drop stale ones on start
  db.prepare("DELETE FROM guest_sessions WHERE created_at < datetime('now', '-2 days')").run();
  return db;
}

// ---------------------------------------------------------------- passwords
export function hashPassword(pw: string) {
  const salt = randomBytes(16).toString('hex');
  const h = scryptSync(pw, salt, 64).toString('hex');
  return `${salt}:${h}`;
}
export function verifyPassword(pw: string, stored: string) {
  const [salt, h] = stored.split(':');
  if (!salt || !h) return false;
  const test = scryptSync(pw, salt, 64);
  const ref = Buffer.from(h, 'hex');
  return ref.length === test.length && timingSafeEqual(ref, test);
}

// ---------------------------------------------------------------- settings
export const DEFAULT_LEAGUE_SETTINGS: Record<string, string> = {
  cpu_ovr: '75',
  absent_policy: 'standard',
  allow_guests: '1',
  official_quarter_sec: '300',
  official_play_select_sec: '15',
  official_play_clock_sec: '20',
  official_spectator_delay_sec: '20',
  official_overtime: '1',
};
export function getSetting(key: string): string {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? DEFAULT_LEAGUE_SETTINGS[key] ?? '';
}
export function allSettings(): Record<string, string> {
  const out = { ...DEFAULT_LEAGUE_SETTINGS };
  for (const r of db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]) out[r.key] = r.value;
  return out;
}
export function setSetting(key: string, value: string) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

// ---------------------------------------------------------------- audit
export function audit(userId: number | null, action: string, details: unknown) {
  db.prepare('INSERT INTO audit_log (user_id, action, details) VALUES (?, ?, ?)').run(userId, action, JSON.stringify(details ?? {}));
}
export function logEvent(lobbyCode: string | null, kind: string, text: string) {
  db.prepare('INSERT INTO event_log (lobby_code, kind, text) VALUES (?, ?, ?)').run(lobbyCode, kind, text.slice(0, 500));
}

// ---------------------------------------------------------------- users
export function publicUser(u: UserRow) {
  return {
    id: u.id, username: u.username, displayName: u.display_name, discordId: u.discord_id, role: u.role,
    canCreatePlayers: !!u.can_create_players || u.role === 'admin', teamId: u.team_id, coachTeamId: u.coach_team_id, suspended: !!u.suspended,
  };
}
export function getUser(id: number) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
}
export function getUserByName(username: string) {
  return db.prepare('SELECT * FROM users WHERE username = ?').get(username) as (UserRow & { password_hash: string }) | undefined;
}
export function createSession(userId: number) {
  const token = randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id) VALUES (?, ?)').run(token, userId);
  return token;
}
export function userForToken(token: string | undefined | null): UserRow | undefined {
  if (!token || typeof token !== 'string') return undefined;
  const row = db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?').get(token) as UserRow | undefined;
  return row;
}
export function deleteSession(token: string) {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

// ---------------------------------------------------------------- teams
export function getTeam(id: number | null | undefined) {
  if (id == null) return undefined;
  return db.prepare('SELECT * FROM teams WHERE id = ?').get(id) as TeamRow | undefined;
}
export function listTeams(includeArchived = false) {
  return db.prepare(`SELECT * FROM teams ${includeArchived ? '' : 'WHERE archived = 0'} ORDER BY name`).all() as unknown as TeamRow[];
}
export function teamView(t: TeamRow) {
  return {
    id: t.id, name: t.name, abbr: t.abbr, primary: t.primary_color, secondary: t.secondary_color, alt: t.alt_color,
    logo: t.logo ?? undefined, stadium: t.stadium, archived: !!t.archived, depthChart: JSON.parse(t.depth_chart || '[]') as number[],
  };
}

// ---------------------------------------------------------------- athletes
export function parseAttrs(json: string): Attributes {
  const base = blankAttributes(50);
  try {
    const o = JSON.parse(json);
    for (const k of ATTRIBUTE_KEYS) if (typeof o[k] === 'number') base[k] = clampAttr(o[k]);
  } catch { /* defaults */ }
  return base;
}
export function athleteView(a: AthleteRow) {
  const attrs = parseAttrs(a.attributes);
  return {
    id: a.id, userId: a.user_id, teamId: a.team_id, name: a.name, number: a.number, position: a.position, secondary: a.secondary,
    height: a.height, weight: a.weight, appearance: JSON.parse(a.appearance || '{}'), archetype: a.archetype, attributes: attrs,
    overall: computeOverall(attrs, a.position), secondaryOverall: a.secondary ? computeOverall(attrs, a.secondary) : null,
    locked: !!a.locked, archived: !!a.archived, updatedAt: a.updated_at,
  };
}
export function getAthlete(id: number) {
  return db.prepare('SELECT * FROM athletes WHERE id = ?').get(id) as AthleteRow | undefined;
}
export function athletesForUser(userId: number) {
  return db.prepare('SELECT * FROM athletes WHERE user_id = ? AND archived = 0 ORDER BY id').all(userId) as unknown as AthleteRow[];
}
export function athletesForTeam(teamId: number) {
  return db.prepare('SELECT * FROM athletes WHERE team_id = ? AND archived = 0 ORDER BY position, number').all(teamId) as unknown as AthleteRow[];
}

// ---------------------------------------------------------------- bootstrap
export function ensureAdmin(): { username: string; password: string } | null {
  const exists = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get() as { n: number };
  if (exists.n > 0) return null;
  const username = env('ADMIN_USERNAME') || 'admin';
  const password = env('ADMIN_PASSWORD') || randomBytes(9).toString('base64url');
  db.prepare("INSERT INTO users (username, password_hash, display_name, role, can_create_players) VALUES (?, ?, ?, 'admin', 1)").run(username, hashPassword(password), 'League Admin');
  audit(null, 'bootstrap_admin', { username });
  return { username, password };
}
