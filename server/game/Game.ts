import {
  clamp, DT, FIELD_LENGTH, FIELD_WIDTH, GOALPOST_HALF_WIDTH, HASH_HIGH, HASH_LOW, PLAYER_RADIUS,
  DEFAULT_GAMEPLAN, type GameSettings, type Gameplan, type Phase, type PositionGroup, type TeamIndex,
  isDefensivePosition, isOffensivePosition,
} from '../../shared/constants';
import { standardCpuAttributes, type Attributes } from '../../shared/attributes';
import {
  DEF_FORMATIONS, OFF_FORMATIONS, ROUTES, ZONES, ST_OFFENSE, KNEEL_PLAY_ID, SPIKE_PLAY_ID, getDefPlay, getOffPlay,
  OFF_PLAYS, DEF_PLAYS, type DefPlay, type OffPlay, type OffBlock,
} from '../../shared/playbook';
import { ANIM, BALL_STATE, type Assignment, type AssignmentMsg, type FieldAthlete, type GameStateMsg, type PlayMenuMsg, type PlayOption, type Snapshot, type TeamInfo } from '../../shared/protocol';
import type { Athlete, AIRole, Ball, CarrySegment, CoachEntry, RosterEntry, UserKey } from './types';
import { StatTracker, type StatOwner } from './stats';
import { runAI, cpuDefenderActions, cpuCarrierMoves, autoQbSpecial, qbPocketAI } from './ai';
import { cpuCallPlay } from './coordinator';
import { buildSummary, type GameSummary } from './summary';

export interface GameHooks {
  state(msg: GameStateMsg): void;
  field(list: FieldAthlete[]): void;
  assign(team: TeamIndex, msg: AssignmentMsg): void;
  menu(team: TeamIndex, callerKey: UserKey | null, msg: PlayMenuMsg | null): void;
  event(text: string, kind: 'play' | 'score' | 'info' | 'penalty' | 'turnover'): void;
  sound(name: string): void;
  final(summary: GameSummary): void;
  /** a receiver called for the ball (sent to that team only) */
  callForBall?(team: TeamIndex, athleteId: number): void;
}

export const noopHooks: GameHooks = {
  state() {}, field() {}, assign() {}, menu() {}, event() {}, sound() {}, final() {},
};

export interface CallerInfo {
  type: 'coach' | 'qb' | 'captain' | 'alt' | 'cpu';
  userKey: UserKey | null;
  name: string;
}

type Situation = 'normal' | 'kickoff' | 'pat' | 'free_kick';

interface PlayState {
  offense: TeamIndex;
  defense: TeamIndex;
  offPlay: OffPlay | null;
  defPlay: DefPlay | null;
  stKind: 'kickoff' | 'onside' | 'punt' | 'fg' | 'xp' | 'kneel' | 'spike' | null;
  snapAt: number;
  startDown: number;
  startDistance: number;
  losX: number;
  passThrown: boolean;
  passerId: number | null;
  handoffDone: boolean;
  runRecognizedAt: number; // public event time when the run/ballcarrier became obvious
  throwAt: number;
  fakeAt: number;
  ballTeam: TeamIndex; // team possessing the ball now
  gainedInEndzone: boolean;
  segments: CarrySegment[];
  turnover: boolean;
  kicked: boolean;
  kickReceivedBy: TeamIndex | null;
  fairCatchSignal: number | null; // athlete id
  meter: { phase: 0 | 1 | 2 | 3; start: number; power: number; acc: number; kickerId: number } | null;
  ended: boolean;
  qbScrambling: boolean;
  pressured: Set<number>;
  lastBlocker: Map<number, number>;
  shedAt: Map<number, number>;
  engageStart: Map<string, number>;
  isTwoPoint: boolean;
  firstContactAt: number;
}

const CPU_NUMBERS: Record<string, number[]> = {
  QB: [7, 12], RB: [22, 33, 28], WR: [1, 11, 81, 84], TE: [87, 88, 85], OL: [70, 72, 64, 66, 75],
  DL: [90, 94, 97, 99, 91], LB: [50, 54, 44, 52], CB: [21, 24, 3, 6], S: [29, 32, 31], K: [9], P: [16], ST: [40, 41, 42, 43, 45, 46, 47, 48, 49, 38, 39],
};

const BETWEEN_PLAYS_DEAD = 2.6;

export class Game {
  settings: GameSettings;
  teams: [TeamInfo, TeamInfo];
  rosters: [RosterEntry[], RosterEntry[]];
  coaches: [CoachEntry | null, CoachEntry | null] = [null, null];
  captains: [{ c: UserKey | null; a: UserKey | null; votes: Map<UserKey, number> }, { c: UserKey | null; a: UserKey | null; votes: Map<UserKey, number> }] = [
    { c: null, a: null, votes: new Map() },
    { c: null, a: null, votes: new Map() },
  ];
  gameplans: [Gameplan, Gameplan] = [{ ...DEFAULT_GAMEPLAN }, { ...DEFAULT_GAMEPLAN }];
  cpuOvr: number;
  absentPolicy: 'standard' | 'athlete';
  hooks: GameHooks;
  rng: () => number;

  time = 0;
  phase: Phase = 'coin_toss';
  phaseStart = 0;
  phaseDeadline = 0;
  quarter = 1;
  clock: number;
  clockRunning = false;
  playClock = 0;
  score: [number, number] = [0, 0];
  qScores: [number[], number[]] = [[0, 0, 0, 0], [0, 0, 0, 0]];
  possession: TeamIndex = 0;
  down = 1;
  firstDownX = 0;
  losX = 35;
  ballY = FIELD_WIDTH / 2;
  dirs: [number, number] = [1, -1];
  timeouts: [number, number];
  situation: Situation = 'kickoff';
  kickingTeam: TeamIndex = 0;
  openingKicker: TeamIndex = 0;
  calls: [string | null, string | null] = [null, null];
  callers: [CallerInfo, CallerInfo] = [
    { type: 'cpu', userKey: null, name: 'CPU Coordinator' },
    { type: 'cpu', userKey: null, name: 'CPU Coordinator' },
  ];
  athletes: Athlete[] = [];
  ball: Ball;
  play: PlayState | null = null;
  stats = new StatTracker();
  lastResult = '';
  events: { q: number; clock: number; text: string; kind: string }[] = [];
  scoring: { q: number; clock: number; team: TeamIndex; text: string; score: [number, number] }[] = [];
  bigPlays: string[] = [];
  driveId = 0;
  driveInRedZone = false;
  ot: { first: TeamIndex; poss: number; period: number } | null = null;
  startedAtWall = Date.now();
  finished = false;
  summary: GameSummary | null = null;
  pendingQuarterEnd = false;
  private nextDeadAction: (() => void) | null = null;
  private presnapSnapAt = 0;
  private falseStartWatch = new Map<number, number>();
  private gidCounter = 1;
  /** consecutive delay-of-game penalties; after one, an idle human snapper is auto-snapped so the game never stalls */
  private delayStreak = 0;

  constructor(opts: {
    settings: GameSettings;
    teams: [TeamInfo, TeamInfo];
    rosters: [RosterEntry[], RosterEntry[]];
    cpuOvr?: number;
    absentPolicy?: 'standard' | 'athlete';
    hooks?: GameHooks;
    rng?: () => number;
  }) {
    this.settings = opts.settings;
    this.teams = opts.teams;
    this.rosters = opts.rosters;
    this.cpuOvr = opts.cpuOvr ?? 75;
    this.absentPolicy = opts.absentPolicy ?? 'standard';
    this.hooks = opts.hooks ?? noopHooks;
    this.rng = opts.rng ?? Math.random;
    this.clock = this.settings.quarterLengthSec;
    this.timeouts = [this.settings.timeoutsPerHalf, this.settings.timeoutsPerHalf];
    for (const r of [...this.rosters[0], ...this.rosters[1]]) {
      if (!r.gid) r.gid = this.gidCounter++;
      else this.gidCounter = Math.max(this.gidCounter, r.gid + 1);
    }
    this.ball = this.freshBall();
  }

  // ====================================================================
  // Geometry helpers
  // ====================================================================
  ownGoal(t: TeamIndex) {
    return this.dirs[t] > 0 ? 10 : 110;
  }
  yardLineX(t: TeamIndex, n: number) {
    return this.ownGoal(t) + this.dirs[t] * n;
  }
  toYardLine(t: TeamIndex, x: number) {
    return (x - this.ownGoal(t)) * this.dirs[t];
  }
  ballOnLabel(t: TeamIndex, x: number) {
    const yl = Math.round(this.toYardLine(t, x));
    if (yl === 50) return '50';
    if (yl < 50) return `${this.teams[t].abbr} ${Math.max(1, yl)}`;
    return `${this.teams[1 - t].abbr} ${Math.max(1, 100 - yl)}`;
  }
  get offense(): TeamIndex {
    return this.possession;
  }
  athlete(id: number | null | undefined) {
    if (id == null) return undefined;
    return this.athletes.find((a) => a.id === id);
  }
  carrier() {
    return this.ball.state === 'held' ? this.athlete(this.ball.carrier) : undefined;
  }
  rnd(a = 0, b = 1) {
    return a + (b - a) * this.rng();
  }
  gauss() {
    return (this.rng() + this.rng() + this.rng() - 1.5) / 0.5;
  }
  private freshBall(): Ball {
    return {
      state: 'dead', carrier: null, x: this.losX, y: this.ballY, z: 0.3, fromX: 0, fromY: 0, fromZ: 0, toX: 0, toY: 0,
      t: 0, dur: 0, arc: 0, passer: null, intended: null, lob: false, vx: 0, vy: 0, kickKind: null,
    };
  }

  // ====================================================================
  // Participants
  // ====================================================================
  allRoster(): RosterEntry[] {
    return [...this.rosters[0], ...this.rosters[1]];
  }
  rosterEntry(userKey: UserKey) {
    return this.allRoster().find((r) => r.userKey === userKey);
  }
  teamOfUser(userKey: UserKey): TeamIndex | null {
    if (this.rosters[0].some((r) => r.userKey === userKey) || this.coaches[0]?.userKey === userKey) return 0;
    if (this.rosters[1].some((r) => r.userKey === userKey) || this.coaches[1]?.userKey === userKey) return 1;
    return null;
  }
  athleteForUser(userKey: UserKey) {
    return this.athletes.find((a) => a.userKey === userKey && a.human);
  }
  setConnected(userKey: UserKey, connected: boolean) {
    const r = this.rosterEntry(userKey);
    if (r) {
      r.connected = connected;
      if (!connected) {
        // immediate CPU takeover of the athlete for the rest of this play
        const a = this.athletes.find((x) => x.userKey === userKey);
        if (a) {
          a.human = false;
          a.input = { mx: 0, my: 0, sprint: false, hold: false, lastMoveAt: 0 };
        }
        this.emitEvent(`${r.userName} disconnected — CPU has taken control.`, 'info');
      } else {
        this.emitEvent(`${r.userName} reconnected and will return at the next dead ball.`, 'info');
      }
    }
    for (const t of [0, 1] as TeamIndex[]) {
      const c = this.coaches[t];
      if (c && c.userKey === userKey) c.connected = connected;
    }
  }
  activeCaptain(t: TeamIndex): UserKey | null {
    const cap = this.captains[t];
    const ok = (k: UserKey | null) => !!k && !!this.rosters[t].find((r) => r.userKey === k && r.connected);
    if (ok(cap.c)) return cap.c;
    if (ok(cap.a)) return cap.a;
    // both captains away: acting captain from remaining athletes by votes, random tiebreak
    const cands = this.rosters[t].filter((r) => r.connected);
    if (!cands.length) return null;
    cands.sort((x, y) => (cap.votes.get(y.userKey) ?? 0) - (cap.votes.get(x.userKey) ?? 0) || x.gid - y.gid);
    return cands[0].userKey;
  }

  computeCallers() {
    for (const t of [0, 1] as TeamIndex[]) {
      const coach = this.coaches[t];
      const roster = this.rosters[t];
      const qb = roster.find((r) => r.connected && !r.benched && (r.pos === 'QB' || r.secondary === 'QB'));
      const cap = this.captains[t];
      const capC = cap.c ? roster.find((r) => r.userKey === cap.c && r.connected) : undefined;
      const capA = cap.a ? roster.find((r) => r.userKey === cap.a && r.connected) : undefined;
      let info: CallerInfo;
      if (coach && coach.connected) info = { type: 'coach', userKey: coach.userKey, name: `Coach ${coach.name}` };
      else if (qb) info = { type: 'qb', userKey: qb.userKey, name: `QB ${qb.userName}` };
      else if (capC) info = { type: 'captain', userKey: capC.userKey, name: `Capt. ${capC.userName}` };
      else if (capA) info = { type: 'alt', userKey: capA.userKey, name: `Alt. Capt. ${capA.userName}` };
      else info = { type: 'cpu', userKey: null, name: 'CPU Coordinator' };
      this.callers[t] = info;
    }
  }

  // ====================================================================
  // Flow
  // ====================================================================
  start() {
    this.setPhase('coin_toss', 3);
    const winner: TeamIndex = this.rng() < 0.5 ? 0 : 1;
    this.kickingTeam = (1 - winner) as TeamIndex;
    this.openingKicker = this.kickingTeam;
    this.possession = winner;
    this.situation = 'kickoff';
    this.lastResult = `${this.teams[winner].name} won the coin toss and will receive.`;
    if (this.settings.drill !== 'none') {
      this.lastResult = this.settings.drill === 'offense' ? 'Offensive drill' : 'Defensive drill';
    }
    this.emitEvent(this.lastResult, 'info');
    this.broadcastState();
  }

  private setPhase(p: Phase, durationSec = 0) {
    this.phase = p;
    this.phaseStart = this.time;
    this.phaseDeadline = this.time + durationSec;
  }

  tick() {
    if (this.finished) return;
    this.time += DT;
    switch (this.phase) {
      case 'coin_toss':
        if (this.time >= this.phaseDeadline) {
          if (this.settings.drill !== 'none') this.setupDrill();
          this.enterPlaySelect();
        }
        break;
      case 'play_select':
        this.runClockBetweenPlays();
        if (this.phase !== 'play_select') break;
        if (this.calls[0] && this.calls[1]) this.enterPresnap();
        else if (this.time >= this.phaseDeadline) {
          for (const t of [0, 1] as TeamIndex[]) if (!this.calls[t]) this.calls[t] = cpuCallPlay(this, t);
          this.enterPresnap();
        }
        break;
      case 'presnap':
        this.runClockBetweenPlays();
        if (this.phase !== 'presnap') break;
        this.updatePresnap();
        break;
      case 'live':
        this.updateLive();
        break;
      case 'dead':
        if (this.time >= this.phaseDeadline) {
          const f = this.nextDeadAction;
          this.nextDeadAction = null;
          if (f) f();
          else this.enterPlaySelect();
        }
        break;
      case 'halftime':
        if (this.time >= this.phaseDeadline) {
          this.situation = 'kickoff';
          this.kickingTeam = (1 - this.openingKicker) as TeamIndex;
          this.enterPlaySelect();
        }
        break;
      case 'final':
        break;
    }
    if (Math.round(this.time / DT) % 5 === 0) this.broadcastState();
  }

  private runClockBetweenPlays() {
    if (!this.clockRunning || this.situation === 'pat' || this.ot || this.settings.drill !== 'none') return;
    if (!this.settings.clockRunsBetweenPlays) return;
    this.tickClock();
  }

  private tickClock() {
    if (this.ot || this.settings.drill !== 'none') return;
    this.clock -= DT;
    if (this.phase === 'live' || this.phase === 'play_select' || this.phase === 'presnap') {
      this.stats.team[this.possession].top += DT;
    }
    if (this.clock <= 0) {
      this.clock = 0;
      this.clockRunning = false;
      if (this.phase === 'live') this.pendingQuarterEnd = true;
      else if (this.phase === 'play_select' || this.phase === 'presnap') {
        this.athletes = [];
        this.endOfQuarter();
      }
    }
  }

  enterPlaySelect() {
    if (this.finished) return;
    this.computeCallers();
    this.calls = [null, null];
    this.athletes = [];
    this.ball = this.freshBall();
    this.ball.x = this.losX;
    this.ball.y = this.ballY;
    this.setPhase('play_select', this.settings.playSelectSec);
    // Receiving team on kickoffs never chooses; CPU-called teams pick instantly.
    for (const t of [0, 1] as TeamIndex[]) {
      if (this.situation === 'kickoff' || this.situation === 'free_kick') {
        if (t !== this.kickingTeam) this.calls[t] = 'st_return';
      }
      if (!this.calls[t] && this.callers[t].type === 'cpu') this.calls[t] = cpuCallPlay(this, t);
    }
    for (const t of [0, 1] as TeamIndex[]) {
      if (this.calls[t]) this.hooks.menu(t, null, null);
      else this.hooks.menu(t, this.callers[t].userKey, this.buildMenu(t));
    }
    this.hooks.field([]);
    this.broadcastState();
  }

  buildMenu(t: TeamIndex): PlayMenuMsg {
    const options: PlayOption[] = [];
    let side: PlayMenuMsg['side'];
    const diagramOff = (p: OffPlay) => {
      const f = OFF_FORMATIONS[p.formation];
      const spots: [number, number, string][] = f.slots.map((s) => [s.x, s.y, s.pos]);
      const paths: [number, number][][] = [];
      for (const s of f.slots) {
        const rn = p.routes[s.id];
        if (rn && ROUTES[rn]) {
          const side = s.y < 0 ? -1 : 1;
          paths.push([[s.x, s.y], ...ROUTES[rn].pts.map(([dx, out]) => [s.x + dx, s.y + out * side] as [number, number])]);
        }
        if (p.carrier === s.id && p.aim !== undefined) paths.push([[s.x, s.y], [0.5, p.aim], [6, p.aim * 1.3]]);
      }
      return { spots, paths };
    };
    const diagramDef = (p: DefPlay) => {
      const f = DEF_FORMATIONS[p.formation];
      const spots: [number, number, string][] = f.slots.map((s) => [s.x, s.y, s.pos]);
      const paths: [number, number][][] = [];
      for (const s of f.slots) {
        const a = p.assignments[s.id];
        if (a.t === 'zone') {
          const z = ZONES[a.z];
          const zy = z.rel ? z.y : z.y - FIELD_WIDTH / 2;
          paths.push([[s.x, s.y], [z.depth, zy]]);
        } else if (a.t === 'blitz' || a.t === 'rush') paths.push([[s.x, s.y], [-2, s.y * 0.6]]);
      }
      return { spots, paths };
    };
    if (this.situation === 'kickoff' || this.situation === 'free_kick') {
      side = 'kickoff';
      options.push({ id: ST_OFFENSE.kickoff.id, name: 'Kickoff', formation: 'Kickoff', kind: 'special' });
      options.push({ id: ST_OFFENSE.onside.id, name: 'Onside Kick', formation: 'Kickoff', kind: 'special' });
    } else if (t === this.possession) {
      side = 'offense';
      if (this.situation === 'pat') options.push({ id: ST_OFFENSE.xp.id, name: 'Extra Point', formation: 'Field Goal', kind: 'special' });
      for (const p of OFF_PLAYS) {
        options.push({ id: p.id, name: p.name, formation: OFF_FORMATIONS[p.formation].name, desc: p.desc, kind: p.type === 'run' || p.type === 'qbrun' ? 'run' : 'pass', diagram: diagramOff(p) });
      }
      if (this.situation === 'normal') {
        options.push({ id: ST_OFFENSE.punt.id, name: 'Punt', formation: 'Punt', kind: 'special' });
        options.push({ id: ST_OFFENSE.fg.id, name: 'Field Goal', formation: 'Field Goal', kind: 'special' });
        options.push({ id: KNEEL_PLAY_ID, name: 'QB Kneel', formation: 'Singleback', kind: 'special' });
        options.push({ id: SPIKE_PLAY_ID, name: 'Spike', formation: 'Singleback', kind: 'special' });
      }
    } else {
      side = 'defense';
      for (const p of DEF_PLAYS) {
        options.push({ id: p.id, name: p.name, formation: DEF_FORMATIONS[p.formation].name, desc: p.desc, kind: 'defense', diagram: diagramDef(p) });
      }
    }
    return {
      team: t,
      side,
      options,
      deadline: Date.now() + (this.phaseDeadline - this.time) * 1000,
      suggested: cpuCallPlay(this, t),
      canTimeout: this.timeouts[t] > 0 && !this.ot,
      isPat: this.situation === 'pat',
    };
  }

