import { randomBytes } from 'node:crypto';
import type { RtHub as Server, RtSocket as Socket } from './rt';
import { env } from './env';
import {
  DEFAULT_GAMEPLAN, DEFAULT_SETTINGS, COACH_PRESETS, QUICK_CALLOUTS, OFFENSE_GAMEPLANS, DEFENSE_GAMEPLANS, FOURTH_DOWN_PHILOSOPHIES,
  ALL_POSITIONS, type GameSettings, type Gameplan, type PositionGroup, type TeamIndex,
} from '../shared/constants';
import { computeOverall, standardCpuAttributes } from '../shared/attributes';
import { OFF_FORMATIONS, DEF_FORMATIONS } from '../shared/playbook';
import type { ChatMsg, LobbyMemberView, LobbyView, TeamInfo } from '../shared/protocol';
import { Game, type GameHooks } from './game/Game';
import type { RosterEntry, UserKey } from './game/types';
import type { GameSummary } from './game/summary';
import {
  db, athletesForTeam, getAthlete, getSetting, getTeam, getUser, logEvent, parseAttrs, type TeamRow, type UserRow,
} from './db';
import { resolveToken } from './api';

type LobbyType = 'exhibition' | 'practice' | 'official';
type Role = 'athlete' | 'coach' | 'spectator';

interface Member {
  key: UserKey;
  userId: number | null;
  name: string;
  guest: boolean;
  admin: boolean;
  role: Role;
  team: TeamIndex | null;
  athleteId: number | null; // db athlete
  guestPos: PositionGroup | null;
  ready: boolean;
  connected: boolean;
  socketId: string | null;
  vote: UserKey | null;
  chatTimes: number[];
  muted: Set<UserKey>;
  inputTimes: number[];
  pressTimes: number[];
  disconnectedAt: number;
}

interface TeamSlot extends TeamInfo {
  id: number | null;
}

const ELECTION_SEC = 20;
const SIM_SPEED = Math.max(1, Math.min(20, Math.round(Number(env('MCAA_SIM_SPEED') ?? 1)) || 1));
const GAMEPLAN_SEC = 15;
const POST_LINGER_MS = 30 * 60 * 1000;

const genericTeams = (): [TeamSlot, TeamSlot] => [
  { id: null, name: 'Home', abbr: 'HOME', primary: '#1d4ed8', secondary: '#ffffff', stadium: 'MCAA Exhibition Field' },
  { id: null, name: 'Away', abbr: 'AWAY', primary: '#b91c1c', secondary: '#f5f5f5' },
];
const teamSlot = (t: TeamRow): TeamSlot => ({ id: t.id, name: t.name, abbr: t.abbr, primary: t.primary_color, secondary: t.secondary_color, logo: t.logo ?? undefined, stadium: t.stadium });

const SKIN_NAMES = ['light', 'tan', 'brown', 'dark', 'fair']; // indexes match client sprite skin palette
function skinOf(appearance: string): number | undefined {
  try {
    const i = SKIN_NAMES.indexOf(JSON.parse(appearance || '{}').skin);
    return i >= 0 ? i : undefined;
  } catch {
    return undefined;
  }
}

function sanitizeText(s: unknown, max: number) {
  return typeof s === 'string' ? s.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '';
}

export class Lobby {
  code: string;
  name: string;
  type: LobbyType;
  visibility: 'public' | 'private';
  hostKey: UserKey;
  phase: LobbyView['phase'] = 'lobby';
  teams: [TeamSlot, TeamSlot];
  members = new Map<UserKey, Member>();
  settings: GameSettings;
  settingsLocked: boolean;
  gameplans: [Gameplan, Gameplan] = [{ ...DEFAULT_GAMEPLAN }, { ...DEFAULT_GAMEPLAN }];
  officialGameId?: number;
  game: Game | null = null;
  phaseEndsAt = 0;
  captains: [{ c: UserKey | null; a: UserKey | null; votes: Map<UserKey, number> }, { c: UserKey | null; a: UserKey | null; votes: Map<UserKey, number> }] | null = null;
  spectatorQueue: { at: number; ev: string; data: unknown }[] = [];
  summary: GameSummary | null = null;
  createdAt = Date.now();
  endedAt = 0;
  chatLog: ChatMsg[] = [];

  constructor(private mgr: LobbyManager, opts: { code: string; name: string; type: LobbyType; visibility: 'public' | 'private'; hostKey: UserKey; teams?: [TeamSlot, TeamSlot]; settings?: Partial<GameSettings>; locked?: boolean; officialGameId?: number }) {
    this.code = opts.code;
    this.name = opts.name;
    this.type = opts.type;
    this.visibility = opts.visibility;
    this.hostKey = opts.hostKey;
    this.teams = opts.teams ?? genericTeams();
    this.settings = { ...DEFAULT_SETTINGS, ...(opts.settings ?? {}) };
    this.settingsLocked = !!opts.locked;
    this.officialGameId = opts.officialGameId;
  }

  get io() {
    return this.mgr.io;
  }
  room(suffix = '') {
    return `L:${this.code}${suffix}`;
  }

  // -------------------------------------------------------------- views
  view(): LobbyView {
    const members: LobbyMemberView[] = [...this.members.values()].map((m) => {
      const a = m.athleteId ? getAthlete(m.athleteId) : undefined;
      const pos = a ? a.position : m.guestPos ?? undefined;
      const cap = this.captains && m.team !== null ? (this.captains[m.team].c === m.key ? 'C' : this.captains[m.team].a === m.key ? 'A' : undefined) : undefined;
      return {
        userId: m.key, name: m.name, role: m.role, team: m.team, athleteId: a?.id, athleteName: a ? `${a.name} #${a.number}` : m.guestPos ? `${m.guest ? 'Guest' : 'Standard'} ${m.guestPos}` : undefined,
        position: pos, secondary: a?.secondary ?? null, ovr: a ? computeOverall(parseAttrs(a.attributes), a.position) : m.guestPos ? this.cpuOvr() : undefined,
        ready: m.ready, connected: m.connected, guest: m.guest, isHost: m.key === this.hostKey, captain: cap,
      };
    });
    return {
      code: this.code, name: this.name, type: this.type, visibility: this.visibility, phase: this.phase, teams: this.teams, members,
      settings: this.settings, settingsLocked: this.settingsLocked, gameplans: this.gameplans, cpuFill: this.cpuFillPreview(),
      electionEndsAt: this.phase === 'election' || this.phase === 'ingame' ? this.phaseEndsAt : undefined, hostId: this.hostKey, officialGameId: this.officialGameId,
    };
  }

