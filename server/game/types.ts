import type { Attributes } from '../../shared/attributes';
import type { PositionGroup, TeamIndex } from '../../shared/constants';

export type UserKey = string; // e.g. "u12" for accounts, "g:abc" for guests

/** A human member who may take the field for a team. */
export interface RosterEntry {
  userKey: UserKey;
  userName: string;
  guest: boolean;
  dbAthleteId: number | null;
  athleteName: string;
  number: number;
  pos: PositionGroup;
  secondary: PositionGroup | null;
  attrs: Attributes;
  connected: boolean;
  benched: boolean;
  /** stable per-game athlete id (1..99) */
  gid: number;
  /** appearance: skin tone index 0-4 (undefined = automatic) */
  skin?: number;
}

export interface CoachEntry {
  userKey: UserKey;
  name: string;
  connected: boolean;
}

export type AIRole =
  | 'idle'
  | 'qb_pass'
  | 'qb_hand'
  | 'qb_pitch'
  | 'qb_run'
  | 'qb_kneel'
  | 'qb_spike'
  | 'route'
  | 'carrier_path'
  | 'block_pass'
  | 'block_run'
  | 'pull'
  | 'lead'
  | 'release'
  | 'runblock'
  | 'rush'
  | 'blitz'
  | 'man'
  | 'zone'
  | 'spy'
  | 'kicker'
  | 'holder'
  | 'returner'
  | 'cover'
  | 'st_block'
  | 'snapper';

export interface Athlete {
  id: number;
  team: TeamIndex;
  name: string;
  number: number;
  pos: PositionGroup;
  slot: string;
  attrs: Attributes;
  /** registered db athlete id if this is a human's athlete */
  dbAthleteId: number | null;
  userKey: UserKey | null;
  human: boolean; // currently human controlled
  guest: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: 1 | -1;
  stamina: number; // 0..100
  anim: number;
  animUntil: number;
  // control state
  input: { mx: number; my: number; sprint: boolean; hold: boolean; lastMoveAt: number };
  presses: Record<string, number>; // action -> time pressed
  /** last time this receiver called for the ball */
  calledAt?: number;
  pickupChecked?: boolean;
  /** pocket AI: when the QB last noticed the rush, and where he is sliding to */
  pocketSeenAt?: number;
  cooldowns: Record<string, number>; // action -> ready at time
  stunUntil: number;
  downUntil: number;
  engagedWith: number | null; // for blockers: defender id; for defenders: first blocker id
  blockers: number[]; // for defenders: blockers engaged
  shed: number;
  noEngageUntil: number;
  // AI state
  role: AIRole;
  startX: number;
  startY: number;
  route: [number, number][] | null; // absolute points
  routeIdx: number;
  routeExtend: boolean;
  manTarget: number | null;
  zone: { x: number; y: number; deep: boolean } | null;
  aiNextAt: number;
  aiTarget: { x: number; y: number } | null;
  aiSprint: boolean;
  history: { x: number; y: number }[]; // recent positions for lagged tracking
  tackleReadyAt: number;
  recognizedAt: number; // when the defender recognized run/pass/throw
  jamUntil: number;
  /** label for the assignment shown to the player */
  assignLabel: string;
  skin?: number;
  sacksAllowedCredit?: boolean;
}

export type BallState = 'held' | 'air' | 'loose' | 'dead' | 'kick';

export interface Ball {
  state: BallState;
  carrier: number | null;
  x: number;
  y: number;
  z: number;
  // flight
  fromX: number;
  fromY: number;
  fromZ: number;
  toX: number;
  toY: number;
  t: number;
  dur: number;
  arc: number;
  passer: number | null;
  intended: number | null;
  lob: boolean;
  vx: number;
  vy: number;
  kickKind: 'kickoff' | 'punt' | 'fg' | 'xp' | 'onside' | null;
  /** for FG: decided outcome at the goal line */
  fgGood?: boolean;
  touchedByReceiving?: boolean;
}

export interface CarrySegment {
  athleteId: number;
  team: TeamIndex;
  startX: number;
  kind: 'rush' | 'rec' | 'return_kick' | 'return_punt' | 'int_return' | 'fumble_return' | 'qb';
  at?: number;
}