  /** A human play caller submits a play. Validated server-side. */
  callPlay(userKey: UserKey, playId: string): boolean {
    if (this.phase !== 'play_select') return false;
    for (const t of [0, 1] as TeamIndex[]) {
      if (this.callers[t].userKey === userKey && !this.calls[t]) {
        const menu = this.buildMenu(t);
        if (!menu.options.some((o) => o.id === playId)) return false;
        this.calls[t] = playId;
        this.hooks.menu(t, null, null);
        return true;
      }
    }
    return false;
  }

  callTimeout(userKey: UserKey): boolean {
    if (this.phase !== 'play_select' && this.phase !== 'presnap' && this.phase !== 'dead') return false;
    if (this.ot) return false;
    for (const t of [0, 1] as TeamIndex[]) {
      if (this.callers[t].userKey === userKey && this.callers[t].type !== 'cpu' && this.timeouts[t] > 0) {
        this.timeouts[t]--;
        this.clockRunning = false;
        for (const r of this.rosters[t]) void r;
        this.athletes.forEach((a) => (a.stamina = Math.min(100, a.stamina + 25)));
        this.restoreStaminaPool(t, 25);
        this.emitEvent(`Timeout ${this.teams[t].name} (${this.timeouts[t]} left).`, 'info');
        this.hooks.sound('whistle');
        if (this.phase === 'presnap') {
          // reset play clock, return to play selection keeping the same calls
          this.enterPlaySelect();
        } else if (this.phase === 'play_select') {
          this.phaseDeadline = this.time + this.settings.playSelectSec;
          const m = this.calls[t] ? null : this.buildMenu(t);
          this.hooks.menu(t, this.callers[t].userKey, m);
        }
        this.broadcastState();
        return true;
      }
    }
    return false;
  }

  /** stamina is stored per roster entry between plays */
  private staminaPool = new Map<string, number>();
  private restoreStaminaPool(t: TeamIndex, amount: number) {
    for (const [k, v] of this.staminaPool) if (k.startsWith(`${t}:`)) this.staminaPool.set(k, Math.min(100, v + amount));
  }

  setGameplan(userKey: UserKey, t: TeamIndex, gp: Partial<Gameplan>): boolean {
    const isCoach = this.coaches[t]?.userKey === userKey;
    const isCaller = this.callers[t].userKey === userKey;
    if (!isCoach && !isCaller) return false;
    if (this.phase === 'live') return false; // adjustments only at dead balls
    this.gameplans[t] = { ...this.gameplans[t], ...gp };
    return true;
  }

  substitute(userKey: UserKey, t: TeamIndex, gid: number, benched: boolean): boolean {
    if (this.coaches[t]?.userKey !== userKey) return false;
    const r = this.rosters[t].find((x) => x.gid === gid);
    if (!r) return false;
    r.benched = benched;
    this.emitEvent(`${this.teams[t].abbr} substitution: ${r.athleteName} ${benched ? 'to the sideline' : 'into the lineup'} (next play).`, 'info');
    return true;
  }

  reorderDepth(userKey: UserKey, t: TeamIndex, gids: number[]): boolean {
    if (this.coaches[t]?.userKey !== userKey) return false;
    const map = new Map(this.rosters[t].map((r) => [r.gid, r]));
    const ordered = gids.map((g) => map.get(g)).filter(Boolean) as RosterEntry[];
    const rest = this.rosters[t].filter((r) => !gids.includes(r.gid));
    this.rosters[t] = [...ordered, ...rest];
    return true;
  }

  // ====================================================================
  // Field setup
  // ====================================================================
  private makeAthlete(team: TeamIndex, slot: string, pos: PositionGroup | 'ST', entry: RosterEntry | null, idx: number, x: number, y: number): Athlete {
    const human = !!entry && entry.connected;
    const effPos: PositionGroup = pos === 'ST' ? (entry ? entry.pos : 'LB') : pos;
    let attrs: Attributes;
    if (entry) attrs = entry.attrs;
    else attrs = standardCpuAttributes(effPos, this.cpuOvr);
    const id = entry ? entry.gid : 100 + team * 20 + idx;
    const poolKey = `${team}:${entry ? 'h' + entry.gid : 'c' + slot}`;
    const stamina = this.staminaPool.get(poolKey) ?? 100;
    const nums = CPU_NUMBERS[pos] ?? CPU_NUMBERS.ST;
    const a: Athlete = {
      id, team, name: entry ? entry.athleteName : `CPU ${effPos}`, number: entry ? entry.number : nums[idx % nums.length],
      pos: effPos, slot, attrs, dbAthleteId: entry?.dbAthleteId ?? null, userKey: entry?.userKey ?? null,
      human, guest: entry?.guest ?? false,
      x, y, vx: 0, vy: 0, facing: this.dirs[team] > 0 ? 1 : -1, stamina, anim: ANIM.stand, animUntil: 0,
      input: { mx: 0, my: 0, sprint: false, hold: false, lastMoveAt: 0 },
      presses: {}, cooldowns: {}, stunUntil: 0, downUntil: 0, engagedWith: null, blockers: [], shed: 0, noEngageUntil: 0,
      role: 'idle', startX: x, startY: y, route: null, routeIdx: 0, routeExtend: false, manTarget: null, zone: null,
      aiNextAt: 0, aiTarget: null, aiSprint: false, history: [], tackleReadyAt: 0, recognizedAt: Infinity, jamUntil: 0, assignLabel: '', skin: entry?.skin,
    };
    return a;
  }

  /** Fill formation slots with eligible humans in depth-chart order, the rest with standardized CPUs. */
  private fillSlots(team: TeamIndex, slots: { id: string; pos: PositionGroup | 'ST' }[], side: 'off' | 'def' | 'st'): (RosterEntry | null)[] {
    const eligible = this.rosters[team].filter((r) => !r.benched && (r.connected || this.absentPolicy === 'athlete'));
    const used = new Set<RosterEntry>();
    const result: (RosterEntry | null)[] = slots.map(() => null);
    const matches = (r: RosterEntry, pos: PositionGroup) => {
      if (side === 'off') return (r.pos === pos && isOffensivePosition(pos)) || (r.secondary === pos && isOffensivePosition(pos));
      if (side === 'def') return (r.pos === pos && isDefensivePosition(pos)) || (r.secondary === pos && isDefensivePosition(pos));
      return r.pos === pos || r.secondary === pos;
    };
    // pass 1: exact position matches (connected humans first)
    const order = [...eligible].sort((a, b) => Number(b.connected) - Number(a.connected));
    slots.forEach((s, i) => {
      if (s.pos === 'ST') return;
      const r = order.find((x) => !used.has(x) && matches(x, s.pos as PositionGroup));
      if (r) {
        used.add(r);
        result[i] = r;
      }
    });
    // pass 2 (special teams): generic coverage/blocking slots for any remaining connected human
    if (side === 'st') {
      slots.forEach((s, i) => {
        if (s.pos !== 'ST' || result[i]) return;
        const r = order.find((x) => !used.has(x) && x.connected && x.pos !== 'K' && x.pos !== 'P');
        if (r) {
          used.add(r);
          result[i] = r;
        }
      });
    }
    // absent athletes under 'standard' policy are never placed (CPU replaces them)
    return result.map((r) => (r && !r.connected && this.absentPolicy !== 'athlete' ? null : r));
  }

  private clampY(y: number) {
    return clamp(y, 1, FIELD_WIDTH - 1);
  }

  private enterPresnap() {
    const off = this.possession;
    const def = (1 - off) as TeamIndex;
    this.athletes = [];
    this.falseStartWatch.clear();
    const offCall = this.calls[off] ?? cpuCallPlay(this, off);
    const defCall = this.calls[def] ?? cpuCallPlay(this, def);
    const ps: PlayState = {
      offense: off, defense: def, offPlay: null, defPlay: null, stKind: null, snapAt: 0, startDown: this.down,
      startDistance: this.distance(), losX: this.losX, passThrown: false, passerId: null, handoffDone: false,
      runRecognizedAt: Infinity, throwAt: Infinity, fakeAt: Infinity, ballTeam: off, gainedInEndzone: false, segments: [],
      turnover: false, kicked: false, kickReceivedBy: null, fairCatchSignal: null, meter: null, ended: false, qbScrambling: false,
      pressured: new Set(), lastBlocker: new Map(), shedAt: new Map(), engageStart: new Map(), isTwoPoint: false, firstContactAt: Infinity,
    };
    this.play = ps;
    if (this.situation === 'kickoff' || this.situation === 'free_kick') {
      ps.offense = this.kickingTeam;
      ps.defense = (1 - this.kickingTeam) as TeamIndex;
      ps.ballTeam = this.kickingTeam;
      ps.stKind = this.calls[this.kickingTeam] === ST_OFFENSE.onside.id ? 'onside' : 'kickoff';
      this.setupKickoff(ps);
    } else if (offCall === ST_OFFENSE.punt.id) {
      ps.stKind = 'punt';
      this.setupPunt(ps);
    } else if (offCall === ST_OFFENSE.fg.id || offCall === ST_OFFENSE.xp.id) {
      ps.stKind = offCall === ST_OFFENSE.xp.id ? 'xp' : 'fg';
      this.setupFieldGoal(ps);
    } else {
      let op = getOffPlay(offCall);
      if (offCall === KNEEL_PLAY_ID || offCall === SPIKE_PLAY_ID) {
        ps.stKind = offCall === KNEEL_PLAY_ID ? 'kneel' : 'spike';
        op = getOffPlay('sb_curlflat');
      }
      if (!op) op = OFF_PLAYS[0];
      const dp = getDefPlay(defCall) ?? DEF_PLAYS[0];
      ps.offPlay = op;
      ps.defPlay = dp;
      ps.isTwoPoint = this.situation === 'pat';
      this.setupScrimmage(ps, op, dp);
    }
    this.ball = this.freshBall();
    this.ball.x = this.losX;
    this.ball.y = this.ballY;
    this.ball.z = 0.2;
    this.setPhase('presnap', this.settings.playClockSec);
    this.playClock = this.settings.playClockSec;
    const center = this.athletes.find((a) => a.team === ps.offense && a.slot === 'C');
    if (center) {
      this.ball.x = this.losX;
      this.ball.y = this.ballY;
    }
    // CPU snap timing
    this.presnapSnapAt = this.time + this.rnd(1.6, 3.0);
    this.hooks.field(this.fieldList());
    this.sendAssignments();
    this.hooks.sound('huddle');
    this.broadcastState();
  }

  private setupScrimmage(ps: PlayState, op: OffPlay, dp: DefPlay) {
    const off = ps.offense;
    const def = ps.defense;
    const d = this.dirs[off];
    const of = OFF_FORMATIONS[op.formation];
    const offEntries = this.fillSlots(off, of.slots, 'off');
    of.slots.forEach((s, i) => {
      const a = this.makeAthlete(off, s.id, s.pos, offEntries[i], i, this.losX + d * s.x, this.clampY(this.ballY + s.y));
      this.athletes.push(a);
    });
    const df = DEF_FORMATIONS[dp.formation];
    const defEntries = this.fillSlots(def, df.slots, 'def');
    df.slots.forEach((s, i) => {
      const a = this.makeAthlete(def, s.id, s.pos, defEntries[i], i, this.losX + d * s.x, this.clampY(this.ballY + s.y));
      this.athletes.push(a);
    });
    // Offensive roles
    const offA = this.athletes.filter((a) => a.team === off);
    for (const a of offA) {
      const slot = of.slots.find((s) => s.id === a.slot)!;
      const blk = op.blocks[a.slot] as OffBlock | undefined;
      const rn = op.routes[a.slot];
      if (a.slot === 'QB') {
        if (ps.stKind === 'kneel') { a.role = 'qb_kneel'; a.assignLabel = 'Take a knee'; }
        else if (ps.stKind === 'spike') { a.role = 'qb_spike'; a.assignLabel = 'Spike the ball'; }
        else if (op.type === 'run') { a.role = op.scheme === 'toss' ? 'qb_pitch' : 'qb_hand'; a.assignLabel = op.scheme === 'toss' ? 'Pitch to the tailback (E), keep with R' : 'Hand off (auto at mesh, E), keep with R'; }
        else if (op.type === 'qbrun') { a.role = 'qb_run'; a.assignLabel = op.scheme === 'sneak' ? 'Sneak behind the center' : 'Drop, then run the draw'; }
        else { a.role = 'qb_pass'; a.assignLabel = `Drop ${op.drop ?? 6} yds, read ${op.reads.join(' → ')}`; }
      } else if (rn && ROUTES[rn]) {
        a.role = 'route';
        const side = slot.y < 0 ? -1 : 1;
        a.route = ROUTES[rn].pts.map(([dx, out]) => [a.x + d * dx, this.clampY(a.y + out * side)] as [number, number]);
        a.routeExtend = ROUTES[rn].extend;
        a.routeIdx = 0;
        a.assignLabel = `Route: ${rn}`;
      } else if (op.carrier === a.slot) {
        a.role = 'carrier_path';
        a.assignLabel = `Take the handoff — hole at ${op.aim! > 0 ? 'right' : op.aim! < 0 ? 'left' : 'middle'}`;
      } else if (blk) {
        a.role = blk === 'pass' ? 'block_pass' : blk === 'run' ? 'block_run' : blk === 'pull' ? 'pull' : blk === 'lead' ? 'lead' : blk === 'release' ? 'release' : 'runblock';
        a.assignLabel = { pass: 'Pass protect', run: 'Run block', pull: 'Pull and kick out', lead: 'Lead block through the hole', release: 'Hold, then release for the screen', runblock: 'Block the nearest defender' }[blk];
      } else {
        a.role = a.pos === 'OL' ? 'block_pass' : 'block_pass';
        a.assignLabel = 'Pass protect';
      }
      if (ps.stKind === 'kneel' || ps.stKind === 'spike') {
        if (a.slot !== 'QB') { a.role = 'block_pass'; a.assignLabel = 'Protect'; }
      }
    }
    // Defensive roles + alignment over receivers
    const defA = this.athletes.filter((a) => a.team === def);
    const receivers = offA.filter((a) => a.pos === 'WR' || a.pos === 'TE' || a.pos === 'RB').sort((x, y) => x.y - y.y);
    const wides = receivers.filter((r) => r.pos === 'WR');
    const cbs = defA.filter((a) => a.pos === 'CB').sort((x, y) => x.y - y.y);
    if (cbs.length && wides.length) {
      const left = wides[0];
      const right = wides[wides.length - 1];
      cbs[0].y = left.y;
      if (cbs.length > 1 && right !== left) cbs[cbs.length - 1].y = right.y;
      const inner = cbs.slice(1, -1);
      const innerRec = wides.filter((w) => w !== left && w !== right);
      inner.forEach((c, i) => {
        if (innerRec[i]) c.y = innerRec[i].y;
      });
    }
    const aggressive = this.gameplans[def].defense === 'Aggressive blitzing' || this.gameplans[def].defense === 'Man coverage';
    for (const a of defA) {
      const asg = dp.assignments[a.slot] ?? { t: 'zone', z: 'hookM' };
      a.role = asg.t === 'rush' ? 'rush' : asg.t === 'blitz' ? 'blitz' : asg.t === 'man' ? 'man' : asg.t === 'spy' ? 'spy' : 'zone';
      if (asg.t === 'zone') {
        const z = ZONES[asg.z];
        a.zone = { x: this.losX + d * z.depth, y: z.rel ? this.clampY(this.ballY + z.y) : z.y, deep: !!z.deep };
        a.assignLabel = `Zone: ${asg.z}`;
      } else a.assignLabel = { rush: 'Rush the passer', blitz: 'Blitz', man: 'Man coverage', spy: 'Spy the QB' }[asg.t];
      if (a.pos === 'CB' && asg.t === 'man') a.x = this.losX + d * (aggressive ? 1.5 : 4.5);
    }
    // Man assignments: greedy by lateral proximity, CBs first
    const manDefs = defA.filter((a) => a.role === 'man').sort((x, y) => (x.pos === 'CB' ? 0 : x.pos === 'S' ? 1 : 2) - (y.pos === 'CB' ? 0 : y.pos === 'S' ? 1 : 2));
    const eligible = offA.filter((a) => a.pos === 'WR' || a.pos === 'TE' || (a.pos === 'RB'));
    const taken = new Set<number>();
    for (const m of manDefs) {
      let best: Athlete | null = null;
      let bd = Infinity;
      for (const r of eligible) {
        if (taken.has(r.id)) continue;
        const pri = r.pos === 'WR' ? 0 : r.pos === 'TE' ? 3 : 6;
        const dd = Math.abs(r.y - m.y) + pri * (m.pos === 'CB' ? 1 : -0.3);
        if (dd < bd) { bd = dd; best = r; }
      }
      if (best) {
        taken.add(best.id);
        m.manTarget = best.id;
        m.assignLabel = `Man: #${best.number} ${best.pos}`;
      } else {
        m.role = 'zone';
        m.zone = { x: this.losX + d * 8, y: this.ballY, deep: false };
        m.assignLabel = 'Robber (hook zone)';
      }
    }
  }