  cpuOvr() {
    return Number(getSetting('cpu_ovr')) || 75;
  }

  /** positions in a base offense (Singleback) and base defense (4-3) that will be CPU-filled */
  cpuFillPreview(): [string[], string[]] {
    const out: [string[], string[]] = [[], []];
    for (const t of [0, 1] as TeamIndex[]) {
      const pool = [...this.members.values()].filter((m) => m.team === t && m.role === 'athlete' && m.connected).map((m) => {
        const a = m.athleteId ? getAthlete(m.athleteId) : undefined;
        return { pos: a?.position ?? m.guestPos, sec: a?.secondary ?? null };
      });
      const fill = (slots: { pos: string }[]) => {
        const used = new Set<number>();
        const cpu: string[] = [];
        for (const s of slots) {
          const i = pool.findIndex((p, idx) => !used.has(idx) && (p.pos === s.pos || p.sec === s.pos));
          if (i >= 0) used.add(i);
          else cpu.push(s.pos);
        }
        return cpu;
      };
      const off = fill(OFF_FORMATIONS.singleback.slots);
      const def = fill(DEF_FORMATIONS['43'].slots);
      out[t] = [...off.map((p) => `OFF ${p}`), ...def.map((p) => `DEF ${p}`)];
    }
    return out;
  }

  broadcastView() {
    this.io.to(this.room()).emit('lobby:view', this.view());
    this.mgr.broadcastList();
  }

  sendYou(m: Member) {
    if (!m.socketId) return;
    let gid: number | null = null;
    if (this.game && m.role === 'athlete') gid = this.game.rosterEntry(m.key)?.gid ?? null;
    const capt = this.captains && m.team !== null ? (this.captains[m.team].c === m.key ? 'C' : this.captains[m.team].a === m.key ? 'A' : null) : null;
    this.io.to(m.socketId).emit('game:you', { key: m.key, role: m.role, team: m.team, gid, captain: capt, isHost: m.key === this.hostKey });
  }

  // -------------------------------------------------------------- membership
  join(sock: Socket, ident: { key: UserKey; name: string; guest: boolean; user?: UserRow }) {
    let m = this.members.get(ident.key);
    if (!m) {
      if (this.members.size >= 60) return 'Lobby is full';
      m = {
        key: ident.key, userId: ident.user?.id ?? null, name: ident.name, guest: ident.guest, admin: ident.user?.role === 'admin',
        role: 'spectator', team: null, athleteId: null, guestPos: null, ready: false, connected: true, socketId: sock.id, vote: null,
        chatTimes: [], muted: new Set(), inputTimes: [], pressTimes: [], disconnectedAt: 0,
      };
      // sensible defaults: official lobbies auto-seat rostered members/coaches
      if (ident.user && this.phase === 'lobby') {
        const u = ident.user;
        const ti = this.teams.findIndex((t) => t.id !== null && (t.id === u.team_id || t.id === u.coach_team_id));
        if (ti >= 0) {
          const t = ti as TeamIndex;
          if (this.teams[t].id === u.coach_team_id) { m.role = 'coach'; m.team = t; }
          else {
            const mine = db.prepare('SELECT id FROM athletes WHERE user_id = ? AND team_id = ? AND archived = 0 ORDER BY id LIMIT 1').get(u.id, this.teams[t].id) as { id: number } | undefined;
            if (mine) { m.role = 'athlete'; m.team = t; m.athleteId = mine.id; }
          }
          if (m.role !== 'spectator' && this.eligibilityError(m)) { m.role = 'spectator'; m.team = null; m.athleteId = null; }
        }
      }
      this.members.set(m.key, m);
    } else {
      // duplicate login / reconnection: the newest socket wins
      if (m.socketId && m.socketId !== sock.id) {
        const old = this.io.sockets.get(m.socketId);
        if (old) {
          old.emit('session:kicked', 'You connected from another window. Only one connection per account is allowed.');
          old.leave(this.room()); old.leave(this.room(':t0')); old.leave(this.room(':t1')); old.leave(this.room(':spec'));
          (old.data as SockData).lobby = null;
        }
      }
      m.socketId = sock.id;
      if (!m.connected) {
        m.connected = true;
        if (this.game) this.game.setConnected(m.key, true);
      }
    }
    (sock.data as SockData).lobby = this.code;
    sock.join(this.room());
    this.joinRooms(sock, m);
    this.broadcastView();
    this.sendYou(m);
    sock.emit('chat:history', this.chatLog.filter((c) => c.channel === 'lobby' || c.channel === 'system' || (c.channel === 'team' && c.team === m!.team && m!.role !== 'spectator')).slice(-40));
    if (this.game) this.sendGameCatchup(sock, m);
    if (this.phase === 'post' && this.summary) sock.emit('game:final', this.summary);
    return null;
  }

  joinRooms(sock: Socket, m: Member) {
    for (const r of [':t0', ':t1', ':spec', ':play', ':c0', ':c1']) sock.leave(this.room(r));
    if (m.role === 'spectator' || m.team === null) sock.join(this.room(':spec'));
    else {
      sock.join(this.room(`:t${m.team}`));
      sock.join(this.room(':play'));
      if (m.role === 'coach') sock.join(this.room(`:c${m.team}`));
    }
  }

  socketOf(m: Member) {
    return m.socketId ? this.io.sockets.get(m.socketId) : undefined;
  }

  leave(key: UserKey) {
    const m = this.members.get(key);
    if (!m) return;
    const s = this.socketOf(m);
    if (s) {
      for (const r of ['', ':t0', ':t1', ':spec', ':play', ':c0', ':c1']) s.leave(this.room(r));
      (s.data as SockData).lobby = null;
    }
    if (this.game || this.phase === 'election') {
      // keep membership so they can come back; they are simply disconnected
      m.connected = false;
      m.socketId = null;
      m.disconnectedAt = Date.now();
      if (this.game) this.game.setConnected(m.key, false);
    } else {
      this.members.delete(key);
      if (this.hostKey === key) {
        const next = [...this.members.values()].find((x) => x.connected && !x.guest) ?? [...this.members.values()].find((x) => x.connected);
        if (next) this.hostKey = next.key;
      }
    }
    this.broadcastView();
  }

  disconnected(key: UserKey, socketId: string) {
    const m = this.members.get(key);
    if (!m || m.socketId !== socketId) return;
    m.connected = false;
    m.socketId = null;
    m.disconnectedAt = Date.now();
    if (this.game) this.game.setConnected(key, false);
    if (this.phase === 'lobby') {
      m.ready = false;
    }
    this.broadcastView();
  }

