// Field geometry (all units in yards). x runs along the length of the field,
// y across it. x = 0..10 and 110..120 are the end zones.
export const FIELD_LENGTH = 120;
export const FIELD_WIDTH = 53.333;
export const GOAL_LEFT = 10;
export const GOAL_RIGHT = 110;
export const HASH_LOW = 20;
export const HASH_HIGH = 33.333;
export const GOALPOST_HALF_WIDTH = 3.08; // 18.5 ft between uprights

export const TICK_RATE = 20; // server simulation ticks per second
export const DT = 1 / TICK_RATE;

export const PLAYER_RADIUS = 0.45;

export type TeamIndex = 0 | 1;

export type Phase =
  | 'coin_toss'
  | 'play_select'
  | 'presnap'
  | 'live'
  | 'dead'
  | 'halftime'
  | 'final';

export type PositionGroup = 'QB' | 'RB' | 'WR' | 'TE' | 'OL' | 'DL' | 'LB' | 'CB' | 'S' | 'K' | 'P';

export const OFFENSE_POSITIONS: PositionGroup[] = ['QB', 'RB', 'WR', 'TE', 'OL'];
export const DEFENSE_POSITIONS: PositionGroup[] = ['DL', 'LB', 'CB', 'S'];
export const SPECIAL_POSITIONS: PositionGroup[] = ['K', 'P'];
export const ALL_POSITIONS: PositionGroup[] = [...OFFENSE_POSITIONS, ...DEFENSE_POSITIONS, ...SPECIAL_POSITIONS];

export function isOffensivePosition(p: PositionGroup): boolean {
  return OFFENSE_POSITIONS.includes(p);
}
export function isDefensivePosition(p: PositionGroup): boolean {
  return DEFENSE_POSITIONS.includes(p);
}

export interface GameSettings {
  quarterLengthSec: number;
  playSelectSec: number;
  playClockSec: number;
  clockRunsBetweenPlays: boolean;
  overtime: boolean;
  spectatorDelaySec: number;
  /** practice drills: offense/defense repeat the same situation forever */
  drill: 'none' | 'offense' | 'defense';
  timeoutsPerHalf: number;
}

export const DEFAULT_SETTINGS: GameSettings = {
  quarterLengthSec: 300,
  playSelectSec: 15,
  playClockSec: 20,
  clockRunsBetweenPlays: true,
  overtime: true,
  spectatorDelaySec: 0,
  drill: 'none',
  timeoutsPerHalf: 3,
};

export const QUICK_CALLOUTS = [
  "I'm open!",
  'Blitz coming!',
  'Switch coverage!',
  'Watch the run!',
  'Go deep!',
  'Block left!',
  'Block right!',
  'Stay home!',
  'Hurry up!',
];

export const COACH_PRESETS = [
  'Watch the deep ball.',
  'They are blitzing.',
  'Protect the sidelines.',
  'Stay underneath.',
  'Watch the QB scramble.',
  'Keep the clock running.',
  'Look for the crossing route.',
  'Expect an inside run.',
  'Communicate the coverage adjustment.',
];

export const OFFENSE_GAMEPLANS = [
  'Balanced',
  'Run heavy',
  'Pass heavy',
  'Physical spread',
  'Quick passing',
  'Vertical passing',
  'Ball control',
  'Hurry-up offense',
] as const;
export const DEFENSE_GAMEPLANS = [
  'Balanced',
  'Run defense',
  'Pass defense',
  'Aggressive blitzing',
  'Conservative coverage',
  'Man coverage',
  'Zone coverage',
  "Bend but don't break",
] as const;
export type OffenseGameplan = (typeof OFFENSE_GAMEPLANS)[number];
export type DefenseGameplan = (typeof DEFENSE_GAMEPLANS)[number];
export const FOURTH_DOWN_PHILOSOPHIES = ['Conservative', 'Normal', 'Aggressive'] as const;
export type FourthDownPhilosophy = (typeof FOURTH_DOWN_PHILOSOPHIES)[number];

export interface Gameplan {
  offense: OffenseGameplan;
  defense: DefenseGameplan;
  fourthDown: FourthDownPhilosophy;
}
export const DEFAULT_GAMEPLAN: Gameplan = { offense: 'Balanced', defense: 'Balanced', fourthDown: 'Normal' };

export function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}