  private setupKickoff(ps: PlayState) {
    const k = ps.offense;
    const r = ps.defense;
    const dk = this.dirs[k];
    const kickX = this.situation === 'free_kick' ? this.yardLineX(k, 20) : this.yardLineX(k, 35);
    this.losX = kickX;
    this.ballY = FIELD_WIDTH / 2;
    const kSlots: { id: string; pos: PositionGroup | 'ST' }[] = [{ id: 'K', pos: 'K' }];
    for (let i = 0; i < 10; i++) kSlots.push({ id: `KC${i}`, pos: 'ST' });
    const kEntries = this.fillSlots(k, kSlots, 'st');
    kSlots.forEach((s, i) => {
      let x: number, y: number;
      if (s.id === 'K') { x = kickX - dk * 6; y = FIELD_WIDTH / 2; }
      else {
        const lane = i <= 5 ? i - 1 : i; // skip center lane
        x = kickX - dk * 1;
        y = 4 + lane * (45.3 / 10);
      }
      const a = this.makeAthlete(k, s.id, s.pos, kEntries[i], i, x, y);
      a.role = s.id === 'K' ? 'kicker' : 'cover';
      a.assignLabel = s.id === 'K' ? 'Kick off (Space: power, Space: accuracy)' : 'Cover the kick — stay in your lane';
      this.athletes.push(a);
    });
    const rSlots: { id: string; pos: PositionGroup | 'ST' }[] = [{ id: 'KR', pos: 'RB' }, { id: 'KR2', pos: 'WR' }];
    for (let i = 0; i < 9; i++) rSlots.push({ id: `RB${i}`, pos: 'ST' });
    const rEntries = this.fillSlots(r, rSlots, 'st');
    const rGoal = this.ownGoal(r);
    const dr = this.dirs[r];
    rSlots.forEach((s, i) => {
      let x: number, y: number;
      if (s.id === 'KR') { x = rGoal + dr * 4; y = FIELD_WIDTH / 2; }
      else if (s.id === 'KR2') { x = rGoal + dr * 12; y = FIELD_WIDTH / 2 - 6; }
      else if (i < 7) { x = kickX + dk * 12; y = 8 + (i - 2) * 9; }
      else { x = kickX + dk * 24; y = 12 + (i - 7) * 10; }
      const a = this.makeAthlete(r, s.id, s.pos, rEntries[i], i, x, this.clampY(y));
      a.role = s.id === 'KR' || s.id === 'KR2' ? 'returner' : 'st_block';
      a.assignLabel = a.role === 'returner' ? 'Field the kick and return it (R = kneel/fair catch)' : 'Set up the return — block';
      this.athletes.push(a);
    });
  }

  private setupPunt(ps: PlayState) {
    const off = ps.offense;
    const def = ps.defense;
    const d = this.dirs[off];
    const L = this.losX;
    const pSlots: { id: string; pos: PositionGroup | 'ST'; x: number; y: number; role: AIRole; label: string }[] = [
      { id: 'C', pos: 'OL', x: -0.7, y: 0, role: 'snapper', label: 'Long snap, then protect' },
      { id: 'LG', pos: 'OL', x: -1, y: -1.6, role: 'block_pass', label: 'Protect the punter' },
      { id: 'RG', pos: 'OL', x: -1, y: 1.6, role: 'block_pass', label: 'Protect the punter' },
      { id: 'LT', pos: 'OL', x: -1, y: -3.2, role: 'block_pass', label: 'Protect the punter' },
      { id: 'RT', pos: 'OL', x: -1, y: 3.2, role: 'block_pass', label: 'Protect the punter' },
      { id: 'W1', pos: 'TE', x: -2, y: -5, role: 'block_pass', label: 'Wing: protect then cover' },
      { id: 'W2', pos: 'TE', x: -2, y: 5, role: 'block_pass', label: 'Wing: protect then cover' },
      { id: 'G1', pos: 'WR', x: -1, y: -18, role: 'cover', label: 'Gunner: get downfield' },
      { id: 'G2', pos: 'CB', x: -1, y: 18, role: 'cover', label: 'Gunner: get downfield' },
      { id: 'PP', pos: 'RB', x: -6, y: 1, role: 'block_pass', label: 'Personal protector' },
      { id: 'P', pos: 'P', x: -14, y: 0, role: 'kicker', label: 'Punt (Space: power, Space: accuracy)' },
    ];
    const pe = this.fillSlots(off, pSlots, 'st');
    pSlots.forEach((s, i) => {
      const a = this.makeAthlete(off, s.id, s.pos, pe[i], i, L + d * s.x, this.clampY(this.ballY + s.y));
      a.role = s.role;
      a.assignLabel = s.label;
      this.athletes.push(a);
    });
    const rSlots: { id: string; pos: PositionGroup | 'ST'; x: number; y: number; role: AIRole; label: string }[] = [
      { id: 'DE1', pos: 'DL', x: 1, y: -4.5, role: 'rush', label: 'Rush the punter' },
      { id: 'DT1', pos: 'DL', x: 1, y: -1.2, role: 'rush', label: 'Rush the punter' },
      { id: 'DT2', pos: 'DL', x: 1, y: 1.2, role: 'st_block', label: 'Hold up, then block' },
      { id: 'DE2', pos: 'DL', x: 1, y: 4.5, role: 'rush', label: 'Rush the punter' },
      { id: 'LB1', pos: 'LB', x: 4, y: -3, role: 'st_block', label: 'Block for the return' },
      { id: 'LB2', pos: 'LB', x: 4, y: 3, role: 'st_block', label: 'Block for the return' },
      { id: 'CB1', pos: 'CB', x: 1, y: -18, role: 'st_block', label: 'Jam the gunner' },
      { id: 'CB2', pos: 'CB', x: 1, y: 18, role: 'st_block', label: 'Jam the gunner' },
      { id: 'S1', pos: 'S', x: 12, y: -6, role: 'st_block', label: 'Block for the return' },
      { id: 'S2', pos: 'S', x: 12, y: 6, role: 'st_block', label: 'Block for the return' },
      { id: 'PR', pos: 'WR', x: 40, y: 0, role: 'returner', label: 'Field the punt (R = fair catch)' },
    ];
    const re = this.fillSlots(def, rSlots, 'st');
    rSlots.forEach((s, i) => {
      let x = L + d * s.x;
      if (s.id === 'PR') x = clamp(x, 6, 114);
      const a = this.makeAthlete(def, s.id, s.pos, re[i], i, x, this.clampY(this.ballY + s.y));
      a.role = s.role;
      a.assignLabel = s.label;
      if (s.id === 'PR' && this.toYardLine(def, x) < 5) a.x = this.yardLineX(def, 6);
      this.athletes.push(a);
    });
  }

  private setupFieldGoal(ps: PlayState) {
    const off = ps.offense;
    const def = ps.defense;
    const d = this.dirs[off];
    const L = this.losX;
    const fSlots: { id: string; pos: PositionGroup | 'ST'; x: number; y: number; role: AIRole; label: string }[] = [
      { id: 'C', pos: 'OL', x: -0.7, y: 0, role: 'snapper', label: 'Snap, then protect' },
      { id: 'LG', pos: 'OL', x: -1, y: -1.6, role: 'block_pass', label: 'Protect the kick' },
      { id: 'RG', pos: 'OL', x: -1, y: 1.6, role: 'block_pass', label: 'Protect the kick' },
      { id: 'LT', pos: 'OL', x: -1, y: -3.2, role: 'block_pass', label: 'Protect the kick' },
      { id: 'RT', pos: 'OL', x: -1, y: 3.2, role: 'block_pass', label: 'Protect the kick' },
      { id: 'TE', pos: 'TE', x: -1, y: -4.8, role: 'block_pass', label: 'Protect the kick' },
      { id: 'TE2', pos: 'TE', x: -1, y: 4.8, role: 'block_pass', label: 'Protect the kick' },
      { id: 'W1', pos: 'TE', x: -2, y: -6, role: 'block_pass', label: 'Wing: seal the edge' },
      { id: 'W2', pos: 'TE', x: -2, y: 6, role: 'block_pass', label: 'Wing: seal the edge' },
      { id: 'H', pos: 'QB', x: -7, y: 0, role: 'holder', label: 'Hold for the kick' },
      { id: 'K', pos: 'K', x: -9.5, y: -1.5, role: 'kicker', label: 'Kick (Space: power, Space: accuracy)' },
    ];
    const fe = this.fillSlots(off, fSlots, 'st');
    fSlots.forEach((s, i) => {
      const a = this.makeAthlete(off, s.id, s.pos, fe[i], i, L + d * s.x, this.clampY(this.ballY + s.y));
      a.role = s.role;
      a.assignLabel = s.label;
      this.athletes.push(a);
    });
    const df = DEF_FORMATIONS.goalline;
    const de = this.fillSlots(def, df.slots, 'def');
    df.slots.forEach((s, i) => {
      const a = this.makeAthlete(def, s.id, s.pos, de[i], i, L + d * Math.max(1, s.x * 0.6), this.clampY(this.ballY + s.y));
      a.role = 'rush';
      a.assignLabel = 'Block the kick!';
      this.athletes.push(a);
    });
  }

  private sendAssignments() {
    const ps = this.play!;
    for (const t of [0, 1] as TeamIndex[]) {
      const mine = this.athletes.filter((a) => a.team === t);
      const assignments: Assignment[] = mine.map((a) => {
        const asg: Assignment = { athleteId: a.id, kind: 'none', label: a.assignLabel };
        if (a.route) { asg.kind = 'route'; asg.path = [[a.x, a.y], ...a.route]; }
        else if (a.role === 'carrier_path' && ps.offPlay?.aim !== undefined) {
          const d = this.dirs[a.team];
          asg.kind = 'carry';
          asg.path = [[a.x, a.y], [this.losX + d * 0.5, this.clampY(this.ballY + ps.offPlay.aim)], [this.losX + d * 6, this.clampY(this.ballY + ps.offPlay.aim * 1.3)]];
        } else if (a.role === 'man') { asg.kind = 'man'; asg.targetId = a.manTarget ?? undefined; }
        else if (a.role === 'zone' && a.zone) { asg.kind = 'zone'; asg.zone = [a.zone.x, a.zone.y]; }
        else if (a.role === 'rush' || a.role === 'blitz') asg.kind = a.role;
        else if (a.role.startsWith('block') || a.role === 'pull' || a.role === 'lead' || a.role === 'runblock' || a.role === 'release' || a.role === 'st_block' || a.role === 'snapper') asg.kind = 'block';
        else if (a.role.startsWith('qb')) asg.kind = a.role === 'qb_pass' ? 'pass' : 'carry';
        else if (a.role === 'kicker') asg.kind = 'kick';
        else if (a.role === 'returner') asg.kind = 'return';
        else if (a.role === 'cover') asg.kind = 'cover';
        else if (a.role === 'spy') asg.kind = 'spy';
        else if (a.role === 'holder') asg.kind = 'hold';
        return asg;
      });
      let side: AssignmentMsg['side'] = t === ps.offense ? 'offense' : 'defense';
      let playName = '';
      if (ps.stKind && ps.stKind !== 'kneel' && ps.stKind !== 'spike') { side = 'special'; playName = { kickoff: 'Kickoff', onside: 'Onside Kick', punt: 'Punt', fg: 'Field Goal', xp: 'Extra Point', kneel: '', spike: '' }[ps.stKind]; if (t !== ps.offense) playName = ps.stKind === 'punt' ? 'Punt Return' : ps.stKind === 'kickoff' || ps.stKind === 'onside' ? 'Kick Return' : 'FG Block'; }
      else playName = t === ps.offense ? (ps.stKind === 'kneel' ? 'QB Kneel' : ps.stKind === 'spike' ? 'Spike' : `${OFF_FORMATIONS[ps.offPlay!.formation].name} — ${ps.offPlay!.name}`) : `${DEF_FORMATIONS[ps.defPlay!.formation].name} — ${ps.defPlay!.name}`;
      const msg: AssignmentMsg = { team: t, side, playName, assignments };
      if (t === ps.offense && ps.offPlay && !ps.stKind) msg.reads = this.readNumbers();
      this.hooks.assign(t, msg);
    }
  }

  /** Map receiver athlete id -> number key for QB targeting */
  readNumbers(): Record<number, number> {
    const ps = this.play;
    const out: Record<number, number> = {};
    if (!ps || !ps.offPlay) return out;
    const off = this.athletes.filter((a) => a.team === ps.offense);
    let n = 1;
    for (const slot of ps.offPlay.reads) {
      const a = off.find((x) => x.slot === slot);
      if (a && n <= 5) out[a.id] = n++;
    }
    for (const a of off) {
      if (n > 5) break;
      if (out[a.id] === undefined && (a.pos === 'WR' || a.pos === 'TE' || a.pos === 'RB')) out[a.id] = n++;
    }
    return out;
  }

  fieldList(): FieldAthlete[] {
    return this.athletes.map((a) => {
      const cap = a.userKey ? (this.captains[a.team].c === a.userKey ? 'C' : this.captains[a.team].a === a.userKey ? 'A' : undefined) : undefined;
      return { id: a.id, name: a.name, number: a.number, team: a.team, pos: a.pos, slot: a.slot, human: a.human, userId: a.userKey ?? undefined, captain: cap, skin: a.skin, range: a.pos === 'QB' ? Math.round(this.throwRange(a)) : undefined };
    });
  }

  // ====================================================================
  // Input
  // ====================================================================
  setInput(userKey: UserKey, mx: number, my: number, sprint: boolean, hold: boolean) {
    const a = this.athleteForUser(userKey);
    if (!a) return;
    // server-side validation: direction vector clamped to unit length
    if (!Number.isFinite(mx) || !Number.isFinite(my)) return;
    const m = Math.hypot(mx, my);
    if (m > 1) { mx /= m; my /= m; }
    a.input.mx = mx;
    a.input.my = my;
    a.input.sprint = !!sprint;
    a.input.hold = !!hold;
    if (m > 0.2) a.input.lastMoveAt = this.time;
  }

  press(userKey: UserKey, action: string, arg?: number, aim?: { x: number; y: number }) {
    const a = this.athleteForUser(userKey);
    if (!a) return;
    if (action === 'throw') {
      // aimed pass: the human QB picks an exact spot on the field
      if (this.phase !== 'live' || !aim || !Number.isFinite(aim.x) || !Number.isFinite(aim.y)) return;
      this.throwToSpot(a, clamp(aim.x, -5, FIELD_LENGTH + 5), clamp(aim.y, -5, FIELD_WIDTH + 5));
      return;
    }
    if (action === 'call') {
      this.callForBall(a);
      return;
    }
    if (!['primary', 'secondary', 'special', 'adjust', 'target'].includes(action)) return;
    if (action === 'target') {
      if (typeof arg !== 'number' || arg < 1 || arg > 5) return;
      a.presses[`target${arg}`] = this.time;
      a.presses.targetSel = arg;
      return;
    }
    if (this.phase === 'presnap') {
      // pre-snap presses (e.g. Space to snap) never carry over into the live play as a throw/move
      this.presnapPress(a, action);
      return;
    }
    a.presses[action] = this.time;
  }

  private presnapPress(a: Athlete, action: string) {
    const ps = this.play;
    if (!ps || action !== 'primary') return;
    if (this.time - this.phaseStart < 1.0) return;
    const isSnapper = (ps.stKind === 'kickoff' || ps.stKind === 'onside') ? a.role === 'kicker' : ps.stKind === 'punt' || ps.stKind === 'fg' || ps.stKind === 'xp' ? a.role === 'kicker' : a.slot === 'QB';
    if (isSnapper && a.team === ps.offense) this.snap();
  }

  // ====================================================================
  // Presnap
  // ====================================================================
  private updatePresnap() {
    const ps = this.play!;
    this.playClock = Math.max(0, this.phaseDeadline - this.time);
    const off = ps.offense;
    const d = this.dirs[off];
    // humans: offense frozen (movement = false start), defense may shift but not cross the ball
    for (const a of this.athletes) {
      if (!a.human) continue;
      if (a.team === off) {
        // offense holds its stance until the snap (no false starts)
      } else if (ps.stKind !== 'kickoff' && ps.stKind !== 'onside') {
        // defensive shift: slow, must stay on own side; offsides judged at snap
        const sp = 2.5;
        a.x += a.input.mx * sp * DT;
        a.y = this.clampY(a.y + a.input.my * sp * DT);
        a.facing = d > 0 ? -1 : 1;
      }
    }
    const qbHuman = this.athletes.find((a) => a.team === off && a.human && (ps.stKind === 'kickoff' || ps.stKind === 'onside' || ps.stKind === 'punt' || ps.stKind === 'fg' || ps.stKind === 'xp' ? a.role === 'kicker' : a.slot === 'QB'));
    if (!qbHuman && this.time >= this.presnapSnapAt) {
      this.snap();
      return;
    }
    if (this.time >= this.phaseDeadline) {
      if (qbHuman && ps.stKind !== 'kickoff' && ps.stKind !== 'onside' && this.delayStreak < 1) {
        this.delayStreak++;
        this.preSnapPenalty('Delay of game', off, null);
      } else {
        if (qbHuman) this.emitEvent('Play clock expired again — the ball is snapped automatically.', 'info');
        this.snap();
      }
    }
  }

  private preSnapPenalty(name: string, team: TeamIndex, who: Athlete | null) {
    const ps = this.play!;
    const off = ps.offense;
    const yards = 5;
    this.stats.team[team].penalties++;
    this.stats.team[team].penaltyYds += yards;
    const d = this.dirs[off];
    let text: string;
    if (team === off) {
      const dist = this.toYardLine(off, this.losX);
      const y = Math.min(yards, dist / 2);
      this.losX -= d * y;
      text = `${name}, ${this.teams[team].abbr}${who ? ` #${who.number}` : ''}. ${Math.round(y)} yard penalty. Replay ${this.downLabel()}.`;
    } else {
      const toGoal = 100 - this.toYardLine(off, this.losX);
      const y = Math.min(yards, toGoal / 2);
      this.losX += d * y;
      if ((this.losX - this.firstDownX) * d >= 0) { this.down = 1; this.setFirstDown(); }
      text = `${name}, ${this.teams[team].abbr}${who ? ` #${who.number}` : ''}. ${Math.round(y)} yard penalty.`;
    }
    if (this.situation === 'pat') {
      // keep PAT situation, just move the ball
    }
    this.lastResult = text;
    this.emitEvent(text, 'penalty');
    this.hooks.sound('whistle');
    this.athletes.forEach((a) => (a.anim = ANIM.stand));
    this.setPhase('dead', BETWEEN_PLAYS_DEAD);
    this.nextDeadAction = null;
    this.broadcastState();
  }

  snap() {
    this.delayStreak = 0;
    const ps = this.play!;
    const off = ps.offense;
    const d = this.dirs[off];
    // offsides: any defender beyond the line of scrimmage at the snap
    if (ps.stKind !== 'kickoff' && ps.stKind !== 'onside') {
      const offside = this.athletes.find((a) => a.team === ps.defense && (a.x - this.losX) * d < 0.15);
      if (offside) {
        this.preSnapPenalty('Offsides', ps.defense, offside);
        return;
      }
    }
    this.setPhase('live');
    ps.snapAt = this.time;
    this.hooks.sound('hut');
    if (this.situation !== 'pat' && ps.stKind !== 'kickoff' && ps.stKind !== 'onside' && this.settings.drill === 'none' && !this.ot) {
      this.clockRunning = true;
    }
    if (ps.stKind === 'kickoff' || ps.stKind === 'onside') {
      this.ball.state = 'dead';
      this.ball.x = this.losX;
      this.ball.y = this.ballY;
      this.ball.z = 0.3;
      const k = this.athletes.find((a) => a.team === off && a.role === 'kicker')!;
      ps.meter = { phase: 1, start: this.time, power: 0, acc: 0, kickerId: k.id };
      return;
    }
    if (ps.stKind === 'punt' || ps.stKind === 'fg' || ps.stKind === 'xp') {
      const recv = this.athletes.find((a) => a.team === off && (ps.stKind === 'punt' ? a.slot === 'P' : a.slot === 'H'))!;
      this.launchSnap(recv);
      return;
    }
    // scrimmage: ball directly to the QB
    const qb = this.athletes.find((a) => a.team === off && a.slot === 'QB')!;
    this.giveBall(qb, 'qb');
    if (this.ball.carrier !== qb.id) return;
    for (const a of this.athletes) if (a.team === ps.defense && a.role === 'man') this.tryPress(a);
  }