  eligibilityError(m: Member): string | null {
    if (m.role === 'spectator') return null;
    if (m.team === null) return 'Choose a team';
    const user = m.userId ? getUser(m.userId) : undefined;
    if (user?.suspended) return 'Your account is suspended from league play';
    const teamId = this.teams[m.team].id;
    if (m.role === 'coach') {
      if (this.type === 'official' && !(user && (user.coach_team_id === teamId || user.role === 'admin'))) return 'Only the team\'s assigned coach can coach an official game';
      if ([...this.members.values()].some((x) => x !== m && x.role === 'coach' && x.team === m.team)) return 'This team already has a coach';
      return null;
    }
    // athlete
    if (m.guest || !m.athleteId) {
      // guests, and members without an assigned athlete, play exhibitions/practice at the standardized rating
      if (this.type === 'official') return m.guest ? 'Guests cannot play in official games' : 'Choose one of your athletes (official games need an admin-built athlete)';
      if (!m.guestPos) return 'Choose a position';
      return null;
    }
    const a = getAthlete(m.athleteId);
    if (!a || a.archived || a.user_id !== m.userId) return 'That athlete is not assigned to you';
    if (this.type === 'official') {
      if (a.team_id !== teamId) return `${a.name} is not on ${this.teams[m.team].name}'s roster`;
      if (!a.locked) return `${a.name}'s build must be locked by an administrator before official games`;
    }
    return null;
  }

  setRole(m: Member, role: Role, team: TeamIndex | null) {
    if (this.phase !== 'lobby') return 'Teams are locked once the game begins';
    const prev = { role: m.role, team: m.team };
    m.role = role;
    m.team = role === 'spectator' ? null : team;
    m.ready = false;
    if (role === 'athlete' && !m.athleteId && !m.guest && m.userId) {
      const mine = db.prepare('SELECT id, team_id FROM athletes WHERE user_id = ? AND archived = 0 ORDER BY id').all(m.userId) as { id: number; team_id: number | null }[];
      const pick = mine.find((x) => x.team_id !== null && x.team_id === this.teams[team ?? 0].id) ?? mine[0];
      if (pick) m.athleteId = pick.id;
    }
    if (role === 'athlete' && !m.athleteId && !m.guestPos) m.guestPos = 'WR';
    if (role === 'coach') {
      const err = this.eligibilityError(m);
      if (err) { m.role = prev.role; m.team = prev.team; return err; }
    }
    const s = this.socketOf(m);
    if (s) this.joinRooms(s, m);
    this.broadcastView();
    this.sendYou(m);
    return null;
  }

  // -------------------------------------------------------------- start / election / gameplans
  canStart(): string | null {
    const humans = [...this.members.values()].filter((m) => m.role !== 'spectator' && m.connected);
    if (!humans.length) return 'At least one athlete or coach is required';
    for (const m of humans) {
      const err = this.eligibilityError(m);
      if (err) return `${m.name}: ${err}`;
      if (!m.ready && m.key !== this.hostKey) return `${m.name} is not ready`;
    }
    if (this.type === 'practice') return null;
    return null;
  }

  beginElection() {
    // non-ready / disconnected seats are dropped back to spectators
    for (const m of this.members.values()) if (m.role !== 'spectator' && !m.connected) { m.role = 'spectator'; m.team = null; }
    this.phase = 'election';
    this.phaseEndsAt = Date.now() + ELECTION_SEC * 1000;
    this.captains = [{ c: null, a: null, votes: new Map() }, { c: null, a: null, votes: new Map() }];
    for (const m of this.members.values()) m.vote = null;
    this.systemChat('Captain election has started. Every athlete gets one vote (you may vote for yourself). Coaches do not vote.');
    this.broadcastView();
    logEvent(this.code, 'election', 'Captain election started');
    // skip quickly if nobody can vote
    this.maybeFinishElection();
  }

  vote(m: Member, target: UserKey) {
    if (this.phase !== 'election' || m.role !== 'athlete' || m.team === null) return 'Only athletes vote during the election';
    const t = this.members.get(target);
    if (!t || t.role !== 'athlete' || t.team !== m.team) return 'You can only vote for an athlete on your team';
    m.vote = target;
    this.broadcastView();
    this.maybeFinishElection();
    return null;
  }

  voteStatus() {
    const out: [{ key: UserKey; votes: number }[], { key: UserKey; votes: number }[]] = [[], []];
    for (const t of [0, 1] as TeamIndex[]) {
      const voters = [...this.members.values()].filter((m) => m.role === 'athlete' && m.team === t);
      const cnt = new Map<UserKey, number>();
      for (const v of voters) if (v.vote) cnt.set(v.vote, (cnt.get(v.vote) ?? 0) + 1);
      out[t] = voters.map((v) => ({ key: v.key, votes: cnt.get(v.key) ?? 0 }));
    }
    return out;
  }

  maybeFinishElection() {
    if (this.phase !== 'election') return;
    const athletes = [...this.members.values()].filter((m) => m.role === 'athlete' && m.connected);
    const allVoted = athletes.every((m) => m.vote);
    if (allVoted || Date.now() >= this.phaseEndsAt) this.finishElection();
  }

  finishElection() {
    const status = this.voteStatus();
    for (const t of [0, 1] as TeamIndex[]) {
      const cap = this.captains![t];
      const list = status[t].map((x) => ({ ...x, r: Math.random() }));
      for (const x of list) cap.votes.set(x.key, x.votes);
      if (list.length === 1) cap.c = list[0].key; // a lone human becomes captain automatically
      else if (list.length > 1) {
        list.sort((a, b) => b.votes - a.votes || a.r - b.r); // random tiebreak
        cap.c = list[0].key;
        cap.a = list[1].key;
      }
      const cn = cap.c ? this.members.get(cap.c)?.name : null;
      const an = cap.a ? this.members.get(cap.a)?.name : null;
      this.systemChat(cn ? `${this.teams[t].name} captain: ${cn}${an ? `; alternate: ${an}` : ''}.` : `${this.teams[t].name} has no human athletes — CPU leadership will make decisions.`);
    }
    this.phase = 'ingame';
    this.phaseEndsAt = Date.now() + GAMEPLAN_SEC * 1000;
    this.gameplanStage = true;
    this.systemChat(`Gameplan selection: coaches (or captains, if a team has no coach) have ${GAMEPLAN_SEC} seconds to choose the team gameplan.`);
    this.broadcastView();
    for (const m of this.members.values()) this.sendYou(m);
    this.io.to(this.room()).emit('lobby:gameplanStage', { endsAt: this.phaseEndsAt });
  }
  gameplanStage = false;

