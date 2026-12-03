import type { GameSettings, Gameplan, Phase, PositionGroup, TeamIndex } from './constants';

/** Animation / body state codes sent in snapshots. */
export const ANIM = {
  stand: 0,
  run: 1,
  throw: 2,
  dive: 3,
  down: 4,
  block: 5,
  catch: 6,
  celebrate: 7,
  kick: 8,
  juke: 9,
  spin: 10,
} as const;

export const BALL_STATE = { held: 0, air: 1, loose: 2, dead: 3, kick: 4 } as const;

/** Compact per-tick snapshot. Positions are yards * 10, rounded. */
export interface Snapshot {
  t: number; // server ms
  /** [id, x10, y10, anim, facing(1|-1), staminaPct] */
  p: [number, number, number, number, number, number][];
  /** [x10, y10, z10, state, carrierId] */
  b: [number, number, number, number, number];
}

export interface FieldAthlete {
  id: number;
  name: string;
  number: number;
  team: TeamIndex;
  pos: PositionGroup;
  slot: string;
  human: boolean;
  userId?: number | string;
  captain?: 'C' | 'A';
  skin?: number;
  /** QBs: longest throw in yards (from throw power) */
  range?: number;
}

export interface TeamInfo {
  name: string;
  abbr: string;
  primary: string;
  secondary: string;
  logo?: string;
  stadium?: string;
}

export interface GameStateMsg {
  phase: Phase;
  quarter: number; // 5+ = overtime
  clock: number; // seconds remaining in quarter
  clockRunning: boolean;
  playClock: number;
  phaseLabel: string;
  score: [number, number];
  quarterScores: [number[], number[]];
  possession: TeamIndex;
  down: number;
  distance: number; // yards to go; 0 => goal
  losX: number;
  firstDownX: number;
  dirs: [number, number]; // attack direction of each team (+1 => toward x=120)
  timeouts: [number, number];
  teams: [TeamInfo, TeamInfo];
  lastResult: string;
  situation: 'normal' | 'kickoff' | 'pat' | 'free_kick' | 'ot';
  ballOnLabel: string;
  playCallers: [string, string];
  drill: GameSettings['drill'];
}

export interface Assignment {
  athleteId: number;
  kind: 'route' | 'block' | 'carry' | 'pass' | 'rush' | 'blitz' | 'man' | 'zone' | 'spy' | 'kick' | 'return' | 'cover' | 'hold' | 'none';
  label: string;
  /** absolute field path to draw */
  path?: [number, number][];
  targetId?: number;
  zone?: [number, number];
}

export interface AssignmentMsg {
  team: TeamIndex;
  side: 'offense' | 'defense' | 'special';
  playName: string;
  assignments: Assignment[];
  /** athlete id -> read number for QB target keys */
  reads?: Record<number, number>;
}

export interface PlayOption {
  id: string;
  name: string;
  formation: string;
  desc?: string;
  kind: 'run' | 'pass' | 'special' | 'defense';
  /** formation spots relative to LOS for the diagram: [x,y] */
  diagram?: { spots: [number, number, string][]; paths: [number, number][][] };
}

export interface PlayMenuMsg {
  team: TeamIndex;
  side: 'offense' | 'defense' | 'kickoff' | 'receive';
  options: PlayOption[];
  deadline: number; // server ms
  suggested?: string;
  canTimeout: boolean;
  isPat: boolean;
}

export interface LobbyMemberView {
  userId: number | string;
  name: string;
  role: 'athlete' | 'coach' | 'spectator';
  team: TeamIndex | null;
  athleteId?: number;
  athleteName?: string;
  position?: PositionGroup;
  secondary?: PositionGroup | null;
  ovr?: number;
  ready: boolean;
  connected: boolean;
  guest: boolean;
  isHost: boolean;
  captain?: 'C' | 'A';
}

export interface LobbyView {
  code: string;
  name: string;
  type: 'exhibition' | 'practice' | 'official';
  visibility: 'public' | 'private';
  phase: 'lobby' | 'election' | 'ingame' | 'post';
  teams: [TeamInfo & { id: number | null }, TeamInfo & { id: number | null }];
  members: LobbyMemberView[];
  settings: GameSettings;
  settingsLocked: boolean;
  gameplans: [Gameplan, Gameplan];
  cpuFill: [string[], string[]]; // positions filled by CPU for a base formation (approx)
  electionEndsAt?: number;
  hostId: number | string;
  officialGameId?: number;
}

export interface ChatMsg {
  channel: 'team' | 'coach' | 'lobby' | 'system';
  from: string;
  text: string;
  team?: TeamIndex;
  t: number;
}