  private launchSnap(to: Athlete) {
    const b = this.ball;
    b.state = 'air';
    b.fromX = this.losX;
    b.fromY = this.ballY;
    b.fromZ = 0.4;
    b.toX = to.x;
    b.toY = to.y;
    b.t = 0;
    b.dur = Math.hypot(to.x - this.losX, to.y - this.ballY) / 16;
    b.arc = 0.3;
    b.passer = null;
    b.intended = to.id;
    b.lob = false;
    b.kickKind = null;
    (b as Ball & { snap?: boolean }).snap = true;
  }

  private tryPress(cb: Athlete) {
    const r = this.athlete(cb.manTarget);
    if (!r || Math.hypot(r.x - cb.x, r.y - cb.y) > 2.2) return;
    const p = 0.35 + (cb.attrs.press - r.attrs.release) / 150;
    if (this.rng() < p) r.jamUntil = this.time + 0.5 + this.rnd(0, 0.5);
    else cb.stunUntil = this.time + 0.35;
  }

  // ====================================================================
  // Live play
  // ====================================================================
  private updateLive() {
    const ps = this.play!;
    if (this.clockRunning) this.tickClock();
    // record histories
    for (const a of this.athletes) {
      a.history.push({ x: a.x, y: a.y });
      if (a.history.length > 24) a.history.shift();
    }
    // meter / kicks
    if (ps.meter && ps.meter.phase > 0 && ps.meter.phase < 3) this.updateMeter();
    // AI decisions + human actions
    for (const a of this.athletes) {
      if (ps.ended) return;
      if (a.human) {
        if (a.role === 'qb_kneel' || a.role === 'qb_spike') autoQbSpecial(this, a);
        else {
          if (this.inPocket(a)) qbPocketAI(this, a);
          this.handleHumanActions(a);
        }
      } else runAI(this, a);
    }
    cpuDefenderActions(this);
    if (ps.ended) return;
    cpuCarrierMoves(this);
    this.updateEngagements();
    // movement
    if (ps.ended) return;
    for (const a of this.athletes) this.moveAthlete(a);
    this.separate();
    this.updateBall();
    if (ps.ended) return;
    this.checkBallCarrierBounds();
    if (ps.ended) return;
    this.humanContactTackles();
    if (this.time - ps.snapAt > 45) {
      // safety valve: never let a play run forever
      const c = this.carrier();
      this.endWithSpot(c ? c.x : this.ball.x, c ? c.team : ps.ballTeam, 'down');
    }
  }

  private maxSpeed(a: Athlete) {
    return 4.6 + a.attrs.speed * 0.05;
  }
  private staminaFactor(a: Athlete) {
    return 0.8 + 0.2 * (a.stamina / 100);
  }

  private desiredMove(a: Athlete): { mx: number; my: number; sprint: boolean } {
    if (a.human && !this.inPocket(a)) return { mx: a.input.mx, my: a.input.my, sprint: a.input.sprint };
    if (!a.aiTarget) return { mx: 0, my: 0, sprint: false };
    const dx = a.aiTarget.x - a.x;
    const dy = a.aiTarget.y - a.y;
    const d = Math.hypot(dx, dy);
    if (d < 0.15) return { mx: 0, my: 0, sprint: false };
    const m = Math.min(1, d / 0.8);
    return { mx: (dx / d) * m, my: (dy / d) * m, sprint: a.aiSprint };
  }

  private moveAthlete(a: Athlete) {
    const t = this.time;
    if (a.animUntil < t && a.anim !== ANIM.down) a.anim = ANIM.stand;
    if (t < a.downUntil) {
      a.vx *= 0.75; a.vy *= 0.75;
      a.x += a.vx * DT; a.y += a.vy * DT;
      a.anim = a.anim === ANIM.dive ? ANIM.dive : ANIM.down;
      return;
    }
    if (a.anim === ANIM.down || a.anim === ANIM.dive) a.anim = ANIM.stand;
    if (a.engagedWith != null || a.blockers.length) return; // moved by engagement system
    if (t < a.stunUntil) {
      a.vx *= 0.8; a.vy *= 0.8;
      a.x += a.vx * DT; a.y += a.vy * DT;
      return;
    }
    const ps = this.play!;
    // kickers/holders/QB in FG/punt are positioned by the kick logic
    if ((a.role === 'kicker' || a.role === 'holder') && ps.meter && ps.meter.phase < 3 && ps.stKind !== 'kickoff' && ps.stKind !== 'onside') return;
    if (a.role === 'kicker' && (ps.stKind === 'kickoff' || ps.stKind === 'onside') && !ps.kicked) {
      // run up to the ball
      const dx = this.losX - a.x;
      if (ps.meter && ps.meter.phase >= 1 && Math.abs(dx) > 0.6) { a.vx = Math.sign(dx) * 5; a.x += a.vx * DT; }
      return;
    }
    let { mx, my, sprint } = this.desiredMove(a);
    const mag = Math.min(1, Math.hypot(mx, my));
    let top = this.maxSpeed(a) * (sprint ? 1 : 0.74) * this.staminaFactor(a);
    if (a.jamUntil > t) top *= 0.35;
    if (this.ball.carrier === a.id && a.input.hold && a.human) top *= 0.9;
    if (a.anim === ANIM.spin && a.animUntil > t) top *= 0.85;
    const holdingQB = this.ball.carrier === a.id && a.slot === 'QB' && !ps.passThrown && ps.offPlay && (ps.offPlay.type === 'pass' || ps.offPlay.type === 'pa' || ps.offPlay.type === 'screen');
    if (holdingQB && !sprint) top *= 0.9;
    if ((a.role === 'rush' || a.role === 'blitz') && a.team !== ps.offense && !ps.passThrown && !ps.qbScrambling) {
      const c = this.athlete(this.ball.carrier);
      if (c && c.slot === 'QB' && this.isBehindLos(c)) {
        // pass rush pacing: a slower get-off (reaction), then rushers have to work through traffic and keep
        // their lanes, and blitzers start deeper and must read before committing — so pressure builds instead of arriving instantly
        const getOff = 0.25 + (99 - a.attrs.reaction) / 300;
        top *= this.time - ps.snapAt < getOff ? 0.35 : a.role === 'blitz' ? 0.74 : 0.82;
      }
    }
    let tvx = 0, tvy = 0;
    if (mag > 0.05) { tvx = (mx / Math.hypot(mx, my)) * top * mag; tvy = (my / Math.hypot(mx, my)) * top * mag; }
    const accel = (7 + a.attrs.acceleration * 0.09) * this.staminaFactor(a) * (1 + a.attrs.agility / 400);
    let dvx = tvx - a.vx, dvy = tvy - a.vy;
    const dv = Math.hypot(dvx, dvy);
    const lim = accel * DT * (dv > 0 && (tvx * a.vx + tvy * a.vy) < 0 ? 1.25 : 1);
    if (dv > lim) { dvx = (dvx / dv) * lim; dvy = (dvy / dv) * lim; }
    a.vx += dvx; a.vy += dvy;
    a.x += a.vx * DT;
    a.y += a.vy * DT;
    const sp = Math.hypot(a.vx, a.vy);
    if (Math.abs(a.vx) > 0.3) a.facing = a.vx > 0 ? 1 : -1;
    if (a.animUntil < t) a.anim = sp > 0.6 ? ANIM.run : ANIM.stand;
    // stamina
    if (sprint && sp > this.maxSpeed(a) * 0.6) a.stamina -= (5.5 - a.attrs.stamina * 0.03) * DT;
    else if (sp < 2) a.stamina += 1.5 * DT;
    a.stamina = clamp(a.stamina, 0, 100);
    // keep non-carriers roughly on the field
    if (this.ball.carrier !== a.id) {
      a.x = clamp(a.x, -3, FIELD_LENGTH + 3);
      a.y = clamp(a.y, -3, FIELD_WIDTH + 3);
    }
  }

  private separate() {
    const A = this.athletes;
    for (let i = 0; i < A.length; i++) {
      for (let j = i + 1; j < A.length; j++) {
        const a = A[i], b = A[j];
        if (a.engagedWith === b.id || b.engagedWith === a.id) continue;
        if (this.time < a.downUntil || this.time < b.downUntil) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        const min = PLAYER_RADIUS * 2 * 0.85;
        if (d > 0.0001 && d < min) {
          const push = (min - d) / 2;
          const ux = dx / d, uy = dy / d;
          // heavier players move less
          const wa = b.attrs.strength / (a.attrs.strength + b.attrs.strength);
          a.x -= ux * push * 2 * wa; a.y -= uy * push * 2 * wa;
          b.x += ux * push * 2 * (1 - wa); b.y += uy * push * 2 * (1 - wa);
        }
      }
    }
  }

  // ------------------------------------------------------------------
  // Blocking engagements
  // ------------------------------------------------------------------
  isBlocker(a: Athlete): boolean {
    const ps = this.play!;
    if (a.team === ps.ballTeam) {
      if (this.ball.carrier === a.id) return false;
      if (['block_pass', 'block_run', 'pull', 'lead', 'release', 'runblock', 'st_block', 'snapper'].includes(a.role)) return true;
      // after the catch / handoff, everyone blocks (receivers need a moment to turn and find a man)
      const c = this.carrier();
      const lastSeg = ps.segments[ps.segments.length - 1];
      const segAge = lastSeg ? this.time - ((lastSeg as CarrySegment & { at?: number }).at ?? 0) : 0;
      if (c && c.slot !== 'QB' && c.team === a.team) return a.pos === 'OL' || segAge > 0.8;
      if (c && c.slot === 'QB' && ps.qbScrambling && c.team === a.team) return a.role !== 'route' || this.time - ps.snapAt > 3;
      return false;
    }
    return false;
  }

  private updateEngagements() {
    const ps = this.play!;
    const t = this.time;
    const carrier = this.carrier();
    const runPlay = !!carrier && carrier.slot !== 'QB' ? true : !!(ps.offPlay && (ps.offPlay.type === 'run' || ps.offPlay.type === 'qbrun')) || ps.qbScrambling;
    // create new engagements
    for (const o of this.athletes) {
      if (o.engagedWith != null || t < o.noEngageUntil || t < o.downUntil || t < o.stunUntil) continue;
      if (!this.isBlocker(o)) continue;
      // human blockers engage when pressing primary or simply on contact
      for (const dfd of this.athletes) {
        if (dfd.team === o.team || dfd.id === this.ball.carrier) continue;
        if (t < dfd.downUntil || t < dfd.noEngageUntil || dfd.blockers.length >= 2) continue;
        if (ps.stKind && (ps.stKind === 'punt' || ps.stKind === 'kickoff' || ps.stKind === 'onside') && !ps.kicked && o.role === 'cover') continue;
        // pass protection: don't join a double team while a rusher is coming free
        if (!runPlay && dfd.blockers.length === 1 && this.freeRusherNear(o, 6)) continue;
        const d = Math.hypot(dfd.x - o.x, dfd.y - o.y);
        if (d < 1.05) {
          // pass blockers must stay near the line; downfield blocking only after the ball is out/carried
          o.engagedWith = dfd.id;
          dfd.blockers.push(o.id);
          ps.lastBlocker.set(dfd.id, o.id);
          ps.engageStart.set(`${o.id}:${dfd.id}`, t);
          o.anim = ANIM.block; dfd.anim = ANIM.block;
          if (ps.firstContactAt === Infinity) this.hooks.sound('pads');
          ps.firstContactAt = Math.min(ps.firstContactAt, t);
          break;
        }
      }
    }
    // pass protection: a blocker in a double team peels off to pick up a free rusher
    if (!runPlay) {
      for (const dfd of this.athletes) {
        if (dfd.blockers.length < 2) continue;
        for (const id of [...dfd.blockers]) {
          const b = this.athlete(id);
          if (!b || b.human || b.engagedWith !== dfd.id || !this.freeRusherNear(b, 6)) continue;
          b.engagedWith = null;
          dfd.blockers = dfd.blockers.filter((x) => x !== id);
          ps.engageStart.delete(`${b.id}:${dfd.id}`);
          break;
        }
      }
    }
    // resolve engagements
    for (const dfd of this.athletes) {
      if (!dfd.blockers.length) continue;
      const blockers = dfd.blockers.map((id) => this.athlete(id)).filter((b): b is Athlete => !!b && b.engagedWith === dfd.id && t >= b.downUntil);
      if (!blockers.length || t < dfd.downUntil) { this.release(dfd, blockers); continue; }
      // defender gives up blocks to chase a nearby ball carrier (arm tackle range)
      const bval = blockers.reduce((s, b) => s + this.blockValue(b, runPlay), 0) * (blockers.length > 1 ? 0.72 : 1);
      const sval = this.shedValue(dfd);
      const openField = !!carrier && (carrier.x - ps.losX) * this.dirs[carrier.team] > 1;
      let drift = (openField ? 0.45 : runPlay ? 0.16 : 0.02 + clamp((t - ps.snapAt - 3.5) * 0.12, 0, 0.3)) + (sval - bval) / (runPlay ? 45 : 70);
      // leverage: blocker between the defender and its objective
      const obj = carrier ?? this.athlete(this.ball.carrier) ?? null;
      if (obj) {
        const b0 = blockers[0];
        const toObj = Math.hypot(obj.x - dfd.x, obj.y - dfd.y);
        const viaB = Math.hypot(b0.x - dfd.x, b0.y - dfd.y) + Math.hypot(obj.x - b0.x, obj.y - b0.y);
        if (viaB - toObj < 0.6) drift -= 0.12; else drift += 0.1;
      }
      for (const b of blockers) if (b.human && b.presses.secondary && t - b.presses.secondary < 0.3) drift -= 0.25; // anchor
      drift += this.gauss() * 0.25;
      dfd.shed += drift * DT;
      // movement of the pile
      const dmove = dfd.human ? { mx: dfd.input.mx, my: dfd.input.my } : this.desiredMove(dfd);
      const b0 = blockers[0];
      let px = dfd.x - b0.x, py = dfd.y - b0.y;
      const pd = Math.hypot(px, py) || 1;
      px /= pd; py /= pd;
      // human blockers steer the drive direction
      if (b0.human && Math.hypot(b0.input.mx, b0.input.my) > 0.3) {
        const m = Math.hypot(b0.input.mx, b0.input.my);
        px = b0.input.mx / m; py = b0.input.my / m;
      }
      const push = clamp((bval - sval) / 25 + (runPlay ? 0.25 : 0), -0.6, 1.2) * (runPlay ? 1.5 : 0.5);
      // pass sets hold their ground: a rusher only slowly collapses the pocket (bull rush = strength vs anchor)
      const dsp = this.maxSpeed(dfd) * (runPlay ? 0.2 : 0.06 + clamp((sval - bval) / 300, 0, 0.08) + clamp((t - ps.snapAt - 3.5) * 0.06, 0, 0.14));
      dfd.vx = dmove.mx * dsp + px * push;
      dfd.vy = dmove.my * dsp + py * push;
      dfd.x += dfd.vx * DT;
      dfd.y += dfd.vy * DT;
      dfd.anim = ANIM.block;
      dfd.stamina = Math.max(0, dfd.stamina - 1.2 * DT);
      for (const b of blockers) {
        // keep blocker attached in front of defender
        const ux = b.x - dfd.x, uy = b.y - dfd.y;
        const ud = Math.hypot(ux, uy) || 1;
        b.x = dfd.x + (ux / ud) * 0.95;
        b.y = dfd.y + (uy / ud) * 0.95;
        b.vx = dfd.vx; b.vy = dfd.vy;
        b.anim = ANIM.block;
        b.stamina = Math.max(0, b.stamina - 1.2 * DT);
        if (Math.abs(ux) > 0.1) b.facing = ux < 0 ? 1 : -1;
      }
      if (Math.abs(dfd.x - b0.x) > 0.1) dfd.facing = b0.x > dfd.x ? 1 : -1;
      if (dfd.shed >= 1) {
        // defender wins
        for (const b of blockers) {
          this.stats.add(this.owner(b), 'blocksLost');
          b.stunUntil = t + 0.35;
        }
        ps.shedAt.set(dfd.id, t);
        dfd.noEngageUntil = t + 1.0;
        this.release(dfd, blockers);
      } else if (dfd.shed <= -1.3) {
        const humanPancake = blockers.some((b) => b.human && b.presses.special && t - b.presses.special < 0.4);
        if (humanPancake || (runPlay && this.rng() < 0.004)) {
          for (const b of blockers) { this.stats.add(this.owner(b), 'pancakes'); this.stats.add(this.owner(b), 'blocksWon'); }
          dfd.downUntil = t + 1.4;
          dfd.anim = ANIM.down;
          this.hooks.sound('pads');
          this.release(dfd, blockers);
        } else dfd.shed = -1.3;
      }
    }
  }

  /** an unblocked pass rusher / blitzer charging toward the pocket near this blocker */
  private freeRusherNear(o: Athlete, r: number) {
    const ps = this.play!;
    const qb = this.athlete(this.ball.carrier);
    if (!qb || qb.team !== o.team || qb.slot !== 'QB' || ps.passThrown) return false;
    return this.athletes.some((x) => x.team !== o.team && (x.role === 'rush' || x.role === 'blitz') && !x.blockers.length && this.time >= x.downUntil
      && Math.hypot(x.x - o.x, x.y - o.y) < r && Math.hypot(x.x - qb.x, x.y - qb.y) > 1.5);
  }

  private release(dfd: Athlete, blockers: Athlete[]) {
    const ps = this.play!;
    for (const b of blockers) {
      if (b.engagedWith === dfd.id) b.engagedWith = null;
      b.noEngageUntil = this.time + 0.8;
      const st = ps.engageStart.get(`${b.id}:${dfd.id}`);
      if (st !== undefined && this.time - st > 2.0 && dfd.shed < 1) this.stats.add(this.owner(b), 'blocksWon');
      ps.engageStart.delete(`${b.id}:${dfd.id}`);
    }
    for (const id of dfd.blockers) {
      const b = this.athlete(id);
      if (b && b.engagedWith === dfd.id) b.engagedWith = null;
    }
    dfd.blockers = [];
    dfd.shed = 0;
  }

  blockValue(b: Athlete, run: boolean) {
    const A = b.attrs;
    return (run ? A.runBlock : A.passBlock) * 0.45 + A.blockStrength * 0.25 + A.strength * 0.15 + A.blockTechnique * 0.15 - (100 - b.stamina) * 0.1;
  }
  shedValue(d: Athlete) {
    const A = d.attrs;
    return A.blockShedding * 0.45 + A.strength * 0.25 + Math.max(A.powerMoves, A.finesseMoves) * 0.3 - (100 - d.stamina) * 0.1;
  }

  /** pass-rush / shed move (human or CPU). */
  rushMove(d: Athlete, kind: 'power' | 'finesse') {
    const t = this.time;
    if ((d.cooldowns.rushMove ?? 0) > t || !d.blockers.length) return;
    d.cooldowns.rushMove = t + 2.0;
    d.stamina = Math.max(0, d.stamina - 5);
    const b = this.athlete(d.blockers[0]);
    if (!b) return;
    const att = kind === 'power' ? d.attrs.powerMoves * 0.6 + d.attrs.strength * 0.4 : d.attrs.finesseMoves * 0.7 + d.attrs.agility * 0.3;
    const res = kind === 'power' ? b.attrs.blockStrength * 0.6 + b.attrs.strength * 0.4 : b.attrs.blockTechnique * 0.7 + b.attrs.agility * 0.3;
    const p = clamp(0.3 + (att - res) / 160 + (d.stamina - b.stamina) / 400, 0.08, 0.75);
    if (this.rng() < p) {
      d.shed += 0.4;
      d.anim = kind === 'power' ? ANIM.block : ANIM.spin;
      d.animUntil = t + 0.35;
    } else d.shed -= 0.1;
  }