  gameplanAuthority(m: Member, t: TeamIndex) {
    if (m.team !== t) return false;
    if (m.role === 'coach') return true;
    const hasCoach = [...this.members.values()].some((x) => x.role === 'coach' && x.team === t && x.connected);
    if (hasCoach) return false;
    if (this.game) return this.game.callers[t].userKey === m.key;
    return this.captains?.[t].c === m.key || this.captains?.[t].a === m.key;
  }

  setGameplan(m: Member, t: TeamIndex, gp: Partial<Gameplan>) {
    const clean: Partial<Gameplan> = {};
    if (gp.offense && (OFFENSE_GAMEPLANS as readonly string[]).includes(gp.offense)) clean.offense = gp.offense;
    if (gp.defense && (DEFENSE_GAMEPLANS as readonly string[]).includes(gp.defense)) clean.defense = gp.defense;
    if (gp.fourthDown && (FOURTH_DOWN_PHILOSOPHIES as readonly string[]).includes(gp.fourthDown)) clean.fourthDown = gp.fourthDown;
    if (this.phase === 'lobby' && m.role === 'coach' && m.team === t) {
      this.gameplans[t] = { ...this.gameplans[t], ...clean };
    } else if (this.gameplanAuthority(m, t)) {
      if (this.game) {
        if (!this.game.setGameplan(m.key, t, clean) && m.role === 'coach') return 'Gameplan changes are only allowed at dead balls';
        if (this.game.coaches[t]?.userKey !== m.key && this.game.callers[t].userKey !== m.key) return 'Only the coach or play caller can change the gameplan';
        this.gameplans[t] = { ...this.game.gameplans[t] };
      } else this.gameplans[t] = { ...this.gameplans[t], ...clean };
    } else return 'Only the coach (or captain when there is no coach) can set the gameplan';
    this.io.to(this.room(`:t${t}`)).emit('team:gameplan', { team: t, gameplan: this.gameplans[t] });
    this.broadcastView();
    return null;
  }

  // -------------------------------------------------------------- game construction
  buildRosters(): [RosterEntry[], RosterEntry[]] {
    const rosters: [RosterEntry[], RosterEntry[]] = [[], []];
    let gid = 1;
    const cpuOvr = this.cpuOvr();
    for (const t of [0, 1] as TeamIndex[]) {
      const present = [...this.members.values()].filter((m) => m.role === 'athlete' && m.team === t);
      for (const m of present) {
        if (m.guest || !m.athleteId) {
          const pos = m.guestPos ?? 'WR';
          rosters[t].push({
            userKey: m.key, userName: m.name, guest: true, dbAthleteId: null, athleteName: m.name.replace(' (guest)', ''), number: 10 + gid,
            pos, secondary: null, attrs: standardCpuAttributes(pos, cpuOvr), connected: m.connected, benched: false, gid: gid++,
          });
          continue;
        }
        const a = getAthlete(m.athleteId)!;
        rosters[t].push({
          userKey: m.key, userName: m.name, guest: false, dbAthleteId: a.id, athleteName: a.name, number: a.number, pos: a.position,
          secondary: a.secondary, attrs: parseAttrs(a.attributes), connected: m.connected, benched: false, gid: gid++, skin: skinOf(a.appearance),
        });
      }
      // official games with the 'athlete' absent policy: absent rostered athletes play under CPU control with their own ratings
      const teamId = this.teams[t].id;
      if (this.type === 'official' && teamId && getSetting('absent_policy') === 'athlete') {
        for (const a of athletesForTeam(teamId)) {
          if (!a.locked || rosters[t].some((r) => r.dbAthleteId === a.id)) continue;
          rosters[t].push({
            userKey: `absent:${a.id}`, userName: a.name, guest: false, dbAthleteId: a.id, athleteName: a.name, number: a.number, pos: a.position,
            secondary: a.secondary, attrs: parseAttrs(a.attributes), connected: false, benched: false, gid: gid++, skin: skinOf(a.appearance),
          });
        }
      }
      // depth chart order from the team record
      if (teamId) {
        const order = (JSON.parse(getTeam(teamId)?.depth_chart || '[]') as number[]);
        rosters[t].sort((x, y) => {
          const ix = x.dbAthleteId ? order.indexOf(x.dbAthleteId) : -1;
          const iy = y.dbAthleteId ? order.indexOf(y.dbAthleteId) : -1;
          return (ix < 0 ? 999 : ix) - (iy < 0 ? 999 : iy);
        });
      }
    }
    return rosters;
  }

  startGame() {
    const rosters = this.buildRosters();
    const hooks: GameHooks = {
      state: (msg) => this.emitAll('game:state', msg),
      field: (list) => this.emitAll('game:field', list),
      assign: (team, msg) => this.io.to(this.room(`:t${team}`)).emit('game:assign', msg),
      callForBall: (team, id) => this.io.to(this.room(`:t${team}`)).emit('game:callball', { id }),
      menu: (team, callerKey, msg) => {
        const g = this.game!;
        const caller = g.callers[team];
        // only the play caller sees options; teammates (and coach) see who is calling
        for (const m of this.members.values()) {
          if (m.team !== team || !m.socketId) continue;
          if (msg && callerKey && m.key === callerKey) this.io.to(m.socketId).emit('game:menu', msg);
          else this.io.to(m.socketId).emit('game:menu', null);
        }
        this.io.to(this.room(`:t${team}`)).emit('game:caller', { team, name: caller.name, type: caller.type, waiting: !!msg });
      },
      event: (text, kind) => {
        logEvent(this.code, kind, text);
        this.emitAll('game:event', { text, kind });
      },
      sound: (name) => this.emitAll('game:sound', name),
      final: (summary) => this.onFinal(summary),
    };
    const cpuOvr = this.cpuOvr();
    const absent = (getSetting('absent_policy') === 'athlete' ? 'athlete' : 'standard') as 'standard' | 'athlete';
    const game = new Game({ settings: this.settings, teams: [this.teams[0], this.teams[1]], rosters, cpuOvr, absentPolicy: this.type === 'official' ? absent : 'standard', hooks });
    for (const t of [0, 1] as TeamIndex[]) {
      const coach = [...this.members.values()].find((m) => m.role === 'coach' && m.team === t);
      if (coach) game.coaches[t] = { userKey: coach.key, name: coach.name, connected: coach.connected };
      game.captains[t] = this.captains![t];
      game.gameplans[t] = { ...this.gameplans[t] };
    }
    this.game = game;
    this.gameplanStage = false;
    this.phaseEndsAt = 0;
    if (this.type === 'official' && this.officialGameId) {
      db.prepare("UPDATE games SET status = 'live', started_at = datetime('now'), settings = ? WHERE id = ?").run(JSON.stringify(this.settings), this.officialGameId);
    }
    logEvent(this.code, 'start', `Game started: ${this.teams[0].name} vs ${this.teams[1].name}`);
    game.start();
    for (const m of this.members.values()) this.sendYou(m);
    this.broadcastView();
  }

  /** Players get events immediately; spectators get them after the broadcast delay. */
  emitAll(ev: string, data: unknown) {
    this.io.to(this.room(':play')).emit(ev, data);
    const delay = this.settings.spectatorDelaySec;
    if (delay > 0) this.spectatorQueue.push({ at: Date.now() + delay * 1000, ev, data });
    else this.io.to(this.room(':spec')).emit(ev, data);
  }

  sendGameCatchup(sock: Socket, m: Member) {
    const g = this.game!;
    const spec = m.role === 'spectator' || m.team === null;
    if (spec && this.settings.spectatorDelaySec > 0) {
      sock.emit('game:delayed', this.settings.spectatorDelaySec);
      return; // they will receive the delayed stream
    }
    sock.emit('game:state', g.stateMsg());
    sock.emit('game:field', g.phase === 'presnap' || g.phase === 'live' ? g.fieldList() : []);
    if (!spec && m.team !== null) {
      const caller = g.callers[m.team];
      sock.emit('game:caller', { team: m.team, name: caller.name, type: caller.type, waiting: g.phase === 'play_select' && !g.calls[m.team] });
      if (g.phase === 'play_select' && !g.calls[m.team] && caller.userKey === m.key) sock.emit('game:menu', g.buildMenu(m.team));
      sock.emit('team:gameplan', { team: m.team, gameplan: g.gameplans[m.team] });
    }
  }

  tick(now: number) {
    if (this.phase === 'election') this.maybeFinishElection();
    else if (this.phase === 'ingame' && this.gameplanStage) {
      if (now >= this.phaseEndsAt) this.startGame();
    } else if (this.phase === 'ingame' && this.game && !this.game.finished) {
      const g = this.game;
      // MCAA_SIM_SPEED > 1 fast-forwards the simulation (automated tests only)
      for (let i = 0; i < SIM_SPEED && !g.finished; i++) g.tick();
      // one snapshot per server tick
      if (!g.finished) this.emitAll('game:snap', g.snapshot());
    }
    // release delayed spectator data
    while (this.spectatorQueue.length && this.spectatorQueue[0].at <= now) {
      const e = this.spectatorQueue.shift()!;
      this.io.to(this.room(':spec')).emit(e.ev, e.data);
    }
  }

  onFinal(summary: GameSummary) {
    this.summary = summary;
    this.phase = 'post';
    this.endedAt = Date.now();
    // persist
    let status: string | null = null;
    if (this.type === 'official') status = 'pending';
    else if (this.type === 'exhibition') status = 'unofficial';
    if (status) {
      let id = this.officialGameId;
      const summaryJson = JSON.stringify(summary);
      if (id) {
        db.prepare("UPDATE games SET status = ?, home_score = ?, away_score = ?, summary = ?, ended_at = datetime('now') WHERE id = ?").run(status, summary.score[0], summary.score[1], summaryJson, id);
      } else {
        const info = db.prepare("INSERT INTO games (mode, home_team_id, away_team_id, home_name, away_name, home_score, away_score, status, lobby_code, summary, settings, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', ?), datetime('now'))").run(
          this.type, this.teams[0].id, this.teams[1].id, this.teams[0].name, this.teams[1].name, summary.score[0], summary.score[1], status, this.code, summaryJson, JSON.stringify(this.settings), `-${summary.durationSec} seconds`);
        id = Number(info.lastInsertRowid);
      }
      // registered athletes only — CPU replacements are never credited to an athlete
      const ins = db.prepare('INSERT INTO athlete_game_stats (game_id, athlete_id, team_id, stats) VALUES (?, ?, ?, ?)');
      for (const l of summary.lines) if (l.registered && l.dbAthleteId && !l.cpu) ins.run(id, l.dbAthleteId, this.teams[l.team].id, JSON.stringify(l.s));
      (summary as GameSummary & { gameId?: number; status?: string }).gameId = id;
      (summary as GameSummary & { status?: string }).status = status;
    }
    logEvent(this.code, 'final', `Final: ${summary.teams[0].abbr} ${summary.score[0]} - ${summary.score[1]} ${summary.teams[1].abbr}`);
    this.emitAll('game:final', summary);
    this.broadcastView();
  }

  coachRoster(t: TeamIndex): CoachRosterEntry[] {
    return (this.game?.rosters[t] ?? []).map((r) => ({ gid: r.gid, name: r.athleteName, pos: r.pos, secondary: r.secondary, benched: r.benched, connected: r.connected, human: !r.userKey.startsWith('absent:') }));
  }

  // -------------------------------------------------------------- chat
  rateLimited(m: Member, windowMs: number, max: number) {
    const now = Date.now();
    m.chatTimes = m.chatTimes.filter((t) => now - t < windowMs);
    if (m.chatTimes.length >= max) return true;
    m.chatTimes.push(now);
    return false;
  }

  systemChat(text: string) {
    const msg: ChatMsg = { channel: 'system', from: 'MCAA', text, t: Date.now() };
    this.chatLog.push(msg);
    if (this.chatLog.length > 200) this.chatLog.shift();
    this.io.to(this.room()).emit('chat', msg);
  }

  chat(m: Member, channel: 'team' | 'lobby', text: string) {
    text = sanitizeText(text, 200);
    if (!text) return null;
    if (this.rateLimited(m, 10_000, 6)) return 'Slow down — too many messages';
    if (channel === 'team' && (m.team === null || m.role === 'spectator')) channel = 'lobby';
    // spectators in a delayed official broadcast cannot chat into the live game
    if (channel === 'lobby' && this.game && !this.game.finished && (m.role === 'spectator') && this.settings.spectatorDelaySec > 0) return 'Spectator chat is disabled during delayed official broadcasts';
    const msg: ChatMsg = { channel, from: m.name, text, team: m.team ?? undefined, t: Date.now() };
    this.chatLog.push(msg);
    if (this.chatLog.length > 200) this.chatLog.shift();
    const targets = channel === 'team' ? [...this.members.values()].filter((x) => x.team === m.team && x.role !== 'spectator') : [...this.members.values()];
    for (const x of targets) if (x.socketId && !x.muted.has(m.key)) this.io.to(x.socketId).emit('chat', { ...msg, fromKey: m.key });
    return null;
  }