  // ------------------------------------------------------------------
  // Human actions (context-sensitive)
  // ------------------------------------------------------------------
  private consumed(a: Athlete, key: string) {
    const p = a.presses[key];
    if (p === undefined) return false;
    delete a.presses[key];
    return this.time - p < 0.25;
  }

  private handleHumanActions(a: Athlete) {
    const ps = this.play!;
    const b = this.ball;
    const t = this.time;
    // kicker meter
    if (ps.meter && ps.meter.kickerId === a.id && ps.meter.phase > 0 && ps.meter.phase < 3) {
      if (this.consumed(a, 'primary')) this.meterPress();
      return;
    }
    const isCarrier = b.state === 'held' && b.carrier === a.id;
    // targets
    for (let n = 1; n <= 5; n++) if (a.presses[`target${n}`] !== undefined) { delete a.presses[`target${n}`]; }
    if (isCarrier && a.slot === 'QB' && !ps.passThrown && !ps.qbScrambling && this.isBehindLos(a)) {
      const reads = this.readNumbers();
      const selN = a.presses.targetSel ?? 1;
      const targetId = Number(Object.keys(reads).find((k) => reads[Number(k)] === selN));
      const target = this.athlete(targetId);
      if (ps.offPlay && (ps.offPlay.type === 'run') && !ps.handoffDone) {
        if (this.consumed(a, 'secondary')) {
          const rb = this.athletes.filter((x) => x.team === a.team && x.pos === 'RB').sort((p, q) => Math.hypot(p.x - a.x, p.y - a.y) - Math.hypot(q.x - a.x, q.y - a.y))[0];
          if (rb && Math.hypot(rb.x - a.x, rb.y - a.y) < 1.8) this.handoff(a, rb);
          else if (rb && Math.hypot(rb.x - a.x, rb.y - a.y) < 8) this.pitch(a, rb);
        }
        if (this.consumed(a, 'adjust')) { ps.handoffDone = true; this.emitEvent('QB keeps it!', 'play'); ps.qbScrambling = true; this.recognizeRun(); }
        return;
      }
      void target;
      if (this.consumed(a, 'special')) this.throwAway(a);
      return;
    }
    if (isCarrier) {
      if (this.consumed(a, 'primary')) this.carrierMove(a, 'juke');
      else if (this.consumed(a, 'special')) this.carrierMove(a, 'spin');
      else if (this.consumed(a, 'secondary')) this.carrierMove(a, 'truck');
      if (this.consumed(a, 'adjust')) this.kneelInEndzone(a);
      return;
    }
    // returner fair catch / touchback signal
    if (a.role === 'returner' && (b.state === 'kick') && this.consumed(a, 'adjust')) {
      ps.fairCatchSignal = a.id;
      this.emitEvent(`#${a.number} signals for a fair catch.`, 'play');
      return;
    }
    const defending = a.team !== ps.ballTeam;
    if (defending) {
      const c = this.carrier();
      if (a.blockers.length) {
        if (this.consumed(a, 'primary')) this.rushMove(a, 'power');
        else if (this.consumed(a, 'secondary')) this.rushMove(a, 'finesse');
        if (c && Math.hypot(c.x - a.x, c.y - a.y) < 1.0 && this.consumed(a, 'special')) this.attemptTackle(a, c, 'normal', -0.25);
        return;
      }
      if (b.state === 'air' && Math.hypot(b.toX - a.x, b.toY - a.y) < 6) {
        // presses are read at catch resolution (swat = primary, intercept = secondary)
        return;
      }
      if (c) {
        const d = Math.hypot(c.x - a.x, c.y - a.y);
        if (this.consumed(a, "primary")) { if (d < 1.4) this.attemptTackle(a, c, "normal"); else this.whiff(a); }
        else if (this.consumed(a, 'secondary')) this.dive(a, c);
        else if (this.consumed(a, 'special')) { if (d < 1.35) this.attemptTackle(a, c, 'hit'); else this.whiff(a); }
      }
      return;
    }
    // offense non-carrier blockers: punch to engage
    if (this.isBlocker(a) && a.engagedWith == null && this.consumed(a, 'primary')) {
      const near = this.athletes.filter((x) => x.team !== a.team && x.id !== b.carrier && t >= x.downUntil && x.blockers.length < 2)
        .sort((p, q) => Math.hypot(p.x - a.x, p.y - a.y) - Math.hypot(q.x - a.x, q.y - a.y))[0];
      if (near && Math.hypot(near.x - a.x, near.y - a.y) < 1.7) {
        a.engagedWith = near.id;
        near.blockers.push(a.id);
        ps.engageStart.set(`${a.id}:${near.id}`, t);
        near.shed -= 0.2 + (a.attrs.impactBlock - 60) / 300;
      }
    }
  }

  private whiff(a: Athlete) {
    a.stunUntil = this.time + 0.3;
    a.tackleReadyAt = this.time + 0.4;
  }

  private isBehindLos(a: Athlete) {
    const ps = this.play!;
    return (a.x - ps.losX) * this.dirs[ps.offense] <= 0.6;
  }

  private kneelInEndzone(a: Athlete) {
    const ps = this.play!;
    if (this.toYardLine(a.team, a.x) <= 0 && ps.gainedInEndzone) this.endWithSpot(a.x, a.team, 'down');
  }

  carrierMove(a: Athlete, kind: 'juke' | 'spin' | 'truck') {
    const t = this.time;
    if ((a.cooldowns.move ?? 0) > t) return;
    const costs = { juke: 6, spin: 8, truck: 6 };
    if (a.stamina < costs[kind]) return;
    a.stamina -= costs[kind];
    a.cooldowns.move = t + (kind === 'juke' ? 1.1 : kind === 'spin' ? 1.8 : 1.4);
    a.anim = kind === 'juke' ? ANIM.juke : kind === 'spin' ? ANIM.spin : ANIM.block;
    a.animUntil = t + (kind === 'juke' ? 0.35 : kind === 'spin' ? 0.45 : 0.4);
    if (kind === 'juke') {
      // sharp lateral cut in the input direction (or away from nearest defender for CPU)
      let mx = a.human ? a.input.mx : 0, my = a.human ? a.input.my : 0;
      if (Math.hypot(mx, my) < 0.2) {
        const near = this.nearestOpponent(a);
        my = near && near.y > a.y ? -1 : 1;
        mx = this.dirs[a.team] * 0.5;
      }
      const m = Math.hypot(mx, my) || 1;
      const sp = Math.max(Math.hypot(a.vx, a.vy), 4) * (0.9 + a.attrs.juking / 500 + a.attrs.changeOfDirection / 600);
      a.vx = (mx / m) * sp;
      a.vy = (my / m) * sp;
    }
  }

  nearestOpponent(a: Athlete) {
    let best: Athlete | undefined;
    let bd = Infinity;
    for (const o of this.athletes) {
      if (o.team === a.team || this.time < o.downUntil) continue;
      const d = Math.hypot(o.x - a.x, o.y - a.y);
      if (d < bd) { bd = d; best = o; }
    }
    return best;
  }

  // ------------------------------------------------------------------
  // Ball handling
  // ------------------------------------------------------------------
  giveBall(a: Athlete, kind: CarrySegment['kind']) {
    const ps = this.play!;
    const b = this.ball;
    b.state = 'held';
    b.carrier = a.id;
    b.x = a.x; b.y = a.y; b.z = 1;
    const prevTeam = ps.ballTeam;
    ps.ballTeam = a.team;
    if (prevTeam !== a.team) {
      ps.turnover = ps.stKind === null || ps.stKind === 'kneel' || ps.stKind === 'spike' ? true : ps.turnover || (ps.stKind === 'fg' || ps.stKind === 'xp');
      ps.gainedInEndzone = this.toYardLine(a.team, a.x) <= 0;
      // drop blocks
      for (const x of this.athletes) { if (x.blockers.length) this.release(x, x.blockers.map((id) => this.athlete(id)!).filter(Boolean)); }
    }
    ps.segments.push({ athleteId: a.id, team: a.team, startX: a.x, kind, at: this.time } as CarrySegment);
    if ((kind === 'return_kick' || kind === 'return_punt') && !this.ot && this.settings.drill === 'none' && this.situation !== 'pat') this.clockRunning = true;
  }

  handoff(qb: Athlete, rb: Athlete) {
    const ps = this.play!;
    if (ps.handoffDone) return;
    ps.handoffDone = true;
    this.giveBall(rb, 'rush');
    this.recognizeRun();
    this.hooks.sound('handoff');
  }

  pitch(qb: Athlete, rb: Athlete) {
    const ps = this.play!;
    if (ps.handoffDone) return;
    ps.handoffDone = true;
    const b = this.ball;
    b.state = 'air';
    b.fromX = qb.x; b.fromY = qb.y; b.fromZ = 1;
    const T = Math.hypot(rb.x - qb.x, rb.y - qb.y) / 11 + 0.05;
    b.toX = rb.x + rb.vx * T; b.toY = rb.y + rb.vy * T;
    b.t = 0; b.dur = T; b.arc = 0.6; b.passer = null; b.intended = rb.id; b.lob = false; b.kickKind = null;
    (b as Ball & { pitch?: boolean }).pitch = true;
    this.recognizeRun();
  }

  recognizeRun() {
    const ps = this.play!;
    if (ps.runRecognizedAt === Infinity) ps.runRecognizedAt = this.time;
  }

  /** Longest pass this QB can throw (yards in the air), from throw power. */
  throwRange(qb: Athlete) {
    return 28 + qb.attrs.throwPower * 0.42; // 60 power ≈ 53 yds, 99 ≈ 70 yds
  }

  /** Human QB in the pocket on a pass: moved automatically (awareness-driven), throws by aiming at a spot. */
  inPocket(a: Athlete) {
    const ps = this.play;
    if (!ps || this.phase !== 'live' || a.slot !== 'QB' || ps.passThrown || ps.qbScrambling) return false;
    if (this.ball.state !== 'held' || this.ball.carrier !== a.id || !this.isBehindLos(a)) return false;
    return !!ps.offPlay && ps.offPlay.type !== 'run' && ps.offPlay.type !== 'qbrun' && !ps.stKind;
  }

  /**
   * Aimed pass (Retro Bowl style): the QB throws at an exact spot. Throw power limits how far the ball can go
   * (aiming past the range falls short); accuracy for that distance, pressure and fatigue scatter where it lands.
   */
  throwToSpot(qb: Athlete, ax: number, ay: number) {
    const ps = this.play!;
    if (ps.passThrown || this.ball.carrier !== qb.id || !this.isBehindLos(qb)) return;
    let dx = ax - qb.x, dy = ay - qb.y;
    let dist = Math.hypot(dx, dy);
    if (dist < 1.5) return;
    const range = this.throwRange(qb);
    if (dist > range) {
      // beyond his arm: the ball dies short of the spot
      const short = range * (0.92 + this.rng() * 0.06);
      dx *= short / dist; dy *= short / dist; dist = short;
    }
    let px = qb.x + dx, py = qb.y + dy;
    {
      // aim assist: a spot close to a receiver is led to where he will be when the ball arrives
      const T0 = dist / this.bulletSpeed(qb) + 0.05;
      let best: Athlete | null = null, bd = 3.5;
      for (const r of this.athletes) {
        if (r.team !== qb.team || r.id === qb.id || r.pos === 'OL' || this.time < r.downUntil) continue;
        const d0 = Math.min(Math.hypot(r.x - px, r.y - py), Math.hypot(r.x + r.vx * 0.6 - px, r.y + r.vy * 0.6 - py));
        if (d0 < bd) { bd = d0; best = r; }
      }
      if (best) {
        const lx = best.x + best.vx * T0, ly = best.y + best.vy * T0;
        const w = 0.75 * (1 - bd / 5);
        px += (lx - px) * w; py += (ly - py) * w;
        const nd = Math.hypot(px - qb.x, py - qb.y);
        if (nd > range) { px = qb.x + ((px - qb.x) * range) / nd; py = qb.y + ((py - qb.y) * range) / nd; }
        dist = Math.min(range, nd);
      }
    }
    const acc = dist < 12 ? qb.attrs.shortAcc : dist < 25 ? qb.attrs.mediumAcc : qb.attrs.deepAcc;
    let err = dist * (0.085 - acc * 0.00075) + 0.2;
    const pressure = this.athletes.some((d) => d.team !== qb.team && Math.hypot(d.x - qb.x, d.y - qb.y) < 2.3 && this.time >= d.downUntil);
    if (pressure) err *= 1.9 - qb.attrs.throwUnderPressure / 110;
    if (Math.hypot(qb.vx, qb.vy) > 2.5) err *= 1.5 - qb.attrs.throwOnRun / 130;
    if (qb.stamina < 30) err *= 1.15;
    const ang = this.rng() * Math.PI * 2;
    const r = Math.abs(this.gauss()) * err;
    px += Math.cos(ang) * r;
    py += Math.sin(ang) * r;
    // every pass is a bullet: fast and flat; stronger arms throw faster
    const land = Math.hypot(px - qb.x, py - qb.y);
    const T = land / this.bulletSpeed(qb) + 0.05;
    // the intended receiver (stats/coverage reads) is the eligible teammate closest to where the ball will land
    const elig = this.athletes.filter((x) => x.team === qb.team && x.id !== qb.id && x.pos !== 'OL');
    const target = elig.map((x) => ({ x, d: Math.hypot(x.x + x.vx * T - px, x.y + x.vy * T - py) })).sort((p, q) => p.d - q.d)[0];
    const b = this.ball;
    b.state = 'air';
    b.carrier = null;
    b.fromX = qb.x; b.fromY = qb.y; b.fromZ = 1.8;
    b.toX = px; b.toY = py;
    b.t = 0; b.dur = T; b.arc = 0.6 + land * 0.035;
    b.passer = qb.id; b.intended = target && target.d < 6 ? target.x.id : null; b.lob = false; b.kickKind = null;
    (b as Ball & { snap?: boolean; pitch?: boolean }).snap = false;
    (b as Ball & { pitch?: boolean }).pitch = false;
    ps.passThrown = true;
    ps.passerId = qb.id;
    ps.throwAt = this.time;
    this.undercutTried.clear();
    qb.anim = ANIM.throw;
    qb.animUntil = this.time + 0.35;
    this.stats.add(this.owner(qb), 'passAtt');
    if (b.intended != null) this.stats.add(this.owner(target!.x), 'targets');
    this.hooks.sound('throw');
  }

  /** A receiver asks for the ball: shown to his team; a CPU QB favours him if he is reasonably open. */
  callForBall(a: Athlete) {
    const ps = this.play;
    if (!ps || this.phase !== 'live' || ps.passThrown || a.team !== ps.offense || a.pos === 'OL' || a.slot === 'QB') return;
    if (this.ball.carrier === a.id) return;
    if (this.time - (a.calledAt ?? -9) < 1.5) return;
    a.calledAt = this.time;
    this.hooks.callForBall?.(a.team, a.id);
  }

  bulletSpeed(qb: Athlete) {
    return 17 + qb.attrs.throwPower * 0.11;
  }

  throwBall(qb: Athlete, target: Athlete, _kind: 'bullet' | 'lob') {
    const kind = 'bullet' as 'bullet' | 'lob'; // every pass is a bullet
    const ps = this.play!;
    if (ps.passThrown || this.ball.carrier !== qb.id || !this.isBehindLos(qb)) return;
    const tp = qb.attrs.throwPower;
    const speed = kind === 'lob' ? 13 + tp * 0.07 : 17 + tp * 0.11;
    let px = target.x, py = target.y, T = 0;
    for (let i = 0; i < 4; i++) {
      const dist = Math.hypot(px - qb.x, py - qb.y);
      T = dist / speed + (kind === 'lob' ? 0.3 : 0.05);
      px = target.x + target.vx * T;
      py = target.y + target.vy * T;
    }
    // human manual lead with movement keys
    if (qb.human && Math.hypot(qb.input.mx, qb.input.my) > 0.3) {
      px += qb.input.mx * 2.5;
      py += qb.input.my * 2.5;
    }
    const dist = Math.hypot(px - qb.x, py - qb.y);
    const acc = dist < 12 ? qb.attrs.shortAcc : dist < 25 ? qb.attrs.mediumAcc : qb.attrs.deepAcc;
    let err = dist * (0.13 - acc * 0.0008) + 0.5;
    err *= 1 + Math.max(0, dist - 15) / 30; // a deep bullet is hard to place
    const pressure = this.athletes.some((d) => d.team !== qb.team && Math.hypot(d.x - qb.x, d.y - qb.y) < 2.3 && this.time >= d.downUntil);
    if (pressure) err *= 1.9 - qb.attrs.throwUnderPressure / 110;
    const qsp = Math.hypot(qb.vx, qb.vy);
    if (qsp > 2.5) err *= 1.65 - qb.attrs.throwOnRun / 120;
    if (qb.stamina < 30) err *= 1.15;
    const ang = this.rng() * Math.PI * 2;
    const r = Math.abs(this.gauss()) * err;
    px += Math.cos(ang) * r;
    py += Math.sin(ang) * r;
    T = Math.hypot(px - qb.x, py - qb.y) / speed + (kind === 'lob' ? 0.3 : 0.05);
    const b = this.ball;
    b.state = 'air';
    b.carrier = null;
    b.fromX = qb.x; b.fromY = qb.y; b.fromZ = 1.8;
    b.toX = px; b.toY = py;
    b.t = 0; b.dur = T; b.arc = kind === 'lob' ? 3 + dist * 0.12 : 0.6 + dist * 0.035;
    b.passer = qb.id; b.intended = target.id; b.lob = kind === 'lob'; b.kickKind = null;
    (b as Ball & { snap?: boolean; pitch?: boolean }).snap = false;
    (b as Ball & { pitch?: boolean }).pitch = false;
    ps.passThrown = true;
    ps.passerId = qb.id;
    ps.throwAt = this.time;
    this.undercutTried.clear();
    qb.anim = ANIM.throw;
    qb.animUntil = this.time + 0.35;
    this.stats.add(this.owner(qb), 'passAtt');
    this.stats.add(this.owner(target), 'targets');
    this.hooks.sound('throw');
  }

  throwAway(qb: Athlete) {
    const ps = this.play!;
    if (ps.passThrown || this.ball.carrier !== qb.id) return;
    const b = this.ball;
    const side = qb.y < FIELD_WIDTH / 2 ? -4 : FIELD_WIDTH + 4;
    b.state = 'air';
    b.carrier = null;
    b.fromX = qb.x; b.fromY = qb.y; b.fromZ = 1.8;
    b.toX = ps.losX + this.dirs[qb.team] * 3; b.toY = side;
    b.dur = Math.hypot(b.toX - qb.x, b.toY - qb.y) / 22; b.t = 0; b.arc = 2;
    b.passer = qb.id; b.intended = null; b.lob = true; b.kickKind = null;
    ps.passThrown = true;
    ps.passerId = qb.id;
    ps.throwAt = this.time;
    qb.anim = ANIM.throw;
    qb.animUntil = this.time + 0.35;
    this.stats.add(this.owner(qb), 'passAtt');
    this.hooks.sound('throw');
  }

  private updateBall() {
    const b = this.ball;
    const ps = this.play!;
    if (b.state === 'held') {
      const c = this.athlete(b.carrier);
      if (c) { b.x = c.x + c.facing * 0.2; b.y = c.y; b.z = 1; }
      return;
    }
    if (b.state === 'air' && b.passer != null && b.t > 0.15) this.checkUndercut();
    if (b.state === 'air' || b.state === 'kick') {
      b.t += DT;
      const f = Math.min(1, b.t / b.dur);
      b.x = b.fromX + (b.toX - b.fromX) * f;
      b.y = b.fromY + (b.toY - b.fromY) * f;
      const toZ = b.state === 'kick' ? 0.2 : 1.1;
      b.z = b.fromZ + (toZ - b.fromZ) * f + b.arc * 4 * f * (1 - f);
      if (b.kickKind === 'fg' || b.kickKind === 'xp') {
        if (f >= 1) this.resolveFieldGoal();
        return;
      }
      if (f >= 1) {
        if (b.state === 'kick') this.resolveKickLanding();
        else this.resolveCatch();
      }
      return;
    }
    if (b.state === 'loose') {
      b.x += b.vx * DT;
      b.y += b.vy * DT;
      b.vx *= 0.94; b.vy *= 0.94;
      b.z = Math.max(0.2, b.z * 0.9);
      if (b.y < 0 || b.y > FIELD_WIDTH || b.x < 0 || b.x > FIELD_LENGTH) {
        // out of bounds: last team in possession keeps it (simplified)
        const last = ps.segments[ps.segments.length - 1];
        const team = last ? last.team : ps.offense;
        if (ps.stKind === 'kickoff' || ps.stKind === 'onside') {
          this.endWithSpot(clamp(b.x, 10, 110), ps.defense, 'down');
        } else this.endWithSpot(clamp(b.x, 0, 120), team, 'oob');
        return;
      }
      // recovery attempts
      const cands = this.athletes.filter((a) => this.time >= a.downUntil && this.time >= a.stunUntil && Math.hypot(a.x - b.x, a.y - b.y) < 0.95);
      for (const a of cands.sort(() => this.rng() - 0.5)) {
        if (ps.stKind === 'onside' && a.team === ps.offense && this.toYardLine(ps.offense, b.x) - this.toYardLine(ps.offense, ps.losX) < 10) continue;
        if (this.rng() < 0.22 + a.attrs.awareness / 600) {
          const kind = a.team === (ps.segments[ps.segments.length - 1]?.team ?? ps.offense) ? 'rush' : 'fumble_return';
          if (ps.stKind === 'kickoff' || ps.stKind === 'onside' || ps.stKind === 'punt') {
            if (a.team === ps.offense) this.emitEvent(`${this.teams[a.team].abbr} recovers the kick!`, 'turnover');
          } else if (kind === 'fumble_return') this.stats.add(this.owner(a), 'fr');
          else this.stats.add(this.owner(a), 'fr');
          this.giveBall(a, ps.stKind === 'kickoff' || ps.stKind === 'onside' ? 'return_kick' : ps.stKind === 'punt' ? 'return_punt' : kind);
          if (kind === 'fumble_return') this.emitEvent(`Fumble recovered by ${this.teams[a.team].abbr} #${a.number}!`, 'turnover');
          return;
        }
      }
      if (Math.hypot(b.vx, b.vy) < 0.05 && this.time - ps.snapAt > 30) this.endWithSpot(b.x, ps.ballTeam, 'down');
    }
  }

  /** Defenders sitting in the throwing lane can tip or pick off a low ball in flight. */
  private undercutTried = new Set<number>();
  private checkUndercut() {
    const b = this.ball;
    const ps = this.play!;
    if (b.z > 2.6 || b.t / b.dur > 0.92) return;
    for (const d of this.athletes) {
      if (d.team === ps.offense || this.undercutTried.has(d.id) || this.time < d.downUntil) continue;
      if (Math.hypot(d.x - b.x, d.y - b.y) > 0.75) continue;
      this.undercutTried.add(d.id);
      const nearLine = Math.abs(d.x - ps.losX) < 2.5;
      const tip = (nearLine ? 0.16 : 0.22) + Math.max(d.attrs.zoneCoverage, d.attrs.manCoverage) / 700;
      if (this.rng() > tip) continue;
      if (this.rng() < 0.13 + d.attrs.interception / 550) {
        this.interception(d, this.athlete(b.passer));
      } else {
        this.stats.add(this.owner(d), 'pbu');
        this.incomplete(null, nearLine ? `Tipped at the line by #${d.number}!` : `Tipped away by #${d.number}!`);
      }
      return;
    }
  }

  private resolveCatch() {
    const b = this.ball as Ball & { snap?: boolean; pitch?: boolean };
    const ps = this.play!;
    const t = this.time;
    if (b.snap) {
      b.snap = false;
      const to = this.athlete(b.intended)!;
      if (this.rng() < 0.985) {
        this.giveBall(to, 'qb');
        if (ps.stKind === 'punt' || ps.stKind === 'fg' || ps.stKind === 'xp') {
          ps.meter = { phase: 1, start: t, power: 0, acc: 0, kickerId: this.athletes.find((a) => a.team === ps.offense && a.role === 'kicker')!.id };
        }
      } else {
        this.emitEvent('Bad snap!', 'play');
        this.makeLoose(b.toX, b.toY, 1);
      }
      return;
    }
    if (b.pitch) {
      b.pitch = false;
      const to = this.athlete(b.intended)!;
      if (Math.hypot(to.x - b.x, to.y - b.y) < 1.8 && this.rng() < 0.96) this.giveBall(to, 'rush');
      else { this.emitEvent('The pitch is on the ground!', 'play'); this.makeLoose(b.x, b.y, 1.5); }
      return;
    }
    const passer = this.athlete(b.passer);
    if (b.toY < 0 || b.toY > FIELD_WIDTH || b.toX < 0 || b.toX > FIELD_LENGTH) {
      this.incomplete(null);
      return;
    }
    const near = this.athletes.filter((a) => t >= a.downUntil && a.id !== b.passer && Math.hypot(a.x - b.x, a.y - b.y) < 1.8);
    const pressed = (a: Athlete, k: string) => a.human && a.presses[k] !== undefined && t - a.presses[k] < 0.8;
    const reach = (a: Athlete) => (a.team === ps.offense ? 1.12 + a.attrs.spectacularCatch / 500 : 1.25) + (pressed(a, 'secondary') ? 0.25 + a.attrs.spectacularCatch / 400 : 0);
    const offense = near.filter((a) => a.team === ps.offense && a.pos !== 'OL' && Math.hypot(a.x - b.x, a.y - b.y) < reach(a)).sort((p, q) => Math.hypot(p.x - b.x, p.y - b.y) - Math.hypot(q.x - b.x, q.y - b.y));
    const defense = near.filter((a) => a.team !== ps.offense && Math.hypot(a.x - b.x, a.y - b.y) < reach(a)).sort((p, q) => Math.hypot(p.x - b.x, p.y - b.y) - Math.hypot(q.x - b.x, q.y - b.y));
    const closestOff = offense[0] ? Math.hypot(offense[0].x - b.x, offense[0].y - b.y) : 9;
    for (const d of defense) {
      const dist = Math.hypot(d.x - b.x, d.y - b.y);
      if (t < d.stunUntil) continue;
      let attempt: 'int' | 'swat' | null = null;
      if (d.human) attempt = pressed(d, 'secondary') ? 'int' : pressed(d, 'primary') ? 'swat' : dist < 0.7 ? 'swat' : null;
      else {
        const aware = this.time - ps.throwAt > 0.25 + (99 - d.attrs.awareness) / 300;
        if (!aware) continue;
        attempt = d.attrs.interception > 55 && dist < 0.9 && this.rng() < 0.45 ? 'int' : 'swat';
      }
      if (!attempt) continue;
      if (attempt === 'int') {
        let p = 0.1 + d.attrs.interception / 400 - dist * 0.12 + (d.human ? 0.08 : 0) + (b.lob ? 0.05 : 0);
        if (closestOff < dist) p -= 0.15;
        if (this.rng() < clamp(p, 0.015, 0.45)) {
          this.interception(d, passer);
          return;
        }
      } else {
        const cov = Math.max(d.attrs.manCoverage, d.attrs.zoneCoverage);
        let p = 0.24 + cov / 420 - dist * 0.2;
        if (closestOff < dist - 0.3) p -= 0.15;
        if (this.rng() < clamp(p, 0.03, 0.6)) {
          this.stats.add(this.owner(d), 'pbu');
          d.anim = ANIM.catch;
          d.animUntil = t + 0.3;
          this.incomplete(null, `Pass broken up by #${d.number}.`);
          return;
        }
      }
    }
    for (const r of offense) {
      const dist = Math.hypot(r.x - b.x, r.y - b.y);
      let p = 0.8 + r.attrs.catching / 400 - dist * 0.1;
      const contest = this.athletes.filter((d) => d.team !== r.team && t >= d.downUntil && Math.hypot(d.x - r.x, d.y - r.y) < 1.3).length;
      let contestPen = (0.3 - r.attrs.catchInTraffic / 500) * contest;
      // catching is automatic: in traffic the receiver goes up for it (aggressive), otherwise secures it
      if (contest > 0) { p -= 0.12; contestPen *= 0.6 + (99 - r.attrs.spectacularCatch) / 250; }
      p -= contestPen;
      if (!b.lob && passer && Math.hypot(passer.x - r.x, passer.y - r.y) < 7) p -= 0.05;
      if (r.id !== b.intended) p -= 0.08;
      if (this.rng() < clamp(p, 0.05, 0.97)) {
        if (r.y < 0 || r.y > FIELD_WIDTH) { this.incomplete(r, 'Caught out of bounds.'); return; }
        this.completion(r, passer);
        return;
      }
      if (r.id === b.intended && contest === 0 && p > 0.6) {
        this.stats.add(this.owner(r), 'drops');
        this.incomplete(r, `Dropped by #${r.number}!`);
        return;
      }
    }
    this.incomplete(null);
  }

  private completion(r: Athlete, passer: Athlete | undefined) {
    const ps = this.play!;
    if (passer) this.stats.add(this.owner(passer), 'passCmp');
    this.stats.add(this.owner(r), 'rec');
    r.anim = ANIM.catch;
    r.animUntil = this.time + 0.3;
    this.giveBall(r, 'rec');
    (ps as PlayState & { catchX?: number }).catchX = r.x;
    for (const d of this.athletes) {
      if (d.team !== r.team && Math.hypot(d.x - r.x, d.y - r.y) < 1.5 && this.time >= d.downUntil) { d.tackleReadyAt = 0; d.stunUntil = 0; }
    }
    r.vx *= 0.6; r.vy *= 0.6;
    this.recognizeRun();
    this.hooks.sound('catch');
  }

  private interception(d: Athlete, passer: Athlete | undefined) {
    if (passer) this.stats.add(this.owner(passer), 'passInt');
    this.stats.add(this.owner(d), 'ints');
    d.anim = ANIM.catch;
    d.animUntil = this.time + 0.3;
    this.giveBall(d, 'int_return');
    this.recognizeRun();
    this.emitEvent(`INTERCEPTED by ${this.teams[d.team].abbr} #${d.number} ${d.name}!`, 'turnover');
    this.hooks.sound('crowd_big');
  }

  spike(qb: Athlete) {
    const ps = this.play!;
    if (ps.passThrown || this.ball.carrier !== qb.id) return;
    ps.passThrown = true;
    qb.anim = ANIM.throw;
    qb.animUntil = this.time + 0.3;
    this.incomplete(null);
  }

  incomplete(r: Athlete | null, extra?: string) {
    const ps = this.play!;
    if (ps.stKind === 'spike') {
      this.endPlay({ kind: 'incomplete', x: ps.losX, team: ps.offense, text: 'Spiked to stop the clock.' });
      return;
    }
    this.endPlay({ kind: 'incomplete', x: ps.losX, team: ps.offense, text: `Incomplete pass.${extra ? ' ' + extra : ''}` });
    void r;
  }

  makeLoose(x: number, y: number, speed: number) {
    const b = this.ball;
    b.state = 'loose';
    b.carrier = null;
    b.x = x; b.y = y; b.z = 0.5;
    const ang = this.rng() * Math.PI * 2;
    b.vx = Math.cos(ang) * speed;
    b.vy = Math.sin(ang) * speed;
    this.hooks.sound('fumble');
  }

  // ------------------------------------------------------------------
  // Tackling
  // ------------------------------------------------------------------
  dive(d: Athlete, c: Athlete) {
    const t = this.time;
    if (d.tackleReadyAt > t) return;
    const dx = c.x - d.x, dy = c.y - d.y;
    const dist = Math.hypot(dx, dy);
    d.anim = ANIM.dive;
    d.animUntil = t + 0.8;
    d.vx = (dx / (dist || 1)) * 8;
    d.vy = (dy / (dist || 1)) * 8;
    if (dist < 2.7) this.attemptTackle(d, c, 'dive');
    else { d.downUntil = t + 0.9; d.tackleReadyAt = t + 1.2; }
  }

  attemptTackle(d: Athlete, c: Athlete, type: 'normal' | 'dive' | 'hit', bonus = 0) {
    const ps = this.play!;
    const t = this.time;
    if (d.tackleReadyAt > t || ps.ended || this.ball.carrier !== c.id) return;
    d.tackleReadyAt = t + 0.6;
    const D = d.attrs, C = c.attrs;
    let p = 0.8 + (D.tackling - C.breakTackle) / 160 + bonus;
    let fumbleMult = 1;
    const dist = Math.hypot(c.x - d.x, c.y - d.y);
    if (type === 'hit') { p -= 0.1; fumbleMult = 3; }
    if (type === 'dive') p -= 0.06 + 0.05 * dist;
    const active = c.animUntil > t;
    if (active && c.anim === ANIM.juke) p -= 0.15 + (C.juking - D.reaction) / 220;
    if (active && c.anim === ANIM.spin) p -= 0.12 + ((C.agility + C.breakTackle) / 2 - D.tackling) / 250;
    if (active && c.anim === ANIM.block) p -= 0.1 + ((C.trucking + C.strength) / 2 - (D.hitPower + D.strength) / 2) / 180;
    const sp = Math.hypot(c.vx, c.vy);
    if (sp > 1) {
      const ux = c.vx / sp, uy = c.vy / sp;
      const rx = (d.x - c.x) / (dist || 1), ry = (d.y - c.y) / (dist || 1);
      if (ux * rx + uy * ry < -0.5) p -= 0.08; // chasing from behind
    }
    const gang = this.athletes.filter((o) => o.team === d.team && o.id !== d.id && t >= o.downUntil && Math.hypot(o.x - c.x, o.y - c.y) < 1.6).length;
    p += gang * 0.08;
    if (d.blockers.length) p -= 0.3;
    p += (d.stamina - c.stamina) / 500;
    p = clamp(p, 0.08, 0.95);
    if (this.rng() < p) {
      // tackle made
      let fum = (0.012 + Math.max(0, D.hitPower - C.ballSecurity) / 1500) * fumbleMult;
      if (c.human && c.input.hold) fum *= 0.35;
      if (c.stamina < 30) fum *= 1.5;
      if (c.slot === 'QB' && !ps.passThrown && ps.offPlay && ps.offPlay.type !== 'run' && ps.offPlay.type !== 'qbrun' && !ps.qbScrambling) fum *= 1.6;
      d.anim = type === 'dive' ? ANIM.dive : ANIM.block;
      d.animUntil = t + 0.5;
      this.hooks.sound(type === 'hit' ? 'bighit' : 'tackle');
      const assisters = this.athletes.filter((o) => o.team === d.team && o.id !== d.id && t >= o.downUntil && Math.hypot(o.x - c.x, o.y - c.y) < 2.0);
      if (this.rng() < fum && ps.stKind !== 'kneel') {
        this.stats.add(this.owner(c), 'fumbles');
        this.stats.add(this.owner(d), 'ff');
        this.creditTackle(d, assisters, c);
        c.downUntil = t + 0.8;
        this.emitEvent(`FUMBLE! #${c.number} loses the ball, forced by #${d.number}.`, 'turnover');
        (ps as PlayState & { fumbledBy?: number }).fumbledBy = c.id;
        this.makeLoose(c.x, c.y, 3 + this.rng() * 2);
        return;
      }
      c.downUntil = t + 2;
      c.anim = ANIM.down;
      this.creditTackle(d, assisters, c);
      // falling forward after contact
      const dirC = this.dirs[c.team];
      const fwdV = Math.max(0, c.vx * dirC);
      const fall = clamp(fwdV * 0.18 + ((C.strength + C.trucking) / 2 - (D.hitPower + D.strength) / 2) / 40 + 0.4 - assisters.length * 0.3, 0, 2.5);
      const spotX = c.x + dirC * fall;
      if (this.toYardLine(c.team, spotX) >= 100 && this.toYardLine(c.team, c.x) > 97) { this.touchdown(c); return; }
      this.endWithSpot(this.toYardLine(c.team, spotX) >= 100 ? c.x : spotX, c.team, 'down');
    } else {
      d.stunUntil = t + (type === 'dive' ? 1.0 : type === 'hit' ? 1.0 : 0.55);
      if (type === 'dive') d.downUntil = t + 0.9;
      c.vx *= 0.75; c.vy *= 0.75;
      if (active) c.animUntil = t; // move consumed
      this.hooks.sound('miss');
    }
  }

  private creditTackle(d: Athlete, assisters: Athlete[], c: Athlete) {
    const ps = this.play!;
    const behindLos = (c.x - ps.losX) * this.dirs[c.team] < -0.3 && c.team === ps.offense && !ps.stKind;
    const isSack = behindLos && c.slot === 'QB' && !ps.passThrown && !!ps.offPlay && (ps.offPlay.type === 'pass' || ps.offPlay.type === 'pa' || ps.offPlay.type === 'screen') && !ps.handoffDone;
    const list = [d, ...assisters.slice(0, 2)];
    for (const x of list) {
      this.stats.add(this.owner(x), 'tackles');
      if (list.length === 1) this.stats.add(this.owner(x), 'soloTackles');
      else this.stats.add(this.owner(x), 'assistTackles');
      if (behindLos) this.stats.add(this.owner(x), 'tfl', 1 / list.length);
    }
    if (isSack) {
      for (const x of list) this.stats.add(this.owner(x), 'sacks', 1 / list.length);
      this.stats.add(this.owner(c), 'sacked');
      (ps as PlayState & { sack?: boolean }).sack = true;
      const lb = ps.lastBlocker.get(d.id);
      const shedAt = ps.shedAt.get(d.id);
      if (lb !== undefined && shedAt !== undefined && this.time - shedAt < 2) this.stats.add(this.owner(this.athlete(lb)!), 'sacksAllowed');
    }
  }

  private humanContactTackles() {
    const c = this.carrier();
    if (!c) return;
    const t = this.time;
    for (const d of this.athletes) {
      if (!d.human || d.team === c.team || t < d.downUntil || t < d.stunUntil || d.blockers.length) continue;
      const dist = Math.hypot(d.x - c.x, d.y - c.y);
      const key = `contact${c.id}`;
      if (dist < 0.95) {
        d.cooldowns[key] = d.cooldowns[key] ?? t;
        if (t - d.cooldowns[key] > 0.35) { delete d.cooldowns[key]; this.attemptTackle(d, c, 'normal', -0.15); }
      } else delete d.cooldowns[key];
    }
    // pressure stats
    const ps = this.play!;
    if (c.slot === 'QB' && !ps.passThrown && c.team === ps.offense) {
      for (const d of this.athletes) {
        if (d.team === c.team || ps.pressured.has(d.id)) continue;
        if (Math.hypot(d.x - c.x, d.y - c.y) < 1.6) {
          ps.pressured.add(d.id);
          this.stats.add(this.owner(d), 'pressures');
          const lb = ps.lastBlocker.get(d.id);
          if (lb !== undefined) this.stats.add(this.owner(this.athlete(lb)!), 'pressuresAllowed');
        }
      }
    }
  }