  callout(m: Member, idx: number) {
    const text = QUICK_CALLOUTS[idx];
    if (!text || m.team === null || m.role === 'spectator') return null;
    if (this.rateLimited(m, 6_000, 4)) return 'Slow down — too many callouts';
    const msg = { channel: 'team' as const, from: m.name, text, team: m.team, t: Date.now(), callout: true, fromKey: m.key };
    for (const x of this.members.values()) if (x.team === m.team && x.role !== 'spectator' && x.socketId && !x.muted.has(m.key)) this.io.to(x.socketId).emit('chat', msg);
    return null;
  }

  /** Private coach → captain channel. Only the active captain (or acting captain) receives it. */
  coachMessage(m: Member, preset: number | null, custom: string) {
    if (m.role !== 'coach' || m.team === null) return 'Only coaches can send captain messages';
    if (!this.game) return 'Captain messages are available during games';
    if (this.rateLimited(m, 10_000, 4)) return 'Slow down — captain messages are rate limited';
    const text = preset !== null && COACH_PRESETS[preset] ? COACH_PRESETS[preset] : sanitizeText(custom, 80);
    if (!text) return null;
    const capKey = this.game.activeCaptain(m.team);
    const cap = capKey ? this.members.get(capKey) : undefined;
    if (!cap || !cap.socketId) return 'Your team has no connected captain right now';
    this.io.to(cap.socketId).emit('coach:msg', { from: m.name, text, t: Date.now() });
    this.socketOf(m)?.emit('coach:sent', { to: cap.name, text });
    return null;
  }
}

interface SockData {
  key?: UserKey;
  name?: string;
  guest?: boolean;
  userId?: number;
  lobby?: string | null;
}

export class LobbyManager {
  lobbies = new Map<string, Lobby>();
  io!: Server;

  attach(io: Server, opts: { tick?: boolean } = {}) {
    this.io = io;
    io.authenticate = (token) => {
      const who = resolveToken(token);
      if (who.user) return { key: `u${who.user.id}`, name: who.user.display_name, userId: who.user.id, guest: false };
      if (who.guest) return { key: who.guest.key, name: who.guest.name, guest: true };
      return null;
    };
    io.onConnection = (sock) => this.onConnection(sock);
    if (opts.tick !== false) setInterval(() => this.tickAll(), 50);
  }

  /** true while anything needs the realtime loop (used by the Cloudflare host to idle when empty) */
  busy() {
    return this.lobbies.size > 0 || this.io.sockets.size > 0;
  }

  newCode() {
    let c = '';
    do c = randomBytes(4).toString('base64').replace(/[^A-Z0-9]/gi, '').toUpperCase().slice(0, 5); while (c.length < 5 || this.lobbies.has(c));
    return c;
  }

  listView() {
    return [...this.lobbies.values()].filter((l) => l.visibility === 'public' && l.phase !== 'post').map((l) => ({
      code: l.code, name: l.name, type: l.type, phase: l.phase, teams: [l.teams[0].abbr, l.teams[1].abbr],
      players: [...l.members.values()].filter((m) => m.connected && m.role !== 'spectator').length,
      spectators: [...l.members.values()].filter((m) => m.connected && m.role === 'spectator').length,
      score: l.game ? l.game.score : null,
    }));
  }
  private listTimer: NodeJS.Timeout | null = null;
  broadcastList() {
    if (this.listTimer) return;
    this.listTimer = setTimeout(() => {
      this.listTimer = null;
      this.io.to('browser').emit('lobby:list', this.listView());
    }, 250);
  }

  athleteInLiveOfficialGame(athleteId: number) {
    for (const l of this.lobbies.values()) {
      if (l.type !== 'official' || l.phase === 'post') continue;
      if ([...l.members.values()].some((m) => m.athleteId === athleteId && m.role === 'athlete')) return true;
      if (l.game && l.game.allRoster().some((r) => r.dbAthleteId === athleteId)) return true;
    }
    return false;
  }

  createOfficialLobby(admin: UserRow, home: TeamRow, away: TeamRow, scheduledAt: string | null) {
    const code = this.newCode();
    const info = db.prepare("INSERT INTO games (mode, home_team_id, away_team_id, home_name, away_name, status, scheduled_at, lobby_code) VALUES ('official', ?, ?, ?, ?, 'scheduled', ?, ?)").run(
      home.id, away.id, home.name, away.name, scheduledAt, code);
    const gameId = Number(info.lastInsertRowid);
    const settings: Partial<GameSettings> = {
      quarterLengthSec: Number(getSetting('official_quarter_sec')) || 300,
      playSelectSec: Number(getSetting('official_play_select_sec')) || 15,
      playClockSec: Number(getSetting('official_play_clock_sec')) || 20,
      spectatorDelaySec: Number(getSetting('official_spectator_delay_sec')) || 0,
      overtime: getSetting('official_overtime') === '1',
      drill: 'none',
    };
    const l = new Lobby(this, { code, name: `${away.abbr} @ ${home.abbr} (Official)`, type: 'official', visibility: 'public', hostKey: `u${admin.id}`, teams: [teamSlot(home), teamSlot(away)], settings, locked: true, officialGameId: gameId });
    this.lobbies.set(code, l);
    this.broadcastList();
    return { gameId, code };
  }