  // ------------------------------------------------------------------
  // Boundaries, scoring
  // ------------------------------------------------------------------
  private checkBallCarrierBounds() {
    const ps = this.play!;
    const c = this.carrier();
    if (!c) return;
    const yl = this.toYardLine(c.team, c.x);
    if (yl >= 100) {
      this.touchdown(c);
      return;
    }
    // QB scramble detection
    if (c.slot === 'QB' && c.team === ps.offense && !ps.passThrown && !ps.qbScrambling) {
      if (!this.isBehindLos(c) || Math.abs(c.y - this.ballY) > 6) {
        ps.qbScrambling = true;
        this.recognizeRun();
      }
    }
    if (c.y < 0 || c.y > FIELD_WIDTH || c.x < 0 || c.x > FIELD_LENGTH) {
      this.endWithSpot(clamp(c.x, 0, FIELD_LENGTH), c.team, 'oob');
    }
  }

  private touchdown(c: Athlete) {
    const ps = this.play!;
    c.anim = ANIM.celebrate;
    c.animUntil = this.time + 3;
    this.endPlay({ kind: 'td', x: this.yardLineX(c.team, 100), team: c.team, text: '' });
    void ps;
  }

  /** dead ball at a spot (tackle / OOB / kneel) */
  endWithSpot(x: number, team: TeamIndex, how: 'down' | 'oob') {
    const ps = this.play!;
    const yl = this.toYardLine(team, x);
    if (yl <= 0) {
      if (ps.gainedInEndzone) this.endPlay({ kind: 'touchback', x, team, text: '' });
      else this.endPlay({ kind: 'safety', x, team, text: '' });
      return;
    }
    this.endPlay({ kind: how === 'oob' ? 'oob' : 'down', x, team, text: '' });
  }

  // ------------------------------------------------------------------
  // Kicking
  // ------------------------------------------------------------------
  /** meter value helpers (deterministic from server time, mirrored by the client) */
  meterPower(elapsed: number) {
    const p = (elapsed % 1.6) / 1.6;
    return p < 0.5 ? p * 2 : 2 - p * 2;
  }
  meterAcc(elapsed: number) {
    const p = (elapsed % 1.1) / 1.1;
    return p < 0.5 ? -1 + p * 4 : 3 - p * 4;
  }

  private updateMeter() {
    const ps = this.play!;
    const m = ps.meter!;
    const k = this.athlete(m.kickerId)!;
    const el = this.time - m.start;
    if (!k.human) {
      // CPU kicker
      if (m.phase === 1 && el > 0.7) {
        m.power = this.cpuKickPower(ps);
        m.phase = 2;
        m.start = this.time;
      } else if (m.phase === 2 && el > 0.3) {
        m.acc = clamp(this.gauss() * (0.16 + (99 - (ps.stKind === 'punt' ? k.attrs.puntAccuracy : k.attrs.kickAccuracy)) / 160), -1, 1);
        m.phase = 3;
        this.executeKick();
      }
      return;
    }
    if (el > 4) {
      // auto-kick if the human never pressed
      if (m.phase === 1) m.power = 0.5;
      m.acc = this.rnd(-0.8, 0.8);
      m.phase = 3;
      this.executeKick();
    }
    // block rush during FG/punt
    const blocker = this.athletes.find((d) => d.team !== k.team && Math.hypot(d.x - k.x, d.y - k.y) < 1.2 && this.time >= d.downUntil);
    if (blocker && (ps.stKind === 'punt' || ps.stKind === 'fg' || ps.stKind === 'xp') && el > 0.3) {
      // being swarmed: kicker gets it off immediately with a weak value
      if (m.phase === 1) m.power = this.meterPower(el);
      m.acc = this.rnd(-1, 1);
      m.phase = 3;
      this.executeKick();
    }
  }

  private cpuKickPower(ps: PlayState) {
    if (ps.stKind === 'onside') return 0.15;
    if (ps.stKind === 'fg' || ps.stKind === 'xp') return clamp(0.88 + this.rnd(0, 0.12), 0, 1);
    if (ps.stKind === 'punt') {
      const toGoal = 100 - this.toYardLine(ps.offense, ps.losX);
      return toGoal < 45 ? 0.65 : 0.92 + this.rnd(0, 0.08);
    }
    return 0.85 + this.rnd(0, 0.15);
  }

  private meterPress() {
    const ps = this.play!;
    const m = ps.meter!;
    const el = this.time - m.start;
    if (m.phase === 1) {
      m.power = this.meterPower(el);
      m.phase = 2;
      m.start = this.time;
    } else if (m.phase === 2) {
      m.acc = this.meterAcc(el);
      m.phase = 3;
      this.executeKick();
    }
  }

  private executeKick() {
    const ps = this.play!;
    const m = ps.meter!;
    const k = this.athlete(m.kickerId)!;
    const d = this.dirs[ps.offense];
    const b = this.ball;
    k.anim = ANIM.kick;
    k.animUntil = this.time + 0.4;
    ps.kicked = true;
    this.hooks.sound('kick');
    const pressureBlock = this.athletes.filter((x) => x.team !== k.team && Math.hypot(x.x - k.x, x.y - k.y) < 1.3 && this.time >= x.downUntil);
    if ((ps.stKind === 'punt' || ps.stKind === 'fg' || ps.stKind === 'xp') && pressureBlock.length && this.rng() < 0.3 * pressureBlock.length) {
      this.emitEvent(`BLOCKED by #${pressureBlock[0].number}!`, 'turnover');
      this.hooks.sound('crowd_big');
      if (ps.stKind === 'xp') { this.endPlay({ kind: 'xp_miss', x: ps.losX, team: ps.offense, text: 'Extra point BLOCKED.' }); return; }
      ps.turnover = ps.stKind === 'fg';
      this.makeLoose(k.x + d * 1.5, k.y, 3);
      ps.kicked = true;
      (ps as PlayState & { blockedKick?: boolean }).blockedKick = true;
      return;
    }
    if (ps.stKind === 'fg' || ps.stKind === 'xp') {
      const goalX = this.dirs[ps.offense] > 0 ? 120 : 0;
      const dist = Math.abs(goalX - k.x);
      const maxDist = 40 + k.attrs.kickPower * 0.2;
      const reach = maxDist * (0.55 + 0.45 * m.power);
      const angErr = m.acc * 0.12 + this.gauss() * (0.01 + (99 - k.attrs.kickAccuracy) / 4000) * (dist / 30);
      const lat = k.y + Math.tan(angErr) * dist + (FIELD_WIDTH / 2 - k.y) * 1;
      const good = reach >= dist && Math.abs(lat - FIELD_WIDTH / 2) <= GOALPOST_HALF_WIDTH;
      b.state = 'kick';
      b.kickKind = ps.stKind;
      b.carrier = null;
      b.fromX = k.x; b.fromY = k.y; b.fromZ = 0.3;
      const flyDist = Math.min(dist + 3, reach);
      b.toX = k.x + d * flyDist;
      b.toY = k.y + ((lat - k.y) * flyDist) / dist;
      b.t = 0; b.dur = 0.9 + flyDist / 30; b.arc = 4 + flyDist * 0.12;
      b.fgGood = good;
      this.stats.add(this.owner(k), ps.stKind === 'xp' ? 'xpa' : 'fga');
      return;
    }
    // kickoff / onside / punt
    let dist: number;
    if (ps.stKind === 'onside') dist = 11 + this.rnd(0, 4);
    else if (ps.stKind === 'punt') dist = (38 + k.attrs.puntPower * 0.22) * (0.6 + 0.4 * m.power) + this.gauss() * 3;
    else dist = (44 + k.attrs.kickPower * 0.22) * (0.6 + 0.4 * m.power) + this.gauss() * 3;
    const angErr = m.acc * 0.22 + this.gauss() * 0.04;
    const fromX = ps.stKind === 'punt' ? k.x : this.losX;
    const fromY = ps.stKind === 'punt' ? k.y : this.ballY;
    b.state = 'kick';
    b.kickKind = ps.stKind === 'punt' ? 'punt' : ps.stKind === 'onside' ? 'onside' : 'kickoff';
    b.carrier = null;
    b.fromX = fromX; b.fromY = fromY; b.fromZ = 0.4;
    b.toX = fromX + d * dist * Math.cos(angErr);
    b.toY = clamp(fromY + dist * Math.sin(angErr), -8, FIELD_WIDTH + 8);
    b.t = 0;
    b.dur = ps.stKind === 'onside' ? 0.9 : ps.stKind === 'punt' ? 3.4 + m.power * 0.9 : 3.6 + m.power * 0.6;
    b.arc = ps.stKind === 'onside' ? 0.6 : ps.stKind === 'punt' ? 14 : 16;
    if (ps.stKind === 'punt') { this.stats.add(this.owner(k), 'punts'); (ps as PlayState & { puntFrom?: number }).puntFrom = ps.losX; }
    this.recognizeRun();
  }

  private resolveFieldGoal() {
    const ps = this.play!;
    const b = this.ball;
    const k = this.athletes.find((a) => a.team === ps.offense && a.role === 'kicker');
    if (b.fgGood) {
      if (k) {
        this.stats.add(this.owner(k), ps.stKind === 'xp' ? 'xpm' : 'fgm');
        if (ps.stKind === 'fg') this.stats.max(this.owner(k), 'fgLong', Math.round(Math.abs((this.dirs[ps.offense] > 0 ? 110 : 10) - ps.losX) + 17));
      }
      this.endPlay({ kind: ps.stKind === 'xp' ? 'xp_good' : 'fg_good', x: ps.losX, team: ps.offense, text: '' });
    } else {
      this.endPlay({ kind: ps.stKind === 'xp' ? 'xp_miss' : 'fg_miss', x: ps.losX, team: ps.offense, text: '' });
    }
  }

  private resolveKickLanding() {
    const ps = this.play!;
    const b = this.ball;
    const recvTeam = ps.defense;
    const kind = b.kickKind;
    b.state = 'loose';
    b.vx = 0; b.vy = 0;
    // out of bounds in flight
    if (b.toY < 0 || b.toY > FIELD_WIDTH) {
      if (kind === 'punt') this.endPlay({ kind: 'punt_dead', x: clamp(b.toX, 10, 110), team: recvTeam, text: 'Punt goes out of bounds.' });
      else this.endPlay({ kind: 'kick_oob', x: this.yardLineX(recvTeam, 35), team: recvTeam, text: 'Kickoff out of bounds — ball at the 35.' });
      return;
    }
    const yl = this.toYardLine(recvTeam, b.x);
    if (kind !== 'onside' && yl <= 0 && !this.athletes.some((a) => a.team === recvTeam && a.role === 'returner' && Math.hypot(a.x - b.x, a.y - b.y) < 1.4)) {
      this.endPlay({ kind: 'touchback', x: b.x, team: recvTeam, text: '' });
      return;
    }
    const ret = this.athletes.filter((a) => a.team === recvTeam && this.time >= a.downUntil && Math.hypot(a.x - b.x, a.y - b.y) < 1.5)
      .sort((p, q) => Math.hypot(p.x - b.x, p.y - b.y) - Math.hypot(q.x - b.x, q.y - b.y))[0];
    if (ret && kind !== 'onside') {
      const muff = 0.02 + (99 - ret.attrs.catching) / 1200;
      if (this.rng() < muff) {
        this.emitEvent(`MUFFED by #${ret.number}!`, 'turnover');
        this.makeLoose(b.x, b.y, 2);
        return;
      }
      if (ps.fairCatchSignal === ret.id && kind === 'punt') {
        this.endPlay({ kind: 'fair_catch', x: ret.x, team: recvTeam, text: `Fair catch by #${ret.number}.` });
        return;
      }
      // CPU: kneel for a touchback when caught deep in the end zone
      if (!ret.human && yl < -2 && kind === 'kickoff') {
        this.endPlay({ kind: 'touchback', x: b.x, team: recvTeam, text: '' });
        return;
      }
      if (!ret.human && kind === 'punt') {
        const cov = this.athletes.filter((a) => a.team !== recvTeam && Math.hypot(a.x - ret.x, a.y - ret.y) < 4).length;
        if (cov > 0) {
          this.endPlay({ kind: 'fair_catch', x: ret.x, team: recvTeam, text: `Fair catch by #${ret.number}.` });
          return;
        }
      }
      ret.anim = ANIM.catch;
      ret.animUntil = this.time + 0.3;
      this.giveBall(ret, kind === 'punt' ? 'return_punt' : 'return_kick');
      ps.kickReceivedBy = recvTeam;
      this.hooks.sound('catch');
      return;
    }
    if (kind === 'punt') {
      // nobody fields it: it bounces and is downed
      const roll = this.rnd(2, 7);
      const x = b.x + this.dirs[ps.offense] * roll;
      if (this.toYardLine(recvTeam, x) <= 0) this.endPlay({ kind: 'touchback', x, team: recvTeam, text: '' });
      else this.endPlay({ kind: 'punt_dead', x, team: recvTeam, text: 'Punt downed.' });
      return;
    }
    // kickoff/onside on the ground: live ball
    this.makeLoose(b.x, b.y, kind === 'onside' ? 2.5 : 1.5);
  }

  // ====================================================================
  // End of play resolution
  // ====================================================================
  endPlay(res: { kind: string; x: number; team: TeamIndex; text: string }) {
    const ps = this.play!;
    if (ps.ended) return;
    ps.ended = true;
    this.hooks.sound('whistle');
    const off = ps.offense;
    const def = ps.defense;
    const d = this.dirs[off];
    const isScrimmage = !ps.stKind || ps.stKind === 'kneel' || ps.stKind === 'spike';
    if (this.situation === 'kickoff' || this.situation === 'free_kick') this.situation = 'normal';
    let stop = false; // clock stops
    let text = res.text;
    const yardText = (y: number) => (y === 0 ? 'no gain' : y > 0 ? `${y} yard${y === 1 ? '' : 's'}` : `a loss of ${-y}`);
    // ---------- yardage stats for carries ----------
    const endX = res.kind === 'td' ? this.yardLineX(res.team, 100) : res.kind === 'incomplete' ? ps.losX : res.x;
    this.creditSegments(endX, res.kind);
    // ---------- team play stats ----------
    const offGain = res.team === off && !ps.turnover ? Math.round((clamp(endX, 10, 110) - ps.losX) * d) : 0;
    if (isScrimmage && ps.stKind !== 'kneel') {
      this.stats.team[off].plays++;
      const passPlay = ps.passThrown || (ps as PlayState & { sack?: boolean }).sack;
      if (res.kind !== 'incomplete' && !ps.turnover) {
        const g = Math.round((clamp(endX, 10, 110) - ps.losX) * d);
        if (passPlay && !(ps as PlayState & { sack?: boolean }).sack) this.stats.team[off].passYds += g;
        else this.stats.team[off].rushYds += g;
        this.stats.team[off].totalYds += g;
      } else if (ps.turnover && ps.segments.length) {
        // yards gained before the turnover by the offense
        const pre = ps.segments.filter((s) => s.team === off);
        void pre;
      }
    }
    const wasThird = isScrimmage && ps.startDown === 3 && this.situation === 'normal';
    const wasFourth = isScrimmage && ps.startDown === 4 && this.situation === 'normal';
    if (wasThird) this.stats.team[off].thirdAtt++;
    if (wasFourth) this.stats.team[off].fourthAtt++;
    const nextKickoff = (kicker: TeamIndex) => {
      if (this.ot) { this.nextDeadAction = () => this.otPossessionEnded(); return; }
      this.situation = 'kickoff';
      this.kickingTeam = kicker;
    };
    const carrierAth = this.athlete(ps.segments[ps.segments.length - 1]?.athleteId);
    const who = carrierAth ? `${this.teams[carrierAth.team].abbr} #${carrierAth.number} ${carrierAth.name}` : '';
    switch (res.kind) {
      case 'td': {
        stop = true;
        const scorer = res.team;
        if (this.situation === 'pat') {
          // two-point conversion good
          this.addScore(scorer, 2, `${who} two-point conversion good.`);
          text = `Two-point conversion is GOOD!`;
          if (scorer !== off) text = 'Defensive two-point return!';
          nextKickoff(off);
          break;
        }
        this.addScore(scorer, 6, `${who} touchdown${ps.passThrown && scorer === off && ps.segments.some((s) => s.kind === 'rec') ? ` (pass from ${this.athlete(ps.passerId)?.name ?? 'QB'})` : ''}.`);
        if (scorer !== off) {
          const a = carrierAth;
          if (a) this.stats.add(this.owner(a), ps.stKind ? 'retTD' : 'defTD');
        }
        if (isScrimmage && scorer === off) { if (wasThird) this.stats.team[off].thirdConv++; if (wasFourth) this.stats.team[off].fourthConv++; }
        if (this.driveInRedZone && scorer === off) this.stats.team[off].rzScores++;
        text = `TOUCHDOWN ${this.teams[scorer].name}! ${who}`;
        this.hooks.sound('crowd_big');
        // PAT
        this.possession = scorer;
        this.situation = 'pat';
        this.losX = this.yardLineX(scorer, 97);
        this.ballY = FIELD_WIDTH / 2;
        this.down = 1;
        this.firstDownX = this.yardLineX(scorer, 100);
        break;
      }
      case 'safety': {
        stop = true;
        const other = (1 - res.team) as TeamIndex;
        if (this.situation === 'pat') { nextKickoff(off); text = 'Conversion failed.'; break; }
        this.addScore(other, 2, `Safety — ${this.teams[res.team].abbr} downed in its own end zone.`);
        text = `SAFETY! ${this.teams[other].name} scores 2.`;
        if (this.ot) { this.nextDeadAction = () => this.otPossessionEnded(); break; }
        this.situation = 'free_kick';
        this.kickingTeam = res.team;
        break;
      }
      case 'touchback': {
        stop = true;
        const t = res.team;
        if (this.situation === 'pat') { nextKickoff(off); text = 'Conversion failed.'; break; }
        this.possession = t;
        this.losX = this.yardLineX(t, ps.stKind === 'kickoff' ? 25 : ps.stKind === 'punt' ? 20 : 25);
        this.ballY = FIELD_WIDTH / 2;
        this.down = 1;
        this.setFirstDown();
        text = 'Touchback.';
        if (ps.turnover) this.stats.team[off].turnovers++;
        this.newDrive();
        if (this.ot && t !== off) { this.nextDeadAction = () => this.otPossessionEnded(); }
        break;
      }
      case 'fg_good':
        stop = true;
        this.addScore(off, 3, `${this.athletes.find((a) => a.team === off && a.role === 'kicker')?.name ?? 'Kicker'} ${Math.round(Math.abs((d > 0 ? 110 : 10) - ps.losX) + 17)}-yard field goal.`);
        if (this.driveInRedZone) this.stats.team[off].rzScores++;
        text = `Field goal is GOOD! (${Math.round(Math.abs((d > 0 ? 110 : 10) - ps.losX) + 17)} yds)`;
        this.hooks.sound('crowd_big');
        nextKickoff(off);
        break;
      case 'fg_miss': {
        stop = true;
        text = 'Field goal is NO GOOD.';
        const kickSpot = ps.losX - d * 7;
        this.possession = def;
        this.losX = this.toYardLine(def, kickSpot) < 20 ? this.yardLineX(def, 20) : kickSpot;
        this.ballY = FIELD_WIDTH / 2;
        this.down = 1;
        this.setFirstDown();
        this.newDrive();
        if (this.ot) this.nextDeadAction = () => this.otPossessionEnded();
        break;
      }
      case 'xp_good':
        stop = true;
        this.addScore(off, 1, 'Extra point good.');
        text = 'Extra point is GOOD.';
        nextKickoff(off);
        break;
      case 'xp_miss':
        stop = true;
        text = res.text || 'Extra point is NO GOOD.';
        nextKickoff(off);
        break;
      case 'fair_catch':
      case 'punt_dead':
      case 'kick_oob': {
        stop = true;
        const t = res.team;
        const puntFrom = (ps as PlayState & { puntFrom?: number }).puntFrom;
        if (puntFrom !== undefined) {
          const k = this.athletes.find((a) => a.team === off && a.role === 'kicker');
          if (k) this.stats.add(this.owner(k), 'puntYds', Math.round(Math.abs(res.x - puntFrom)));
        }
        this.possession = t;
        this.losX = clamp(res.x, this.yardLineX(t, 1) * (this.dirs[t] > 0 ? 1 : 1), 200);
        this.losX = this.clampLos(t, res.x);
        this.ballY = clamp(this.ball.y, HASH_LOW, HASH_HIGH);
        this.down = 1;
        this.setFirstDown();
        text = res.text;
        this.newDrive();
        break;
      }
      case 'incomplete':
        stop = true;
        text = res.text;
        if (this.situation === 'pat') { text = 'Two-point attempt fails.'; nextKickoff(off); break; }
        this.advanceDown(ps.losX, off, () => {});
        break;
      case 'down':
      case 'oob': {
        if (res.kind === 'oob') stop = true;
        const t = res.team;
        const spot = this.clampLos(t, res.x);
        if (this.situation === 'pat') { stop = true; text = 'Two-point attempt fails.'; nextKickoff(off); break; }
        if ((ps.stKind === 'kickoff' || ps.stKind === 'onside' || ps.stKind === 'punt') && ps.kicked) {
          stop = true;
          const puntFrom = (ps as PlayState & { puntFrom?: number }).puntFrom;
          if (puntFrom !== undefined) {
            const k = this.athletes.find((a) => a.team === off && a.role === 'kicker');
            const landX = this.ball.toX;
            if (k) this.stats.add(this.owner(k), 'puntYds', Math.round(Math.abs(landX - puntFrom)));
          }
          this.possession = t;
          this.losX = spot;
          this.ballY = clamp(this.ball.y, HASH_LOW, HASH_HIGH);
          this.down = 1;
          this.setFirstDown();
          text = `${who ? who + ' — ' : ''}${t === off ? 'Kicking team recovers!' : 'Return to the ' + this.ballOnLabel(t, spot)}.`;
          this.newDrive();
          break;
        }
        if (t !== off) {
          // turnover
          stop = true;
          this.stats.team[off].turnovers++;
          this.possession = t;
          this.losX = spot;
          this.ballY = clamp(this.ball.y, HASH_LOW, HASH_HIGH);
          this.down = 1;
          this.setFirstDown();
          text = `Turnover! ${this.teams[t].name} ball at the ${this.ballOnLabel(t, spot)}.`;
          this.newDrive();
          if (this.ot) this.nextDeadAction = () => this.otPossessionEnded();
          break;
        }
        const gain = Math.round((spot - ps.losX) * d);
        this.ballY = clamp(this.ball.y, HASH_LOW, HASH_HIGH);
        const sack = (ps as PlayState & { sack?: boolean }).sack;
        const ptxt = ps.stKind === 'kneel' ? 'QB kneels.' : sack ? `SACKED for ${yardText(gain)}.` : `${who} for ${yardText(gain)}${res.kind === 'oob' ? ', out of bounds' : ''}.`;
        const first = this.advanceDown(spot, off, () => {
          if (wasThird) this.stats.team[off].thirdConv++;
          if (wasFourth) this.stats.team[off].fourthConv++;
        });
        text = ptxt + (first ? ' FIRST DOWN!' : '');
        if (Math.abs(gain) >= 20) this.bigPlays.push(`Q${Math.min(this.quarter, 4)} ${this.fmtClock()} — ${ptxt}`);
        break;
      }
      default:
        text = res.text;
    }
    if (ps.turnover && res.kind !== 'down' && res.kind !== 'oob' && res.kind !== 'touchback' && res.team !== off && isScrimmage) this.stats.team[off].turnovers++;
    if (ps.turnover && res.kind !== 'td') this.bigPlays.push(`Q${Math.min(this.quarter, 4)} ${this.fmtClock()} — Turnover: ${text}`);
    if (res.kind === 'td') this.bigPlays.push(`Q${Math.min(this.quarter, 4)} ${this.fmtClock()} — ${text}`);
    if (stop) this.clockRunning = false;
    void offGain;
    // red zone tracking
    if (this.situation === 'normal' && this.toYardLine(this.possession, this.losX) >= 80 && !this.driveInRedZone) {
      this.driveInRedZone = true;
      this.stats.team[this.possession].rzTrips++;
    }
    this.lastResult = text;
    this.emitEvent(text, res.kind === 'td' || res.kind.includes('good') || res.kind === 'safety' ? 'score' : 'play');
    // stamina carry-over
    for (const a of this.athletes) {
      const key = `${a.team}:${a.dbAthleteId || a.userKey ? 'h' + a.id : 'c' + a.slot}`;
      this.staminaPool.set(key, Math.min(100, a.stamina + 12 + a.attrs.stamina / 10));
    }
    if (ps.stKind === null && this.settings.drill !== 'none') {
      this.nextDeadAction = () => { this.setupDrill(); this.enterPlaySelect(); };
    }
    this.setPhase('dead', BETWEEN_PLAYS_DEAD);
    if (this.pendingQuarterEnd && this.situation !== 'pat') {
      this.pendingQuarterEnd = false;
      const prev = this.nextDeadAction;
      this.nextDeadAction = () => { void prev; this.endOfQuarter(); };
    } else if (this.pendingQuarterEnd && this.situation === 'pat') {
      // the conversion is still played after time expires
    }
    this.broadcastState();
  }

  private clampLos(t: TeamIndex, x: number) {
    const yl = clamp(this.toYardLine(t, x), 1, 99);
    return this.yardLineX(t, yl);
  }

  private advanceDown(spot: number, off: TeamIndex, onFirst: () => void): boolean {
    const d = this.dirs[off];
    this.losX = this.clampLos(off, spot);
    if ((this.losX - this.firstDownX) * d >= -0.001) {
      this.down = 1;
      this.setFirstDown();
      this.stats.team[off].firstDowns++;
      onFirst();
      return true;
    }
    this.down++;
    if (this.down > 4) {
      this.stats.team[off].turnovers += 0; // downs are not counted as turnovers
      const def = (1 - off) as TeamIndex;
      this.possession = def;
      this.down = 1;
      this.setFirstDown();
      this.lastResult = 'Turnover on downs.';
      this.emitEvent(`Turnover on downs. ${this.teams[def].name} takes over.`, 'turnover');
      this.clockRunning = false;
      this.newDrive();
      if (this.ot) this.nextDeadAction = () => this.otPossessionEnded();
    }
    return false;
  }

  setFirstDown() {
    const t = this.possession;
    const goalX = this.yardLineX(t, 100);
    const fd = this.losX + this.dirs[t] * 10;
    this.firstDownX = (fd - goalX) * this.dirs[t] >= 0 ? goalX : fd;
  }

  distance() {
    return Math.max(0, Math.round((this.firstDownX - this.losX) * this.dirs[this.possession]));
  }

  downLabel() {
    const goal = Math.abs(this.firstDownX - this.yardLineX(this.possession, 100)) < 0.01;
    const n = ['1st', '2nd', '3rd', '4th'][this.down - 1] ?? `${this.down}th`;
    const dist = this.distance();
    return `${n} & ${goal ? 'Goal' : dist < 1 ? 'inches' : dist}`;
  }

  private newDrive() {
    this.driveId++;
    this.driveInRedZone = false;
  }

  private addScore(team: TeamIndex, pts: number, desc: string) {
    this.score[team] += pts;
    const qi = Math.min(this.quarter, 5) - 1;
    while (this.qScores[team].length <= qi) { this.qScores[0].push(0); this.qScores[1].push(0); }
    this.qScores[team][qi] += pts;
    this.scoring.push({ q: this.quarter, clock: this.clock, team, text: desc, score: [this.score[0], this.score[1]] });
  }

  private creditSegments(endX: number, kind: string) {
    const ps = this.play!;
    const segs = ps.segments;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      const a = this.athlete(s.athleteId);
      if (!a) continue;
      const stop = i + 1 < segs.length ? segs[i + 1].startX : endX;
      const yds = Math.round((stop - s.startX) * this.dirs[s.team]);
      const o = this.owner(a);
      const scoredHere = kind === 'td' && i === segs.length - 1;
      switch (s.kind) {
        case 'qb': {
          // QB yards only count if he ran it (scramble / designed run / sack is not rushing for the individual)
          const sacked = (ps as PlayState & { sack?: boolean }).sack;
          if (!ps.passThrown && !ps.handoffDone && i === segs.length - 1 && !sacked && ps.stKind !== 'kneel' && !ps.stKind) {
            const fromLos = Math.round((stop - ps.losX) * this.dirs[s.team]);
            this.stats.add(o, 'rushAtt');
            this.stats.add(o, 'rushYds', fromLos);
            this.stats.max(o, 'rushLong', fromLos);
            if (scoredHere) this.stats.add(o, 'rushTD');
          }
          break;
        }
        case 'rush': {
          const fromLos = i === 0 || segs[i - 1].kind === 'qb' ? Math.round((stop - ps.losX) * this.dirs[s.team]) : yds;
          if (ps.stKind) break;
          this.stats.add(o, 'rushAtt');
          this.stats.add(o, 'rushYds', fromLos);
          this.stats.max(o, 'rushLong', fromLos);
          if (scoredHere) this.stats.add(o, 'rushTD');
          break;
        }
        case 'rec': {
          const total = Math.round((stop - ps.losX) * this.dirs[s.team]);
          const catchX = (ps as PlayState & { catchX?: number }).catchX ?? s.startX;
          this.stats.add(o, 'recYds', total);
          this.stats.max(o, 'recLong', total);
          this.stats.add(o, 'yac', Math.round((stop - catchX) * this.dirs[s.team]));
          const passer = this.athlete(ps.passerId);
          if (passer) {
            this.stats.add(this.owner(passer), 'passYds', total);
            this.stats.max(this.owner(passer), 'passLong', total);
            if (scoredHere) this.stats.add(this.owner(passer), 'passTD');
          }
          if (scoredHere) this.stats.add(o, 'recTD');
          break;
        }
        case 'return_kick':
          this.stats.add(o, 'kr');
          this.stats.add(o, 'krYds', yds);
          break;
        case 'return_punt':
          this.stats.add(o, 'pr');
          this.stats.add(o, 'prYds', yds);
          break;
        case 'int_return':
        case 'fumble_return':
          break;
      }
      if (s.kind === 'rush' && i > 0 && segs[i - 1].team !== s.team) {
        // recovered fumble advanced: no rushing credit
      }
    }
    // fumbles lost
    for (let i = 1; i < segs.length; i++) {
      if (segs[i].team !== segs[i - 1].team && (segs[i].kind === 'fumble_return')) {
        const a = this.athlete(segs[i - 1].athleteId);
        if (a) this.stats.add(this.owner(a), 'fumblesLost');
      }
    }
  }

  owner(a: Athlete): StatOwner {
    if (a.human && a.dbAthleteId) return { key: `a${a.dbAthleteId}`, name: a.name, team: a.team, registered: true, dbAthleteId: a.dbAthleteId, cpu: false, pos: a.pos };
    if (a.human) return { key: `g${a.userKey}`, name: a.name, team: a.team, registered: false, dbAthleteId: null, cpu: false, pos: a.pos };
    return { key: `cpu${a.team}`, name: `${this.teams[a.team].abbr} CPU players`, team: a.team, registered: false, dbAthleteId: null, cpu: true, pos: 'CPU' };
  }

  // ====================================================================
  // Quarters, overtime, drills
  // ====================================================================
  private mirrorField() {
    this.dirs = [-this.dirs[0], -this.dirs[1]];
    this.losX = FIELD_LENGTH - this.losX;
    this.firstDownX = FIELD_LENGTH - this.firstDownX;
    this.ballY = FIELD_WIDTH - this.ballY;
  }

  endOfQuarter() {
    this.clockRunning = false;
    if (this.ot) return;
    const q = this.quarter;
    if (q === 1 || q === 3) {
      this.quarter++;
      this.clock = this.settings.quarterLengthSec;
      this.mirrorField();
      this.lastResult = `End of ${q === 1 ? '1st' : '3rd'} quarter.`;
      this.emitEvent(this.lastResult, 'info');
      this.setPhase('dead', 3);
      this.nextDeadAction = null;
    } else if (q === 2) {
      this.quarter = 3;
      this.clock = this.settings.quarterLengthSec;
      this.timeouts = [this.settings.timeoutsPerHalf, this.settings.timeoutsPerHalf];
      this.staminaPool.clear();
      this.dirs = [-this.dirs[0], -this.dirs[1]];
      this.lastResult = `Halftime: ${this.teams[0].abbr} ${this.score[0]} — ${this.teams[1].abbr} ${this.score[1]}`;
      this.emitEvent(this.lastResult, 'info');
      this.setPhase('halftime', 12);
      this.hooks.sound('horn');
    } else if (q === 4) {
      if (this.score[0] === this.score[1] && this.settings.overtime) this.startOvertime();
      else this.finish();
    }
    this.broadcastState();
  }

  private startOvertime() {
    this.quarter = 5;
    this.clock = 0;
    this.staminaPool.clear();
    const first: TeamIndex = this.rng() < 0.5 ? 0 : 1;
    this.ot = { first, poss: 0, period: 1 };
    this.emitEvent('OVERTIME!', 'info');
    this.hooks.sound('horn');
    this.otSetPossession(first);
    this.setPhase('dead', 3);
    this.nextDeadAction = null;
  }

  private otSetPossession(t: TeamIndex) {
    this.possession = t;
    this.situation = 'normal';
    this.losX = this.yardLineX(t, 75);
    this.ballY = FIELD_WIDTH / 2;
    this.down = 1;
    this.setFirstDown();
    this.newDrive();
    this.lastResult = `OT${this.ot!.period}: ${this.teams[t].name} ball at the 25.`;
  }

  otPossessionEnded() {
    const ot = this.ot!;
    ot.poss++;
    if (ot.poss >= 2) {
      if (this.score[0] !== this.score[1]) { this.finish(); return; }
      ot.period++;
      ot.poss = 0;
      this.quarter = 4 + ot.period;
      ot.first = (1 - ot.first) as TeamIndex;
      if (ot.period > 6) { this.finish(); return; }
      this.otSetPossession(ot.first);
    } else {
      this.otSetPossession((1 - ot.first) as TeamIndex);
    }
    this.enterPlaySelect();
  }

  private setupDrill() {
    const human = this.rosters[0].length ? 0 : 1;
    const t: TeamIndex = this.settings.drill === 'offense' ? (human as TeamIndex) : ((1 - human) as TeamIndex);
    this.possession = t;
    this.situation = 'normal';
    this.losX = this.yardLineX(t, 35);
    this.ballY = FIELD_WIDTH / 2;
    this.down = 1;
    this.setFirstDown();
    this.clockRunning = false;
  }

  finish() {
    if (this.finished) return;
    this.phase = 'final';
    this.clockRunning = false;
    this.lastResult = `FINAL: ${this.teams[0].name} ${this.score[0]}, ${this.teams[1].name} ${this.score[1]}`;
    this.emitEvent(this.lastResult, 'info');
    this.hooks.sound('horn');
    this.athletes = [];
    this.broadcastState();
    this.finished = true;
    this.summary = buildSummary(this);
    this.hooks.final(this.summary);
  }

  /** Admin/host can end a practice or forfeit. */
  forceEnd() {
    this.finish();
  }

  // ====================================================================
  // Outputs
  // ====================================================================
  fmtClock() {
    const c = Math.max(0, Math.ceil(this.clock));
    return `${Math.floor(c / 60)}:${String(c % 60).padStart(2, '0')}`;
  }

  emitEvent(text: string, kind: 'play' | 'score' | 'info' | 'penalty' | 'turnover') {
    this.events.push({ q: this.quarter, clock: this.clock, text, kind });
    if (this.events.length > 400) this.events.shift();
    this.hooks.event(text, kind);
  }

  stateMsg(): GameStateMsg {
    const phaseLabel = {
      coin_toss: 'Coin toss', play_select: 'Play selection', presnap: 'Pre-snap', live: 'Live', dead: 'Dead ball', halftime: 'Halftime', final: 'Final',
    }[this.phase];
    let playClock = 0;
    if (this.phase === 'play_select' || this.phase === 'presnap') playClock = Math.max(0, Math.ceil(this.phaseDeadline - this.time));
    return {
      phase: this.phase,
      quarter: this.quarter,
      clock: this.clock,
      clockRunning: this.clockRunning,
      playClock,
      phaseLabel,
      score: [this.score[0], this.score[1]],
      quarterScores: [[...this.qScores[0]], [...this.qScores[1]]],
      possession: this.possession,
      down: this.down,
      distance: Math.abs(this.firstDownX - this.yardLineX(this.possession, 100)) < 0.01 ? 0 : this.distance(),
      losX: this.losX,
      firstDownX: this.firstDownX,
      dirs: [this.dirs[0], this.dirs[1]],
      timeouts: [this.timeouts[0], this.timeouts[1]],
      teams: this.teams,
      lastResult: this.lastResult,
      situation: this.ot ? 'ot' : this.situation === 'kickoff' ? 'kickoff' : this.situation === 'free_kick' ? 'free_kick' : this.situation === 'pat' ? 'pat' : 'normal',
      ballOnLabel: this.ballOnLabel(this.possession, this.losX),
      playCallers: [this.callers[0].name, this.callers[1].name],
      drill: this.settings.drill,
    };
  }

  broadcastState() {
    this.hooks.state(this.stateMsg());
  }

  snapshot(): Snapshot & { k?: [number, number, number, number] } {
    const b = this.ball;
    const snap: Snapshot & { k?: [number, number, number, number] } = {
      t: Math.round(this.time * 1000),
      p: this.athletes.map((a) => [a.id, Math.round(a.x * 10), Math.round(a.y * 10), a.anim, a.facing, Math.round(a.stamina)]),
      b: [Math.round(b.x * 10), Math.round(b.y * 10), Math.round(b.z * 10), BALL_STATE[b.state], b.carrier ?? -1],
    };
    const m = this.play?.meter;
    if (m && this.phase === 'live' && m.phase > 0 && m.phase < 3) {
      const el = this.time - m.start;
      snap.k = [m.kickerId, m.phase, m.phase === 1 ? this.meterPower(el) : m.power, m.phase === 2 ? this.meterAcc(el) : 0];
    }
    return snap;
  }
}