  restoreScheduled() {
    const rows = db.prepare("SELECT * FROM games WHERE mode = 'official' AND status IN ('scheduled', 'live')").all() as { id: number; home_team_id: number; away_team_id: number; lobby_code: string; status: string }[];
    for (const r of rows) {
      const home = getTeam(r.home_team_id);
      const away = getTeam(r.away_team_id);
      if (!home || !away) continue;
      if (r.status === 'live') {
        // a server restart interrupted this game; it is returned to scheduled and must be replayed
        db.prepare("UPDATE games SET status = 'scheduled' WHERE id = ?").run(r.id);
        logEvent(r.lobby_code, 'restart', 'Server restarted during this official game; it was reset to scheduled.');
      }
      const adminRow = db.prepare("SELECT * FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get() as unknown as UserRow;
      const settings: Partial<GameSettings> = {
        quarterLengthSec: Number(getSetting('official_quarter_sec')) || 300, playSelectSec: Number(getSetting('official_play_select_sec')) || 15,
        playClockSec: Number(getSetting('official_play_clock_sec')) || 20, spectatorDelaySec: Number(getSetting('official_spectator_delay_sec')) || 0,
        overtime: getSetting('official_overtime') === '1', drill: 'none',
      };
      const code = this.lobbies.has(r.lobby_code) ? this.newCode() : r.lobby_code;
      if (code !== r.lobby_code) db.prepare('UPDATE games SET lobby_code = ? WHERE id = ?').run(code, r.id);
      this.lobbies.set(code, new Lobby(this, { code, name: `${away.abbr} @ ${home.abbr} (Official)`, type: 'official', visibility: 'public', hostKey: `u${adminRow.id}`, teams: [teamSlot(home), teamSlot(away)], settings, locked: true, officialGameId: r.id }));
    }
  }

  tickAll() {
    const now = Date.now();
    for (const l of this.lobbies.values()) {
      try {
        l.tick(now);
      } catch (e) {
        console.error(`[lobby ${l.code}] tick error`, e);
        logEvent(l.code, 'error', String((e as Error)?.stack ?? e).slice(0, 1000));
      }
      const empty = ![...l.members.values()].some((m) => m.connected);
      if (l.phase === 'post' && now - l.endedAt > POST_LINGER_MS) this.lobbies.delete(l.code);
      else if (empty && l.type !== 'official' && l.phase === 'lobby' && now - l.createdAt > 60_000) this.lobbies.delete(l.code);
      else if (empty && l.type !== 'official' && l.game && !l.game.finished && [...l.members.values()].every((m) => !m.connected && now - m.disconnectedAt > 5 * 60_000)) {
        // abandoned exhibition: end it (results stay unofficial and reflect only what was played)
        l.game.forceEnd();
      }
    }
  }

  onConnection(sock: Socket) {
    const d = sock.data as SockData;
    const key = d.key!;
    const userRow = d.userId ? getUser(d.userId) : undefined;
    const err = (msg: string | null) => { if (msg) sock.emit('lobby:error', msg); };
    const current = () => (d.lobby ? this.lobbies.get(d.lobby) : undefined);
    const member = () => current()?.members.get(key);

    sock.on('lobby:browse', () => {
      sock.join('browser');
      sock.emit('lobby:list', this.listView());
    });
    sock.on('lobby:create', (o: { name?: string; type?: string; visibility?: string; settings?: Partial<GameSettings>; homeTeamId?: number; awayTeamId?: number } = {}) => {
      if (current()) current()!.leave(key);
      if (userRow?.suspended) return err('Your account is suspended');
      const type: LobbyType = o.type === 'practice' ? 'practice' : 'exhibition';
      const code = this.newCode();
      const teams = genericTeams();
      const h = getTeam(Number(o.homeTeamId));
      const a = getTeam(Number(o.awayTeamId));
      if (h) teams[0] = teamSlot(h);
      if (a && a.id !== h?.id) teams[1] = teamSlot(a);
      const l = new Lobby(this, { code, name: sanitizeText(o.name, 40) || `${d.name}'s ${type}`, type, visibility: o.visibility === 'private' ? 'private' : 'public', hostKey: key, teams });
      l.settings = sanitizeSettings({ ...l.settings, ...(type === 'practice' ? { quarterLengthSec: 600, overtime: false, drill: 'offense' } : {}), ...(o.settings ?? {}) });
      this.lobbies.set(code, l);
      sock.leave('browser');
      err(l.join(sock, { key, name: d.name!, guest: !!d.guest, user: userRow }));
    });
    sock.on('lobby:join', (code: string) => {
      const l = this.lobbies.get(String(code ?? '').toUpperCase().trim());
      if (!l) return err('Lobby not found. Check the code.');
      if (current() && current() !== l) current()!.leave(key);
      if (l.type === 'official' && d.guest) {
        // guests may only watch official games
      }
      sock.leave('browser');
      err(l.join(sock, { key, name: d.name!, guest: !!d.guest, user: userRow }));
    });
    sock.on('lobby:leave', () => {
      current()?.leave(key);
      sock.emit('lobby:left');
    });
    sock.on('lobby:role', (o: { role?: Role; team?: number }) => {
      const l = current(); const m = member();
      if (!l || !m) return;
      const role: Role = o?.role === 'coach' ? 'coach' : o?.role === 'athlete' ? 'athlete' : 'spectator';
      const team: TeamIndex | null = o?.team === 1 ? 1 : o?.team === 0 ? 0 : null;
      if (role !== 'spectator' && team === null) return err('Choose a team');
      err(l.setRole(m, role, team));
    });
    sock.on('lobby:athlete', (o: { athleteId?: number; guestPos?: string }) => {
      const l = current(); const m = member();
      if (!l || !m || l.phase !== 'lobby') return;
      if (typeof o?.guestPos === 'string') {
        if ((ALL_POSITIONS as string[]).includes(o.guestPos)) m.guestPos = o.guestPos as PositionGroup;
      } else if (!m.guest) {
        const a = getAthlete(Number(o?.athleteId));
        if (!a || a.user_id !== m.userId || a.archived) return err('That athlete is not assigned to you');
        m.athleteId = a.id;
      }
      m.ready = false;
      l.broadcastView();
    });
    sock.on('lobby:ready', (ready: boolean) => {
      const l = current(); const m = member();
      if (!l || !m || l.phase !== 'lobby') return;
      if (ready) {
        const e = l.eligibilityError(m);
        if (e) return err(e);
      }
      m.ready = !!ready;
      l.broadcastView();
    });
    sock.on('lobby:settings', (o: { settings?: Partial<GameSettings>; visibility?: string; name?: string; homeTeamId?: number | null; awayTeamId?: number | null }) => {
      const l = current();
      if (!l || l.phase !== 'lobby') return;
      if (l.hostKey !== key) return err('Only the host can change settings');
      if (l.settingsLocked) return err('Official game settings are locked by the league administrators');
      if (o?.settings) l.settings = sanitizeSettings({ ...l.settings, ...o.settings });
      if (l.type === 'practice' && l.settings.drill === 'none') l.settings.drill = 'offense';
      if (l.type === 'exhibition') l.settings.drill = 'none';
      if (o?.visibility) l.visibility = o.visibility === 'private' ? 'private' : 'public';
      if (o?.name) l.name = sanitizeText(o.name, 40) || l.name;
      for (const [i, k] of [[0, 'homeTeamId'], [1, 'awayTeamId']] as const) {
        if (o?.[k] === undefined) continue;
        const t = getTeam(Number(o[k]));
        const other = l.teams[1 - i];
        l.teams[i] = t && t.id !== other.id ? teamSlot(t) : genericTeams()[i];
      }
      for (const m of l.members.values()) m.ready = false;
      l.broadcastView();
    });
    sock.on('lobby:start', () => {
      const l = current();
      if (!l || l.phase !== 'lobby') return;
      const isAdmin = userRow?.role === 'admin';
      if (l.hostKey !== key && !(l.type === 'official' && isAdmin)) return err('Only the host can start the game');
      const e = l.canStart();
      if (e) return err(e);
      l.beginElection();
    });
    sock.on('lobby:vote', (target: string) => {
      const l = current(); const m = member();
      if (!l || !m) return;
      err(l.vote(m, String(target)));
    });
    sock.on('lobby:end', () => {
      const l = current();
      if (!l || !l.game || l.game.finished) return;
      const isAdmin = userRow?.role === 'admin';
      if (l.type === 'official' ? !isAdmin : l.hostKey !== key && !isAdmin) return err('Only the host (or an administrator for official games) can end the game early');
      l.systemChat(`${d.name} ended the game early.`);
      l.game.forceEnd();
    });
    sock.on('team:gameplan', (o: { team?: number; gameplan?: Partial<Gameplan> }) => {
      const l = current(); const m = member();
      if (!l || !m || m.team === null) return;
      err(l.setGameplan(m, m.team, o?.gameplan ?? {}));
    });

    // -------------------------------------------------------------- in-game control (inputs only; server validates everything)
    sock.on('game:input', (arr: unknown) => {
      const l = current(); const m = member();
      if (!l?.game || !m || m.role !== 'athlete' || !Array.isArray(arr)) return;
      const now = Date.now();
      m.inputTimes = m.inputTimes.filter((t) => now - t < 1000);
      if (m.inputTimes.length > 45) return; // rate limit
      m.inputTimes.push(now);
      const [mx, my, sprint, hold] = arr as [number, number, number, number];
      l.game.setInput(m.key, Number(mx), Number(my), !!sprint, !!hold);
    });
    sock.on('game:press', (o: { a?: string; n?: number; x?: number; y?: number }) => {
      const l = current(); const m = member();
      if (!l?.game || !m || m.role !== 'athlete') return;
      const now = Date.now();
      m.pressTimes = m.pressTimes.filter((t) => now - t < 1000);
      if (m.pressTimes.length >= 30) return;
      m.pressTimes.push(now);
      const aim = typeof o?.x === 'number' && typeof o?.y === 'number' ? { x: o.x, y: o.y } : undefined;
      l.game.press(m.key, String(o?.a), typeof o?.n === 'number' ? o.n : undefined, aim);
    });
    sock.on('game:call', (playId: string) => {
      const l = current(); const m = member();
      if (!l?.game || !m) return;
      if (!l.game.callPlay(m.key, String(playId))) err('Play call rejected (not your call, or time expired)');
    });
    sock.on('game:timeout', () => {
      const l = current(); const m = member();
      if (!l?.game || !m) return;
      if (!l.game.callTimeout(m.key)) err('Timeout not available');
    });
    sock.on('game:sub', (o: { gid?: number; benched?: boolean }) => {
      const l = current(); const m = member();
      if (!l?.game || !m || m.role !== 'coach' || m.team === null) return err('Only coaches can substitute');
      if (!l.game.substitute(m.key, m.team, Number(o?.gid), !!o?.benched)) err('Substitution rejected');
      else l.io.to(l.room(`:c${m.team}`)).emit('coach:roster', l.coachRoster(m.team));
    });
    sock.on('game:depth', (gids: number[]) => {
      const l = current(); const m = member();
      if (!l?.game || !m || m.role !== 'coach' || m.team === null || !Array.isArray(gids)) return;
      l.game.reorderDepth(m.key, m.team, gids.map(Number));
      l.io.to(l.room(`:c${m.team}`)).emit('coach:roster', l.coachRoster(m.team));
    });
    sock.on('coach:roster', () => {
      const l = current(); const m = member();
      if (!l?.game || !m || m.role !== 'coach' || m.team === null) return;
      sock.emit('coach:roster', l.coachRoster(m.team));
    });
    sock.on('game:stats', () => {
      const l = current(); const m = member();
      if (!l?.game || !m) return;
      if (m.role === 'spectator' && l.settings.spectatorDelaySec > 0 && !l.game.finished) return err('Live box score is hidden during delayed broadcasts');
      sock.emit('game:stats', { lines: l.game.stats.all(), team: l.game.stats.team });
    });

    // -------------------------------------------------------------- communication
    sock.on('chat:send', (o: { channel?: string; text?: string }) => {
      const l = current(); const m = member();
      if (!l || !m) return;
      err(l.chat(m, o?.channel === 'team' ? 'team' : 'lobby', String(o?.text ?? '')));
    });
    sock.on('chat:callout', (idx: number) => {
      const l = current(); const m = member();
      if (!l || !m) return;
      err(l.callout(m, Number(idx)));
    });
    sock.on('chat:coach', (o: { preset?: number | null; text?: string }) => {
      const l = current(); const m = member();
      if (!l || !m) return;
      err(l.coachMessage(m, typeof o?.preset === 'number' ? o.preset : null, String(o?.text ?? '')));
    });
    sock.on('chat:mute', (o: { key?: string; muted?: boolean }) => {
      const m = member();
      if (!m || !o?.key) return;
      if (o.muted) m.muted.add(String(o.key)); else m.muted.delete(String(o.key));
      sock.emit('chat:muted', [...m.muted]);
    });

    sock.on('disconnect', () => {
      const l = current();
      if (l) l.disconnected(key, sock.id);
    });

    // automatic re-entry: if this account is already part of a lobby (e.g. after a refresh), rejoin it
    for (const l of this.lobbies.values()) {
      const m = l.members.get(key);
      if (m && l.phase !== 'post' && (l.game || l.phase === 'election')) {
        sock.emit('lobby:rejoin', l.code);
        break;
      }
    }
  }
}

export interface CoachRosterEntry { gid: number; name: string; pos: string; secondary: string | null; benched: boolean; connected: boolean; human: boolean }

export function sanitizeSettings(s: GameSettings): GameSettings {
  const n = (v: unknown, lo: number, hi: number, d: number) => {
    const x = Math.round(Number(v));
    return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : d;
  };
  return {
    quarterLengthSec: n(s.quarterLengthSec, 60, 900, 300),
    playSelectSec: n(s.playSelectSec, 5, 40, 15),
    playClockSec: n(s.playClockSec, 10, 40, 20),
    clockRunsBetweenPlays: !!s.clockRunsBetweenPlays,
    overtime: !!s.overtime,
    spectatorDelaySec: n(s.spectatorDelaySec, 0, 120, 0),
    drill: s.drill === 'offense' || s.drill === 'defense' ? s.drill : 'none',
    timeoutsPerHalf: n(s.timeoutsPerHalf, 0, 5, 3),
  };
}
