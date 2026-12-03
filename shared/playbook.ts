import type { PositionGroup } from './constants';

/**
 * Data-driven playbook.
 *
 * Offensive coordinates: x = yards relative to the line of scrimmage
 * (negative = offensive backfield), y = lateral yards relative to the ball
 * (positive = "strong"/right side of the formation, which maps to +y on the field).
 *
 * Route points: [downfield, outside], where "outside" is away from the ball
 * on the receiver's side of the formation.
 */

export interface OffSlot {
  id: string;
  pos: PositionGroup;
  x: number;
  y: number;
}
export interface OffFormation {
  id: string;
  name: string;
  slots: OffSlot[];
}

export interface RouteDef {
  pts: [number, number][];
  extend: boolean; // keep running in final direction after the last point
}

export const ROUTES: Record<string, RouteDef> = {
  go: { pts: [[30, 0]], extend: true },
  slant: { pts: [[2, 0], [9, -6]], extend: true },
  out: { pts: [[6, 0], [6, 7]], extend: true },
  in: { pts: [[10, 0], [10, -10]], extend: true },
  curl: { pts: [[11, 0], [9.5, -1]], extend: false },
  hitch: { pts: [[6, 0], [5, 0]], extend: false },
  post: { pts: [[12, 0], [28, -9]], extend: true },
  corner: { pts: [[11, 0], [22, 8]], extend: true },
  flat: { pts: [[1.5, 3], [3, 9]], extend: true },
  stick: { pts: [[6, 0], [6, -1]], extend: false },
  drag: { pts: [[2, -1], [4, -28]], extend: true },
  cross: { pts: [[8, -1], [13, -28]], extend: true },
  seam: { pts: [[28, -1]], extend: true },
  wheel: { pts: [[1, 5], [5, 9], [28, 9]], extend: true },
  swing: { pts: [[-1, 4], [1, 10]], extend: true },
  bubble: { pts: [[-1, 3], [-0.5, 6]], extend: false },
  rbscreen: { pts: [[-2, 2], [-1.5, 6]], extend: false },
  comeback: { pts: [[14, 0], [12, 3]], extend: false },
  angle: { pts: [[1, 4], [5, -2]], extend: true },
  sit: { pts: [[4, -1]], extend: false },
  smashCorner: { pts: [[10, 0], [20, 8]], extend: true },
};

export type OffBlock = 'pass' | 'run' | 'pull' | 'lead' | 'release' | 'runblock';

export type OffPlayType = 'run' | 'pass' | 'pa' | 'screen' | 'qbrun';
export type RunScheme = 'zone' | 'outside' | 'power' | 'counter' | 'draw' | 'dive' | 'toss' | 'sneak' | 'qbdraw';

export interface OffPlay {
  id: string;
  name: string;
  formation: string;
  type: OffPlayType;
  scheme?: RunScheme;
  carrier?: string; // slot id of the designed ball carrier for runs
  aim?: number; // lateral hole relative to ball for runs
  drop?: number; // QB dropback depth (yards behind LOS)
  routes: Record<string, string>; // slot -> route name
  blocks: Record<string, OffBlock>; // slot -> block assignment
  reads: string[]; // QB progression
  desc: string;
}

const OL = (dx = 0): OffSlot[] => [
  { id: 'LT', pos: 'OL', x: -1 + dx, y: -3.2 },
  { id: 'LG', pos: 'OL', x: -1 + dx, y: -1.6 },
  { id: 'C', pos: 'OL', x: -0.7, y: 0 },
  { id: 'RG', pos: 'OL', x: -1 + dx, y: 1.6 },
  { id: 'RT', pos: 'OL', x: -1 + dx, y: 3.2 },
];

export const OFF_FORMATIONS: Record<string, OffFormation> = {
  shotgun: {
    id: 'shotgun',
    name: 'Shotgun',
    slots: [
      { id: 'QB', pos: 'QB', x: -5, y: 0 },
      { id: 'RB', pos: 'RB', x: -5, y: 1.6 },
      { id: 'WR1', pos: 'WR', x: -1, y: -18 },
      { id: 'WR2', pos: 'WR', x: -1, y: 17 },
      { id: 'WR3', pos: 'WR', x: -1.5, y: -10 },
      { id: 'TE', pos: 'TE', x: -1, y: 5 },
      ...OL(),
    ],
  },
  singleback: {
    id: 'singleback',
    name: 'Singleback',
    slots: [
      { id: 'QB', pos: 'QB', x: -1.4, y: 0 },
      { id: 'RB', pos: 'RB', x: -6.5, y: 0 },
      { id: 'WR1', pos: 'WR', x: -1, y: -17 },
      { id: 'WR2', pos: 'WR', x: -1, y: 17 },
      { id: 'TE', pos: 'TE', x: -1, y: 5 },
      { id: 'TE2', pos: 'TE', x: -1, y: -5 },
      ...OL(),
    ],
  },
  iform: {
    id: 'iform',
    name: 'I-Formation',
    slots: [
      { id: 'QB', pos: 'QB', x: -1.4, y: 0 },
      { id: 'FB', pos: 'RB', x: -4.5, y: 0 },
      { id: 'RB', pos: 'RB', x: -7, y: 0 },
      { id: 'WR1', pos: 'WR', x: -1, y: -17 },
      { id: 'WR2', pos: 'WR', x: -1, y: 16 },
      { id: 'TE', pos: 'TE', x: -1, y: 5 },
      ...OL(),
    ],
  },
  pistol: {
    id: 'pistol',
    name: 'Pistol',
    slots: [
      { id: 'QB', pos: 'QB', x: -4, y: 0 },
      { id: 'RB', pos: 'RB', x: -7, y: 0 },
      { id: 'WR1', pos: 'WR', x: -1, y: -18 },
      { id: 'WR2', pos: 'WR', x: -1, y: 17 },
      { id: 'WR3', pos: 'WR', x: -1.5, y: -10 },
      { id: 'TE', pos: 'TE', x: -1, y: 5 },
      ...OL(),
    ],
  },
  goalline: {
    id: 'goalline',
    name: 'Goal Line',
    slots: [
      { id: 'QB', pos: 'QB', x: -1.4, y: 0 },
      { id: 'FB', pos: 'RB', x: -4, y: 0 },
      { id: 'RB', pos: 'RB', x: -6.5, y: 0 },
      { id: 'TE', pos: 'TE', x: -1, y: 5 },
      { id: 'TE2', pos: 'TE', x: -1, y: -5 },
      { id: 'TE3', pos: 'TE', x: -2, y: 6.5 },
      ...OL(),
    ],
  },
};

const PASS_OL: Record<string, OffBlock> = { LT: 'pass', LG: 'pass', C: 'pass', RG: 'pass', RT: 'pass' };
const RUN_OL: Record<string, OffBlock> = { LT: 'run', LG: 'run', C: 'run', RG: 'run', RT: 'run' };

export const OFF_PLAYS: OffPlay[] = [
  // ---------------- Shotgun ----------------
  {
    id: 'sg_iz', name: 'Inside Zone', formation: 'shotgun', type: 'run', scheme: 'zone', carrier: 'RB', aim: -1.5,
    routes: {}, blocks: { ...RUN_OL, TE: 'run', WR1: 'runblock', WR2: 'runblock', WR3: 'runblock' }, reads: [],
    desc: 'Downhill zone run between the tackles. Read the backside A gap.',
  },
  {
    id: 'sg_draw', name: 'Draw', formation: 'shotgun', type: 'run', scheme: 'draw', carrier: 'RB', aim: 0,
    routes: { WR1: 'go', WR2: 'go', WR3: 'go' }, blocks: { ...PASS_OL, TE: 'run' }, reads: [],
    desc: 'Show pass, then hand off late up the middle.',
  },
  {
    id: 'sg_slants', name: 'Slants', formation: 'shotgun', type: 'pass', drop: 6,
    routes: { WR1: 'slant', WR2: 'slant', WR3: 'slant', TE: 'flat' }, blocks: { ...PASS_OL, RB: 'pass' },
    reads: ['WR2', 'WR3', 'WR1', 'TE'], desc: 'Quick three-step slants. Get the ball out fast.',
  },
  {
    id: 'sg_stick', name: 'Stick', formation: 'shotgun', type: 'pass', drop: 6,
    routes: { WR1: 'go', WR2: 'hitch', WR3: 'stick', TE: 'stick', RB: 'flat' }, blocks: { ...PASS_OL },
    reads: ['WR3', 'RB', 'TE', 'WR2', 'WR1'], desc: 'Stick + flat. Read the flat defender.',
  },
  {
    id: 'sg_mesh', name: 'Mesh', formation: 'shotgun', type: 'pass', drop: 6,
    routes: { WR1: 'go', WR2: 'corner', WR3: 'drag', TE: 'drag', RB: 'swing' }, blocks: { ...PASS_OL },
    reads: ['WR3', 'TE', 'RB', 'WR2', 'WR1'], desc: 'Two shallow crossers rub man coverage.',
  },
  {
    id: 'sg_4v', name: 'Four Verticals', formation: 'shotgun', type: 'pass', drop: 7,
    routes: { WR1: 'go', WR2: 'go', WR3: 'seam', TE: 'seam', RB: 'sit' }, blocks: { ...PASS_OL },
    reads: ['WR3', 'TE', 'WR2', 'WR1', 'RB'], desc: 'Stretch the deep safeties with four vertical routes.',
  },
  {
    id: 'sg_flood', name: 'Flood', formation: 'shotgun', type: 'pass', drop: 7,
    routes: { WR2: 'go', TE: 'out', RB: 'flat', WR1: 'post', WR3: 'in' }, blocks: { ...PASS_OL },
    reads: ['TE', 'RB', 'WR2', 'WR3', 'WR1'], desc: 'Three levels to the strong side.',
  },
  {
    id: 'sg_curlflat', name: 'Curl Flats', formation: 'shotgun', type: 'pass', drop: 6,
    routes: { WR1: 'curl', WR2: 'curl', WR3: 'flat', TE: 'flat', RB: 'sit' }, blocks: { ...PASS_OL },
    reads: ['WR2', 'TE', 'WR1', 'WR3', 'RB'], desc: 'High-low the flat defender.',
  },
  {
    id: 'sg_smash', name: 'Smash', formation: 'shotgun', type: 'pass', drop: 6,
    routes: { WR1: 'hitch', WR3: 'smashCorner', WR2: 'hitch', TE: 'smashCorner', RB: 'flat' }, blocks: { ...PASS_OL },
    reads: ['WR3', 'WR1', 'TE', 'WR2', 'RB'], desc: 'Corner over hitch. Beats Cover 2.',
  },
  {
    id: 'sg_screen', name: 'Screen Pass', formation: 'shotgun', type: 'screen', drop: 7,
    routes: { RB: 'rbscreen', WR1: 'go', WR2: 'go', WR3: 'go' }, blocks: { LT: 'release', LG: 'release', C: 'release', RG: 'pass', RT: 'pass', TE: 'pass' },
    reads: ['RB'], desc: 'Let the rush in, dump it to the back behind linemen.',
  },
  {
    id: 'sg_qbdraw', name: 'QB Draw', formation: 'shotgun', type: 'qbrun', scheme: 'qbdraw', carrier: 'QB', aim: 0,
    routes: { WR1: 'go', WR2: 'go', WR3: 'go' }, blocks: { ...PASS_OL, TE: 'run', RB: 'lead' }, reads: [],
    desc: 'Show pass, the QB runs it himself up the middle.',
  },
  // ---------------- Singleback ----------------
  {
    id: 'sb_iz', name: 'Inside Zone', formation: 'singleback', type: 'run', scheme: 'zone', carrier: 'RB', aim: 1.5,
    routes: {}, blocks: { ...RUN_OL, TE: 'run', TE2: 'run', WR1: 'runblock', WR2: 'runblock' }, reads: [],
    desc: 'Zone run off the guard.',
  },
  {
    id: 'sb_oz', name: 'Outside Zone', formation: 'singleback', type: 'run', scheme: 'outside', carrier: 'RB', aim: 8,
    routes: {}, blocks: { ...RUN_OL, TE: 'run', TE2: 'run', WR1: 'runblock', WR2: 'runblock' }, reads: [],
    desc: 'Stretch to the edge, cut up when a lane opens.',
  },
  {
    id: 'sb_counter', name: 'Counter', formation: 'singleback', type: 'run', scheme: 'counter', carrier: 'RB', aim: -3,
    routes: {}, blocks: { LT: 'run', LG: 'run', C: 'run', RG: 'pull', RT: 'run', TE: 'pull', TE2: 'run', WR1: 'runblock', WR2: 'runblock' }, reads: [],
    desc: 'Counter step, then follow the pulling guard and TE.',
  },
  {
    id: 'sb_pa_cross', name: 'PA Crossers', formation: 'singleback', type: 'pa', drop: 8,
    routes: { WR1: 'cross', WR2: 'post', TE: 'drag', TE2: 'flat', RB: 'flat' }, blocks: { ...PASS_OL },
    reads: ['WR1', 'TE', 'WR2', 'TE2', 'RB'], desc: 'Fake the run, hit the deep crosser.',
  },
  {
    id: 'sb_curlflat', name: 'Curl Flats', formation: 'singleback', type: 'pass', drop: 6,
    routes: { WR1: 'curl', WR2: 'curl', TE: 'flat', TE2: 'flat' }, blocks: { ...PASS_OL, RB: 'pass' },
    reads: ['WR2', 'TE', 'WR1', 'TE2'], desc: 'Curl and flat on both sides.',
  },
  // ---------------- I-Formation ----------------
  {
    id: 'i_power', name: 'Power', formation: 'iform', type: 'run', scheme: 'power', carrier: 'RB', aim: 2.5,
    routes: {}, blocks: { LT: 'run', LG: 'pull', C: 'run', RG: 'run', RT: 'run', TE: 'run', FB: 'lead', WR1: 'runblock', WR2: 'runblock' }, reads: [],
    desc: 'Backside guard pulls and kicks out. Downhill power.',
  },
  {
    id: 'i_dive', name: 'Dive', formation: 'iform', type: 'run', scheme: 'dive', carrier: 'RB', aim: 1,
    routes: {}, blocks: { ...RUN_OL, TE: 'run', FB: 'lead', WR1: 'runblock', WR2: 'runblock' }, reads: [],
    desc: 'Quick hitter right up the gut.',
  },
  {
    id: 'i_toss', name: 'Toss', formation: 'iform', type: 'run', scheme: 'toss', carrier: 'RB', aim: 10,
    routes: {}, blocks: { ...RUN_OL, TE: 'run', FB: 'lead', WR1: 'runblock', WR2: 'runblock' }, reads: [],
    desc: 'Pitch to the tailback and race to the edge.',
  },
  {
    id: 'i_iz', name: 'Inside Zone', formation: 'iform', type: 'run', scheme: 'zone', carrier: 'RB', aim: -1.5,
    routes: {}, blocks: { ...RUN_OL, TE: 'run', FB: 'lead', WR1: 'runblock', WR2: 'runblock' }, reads: [],
    desc: 'Zone run with a lead fullback.',
  },
  {
    id: 'i_pa', name: 'PA Crossers', formation: 'iform', type: 'pa', drop: 8,
    routes: { WR1: 'cross', WR2: 'go', TE: 'drag', FB: 'flat' }, blocks: { ...PASS_OL, RB: 'pass' },
    reads: ['WR1', 'TE', 'FB', 'WR2'], desc: 'Play action off the I.',
  },
  // ---------------- Pistol ----------------
  {
    id: 'p_oz', name: 'Outside Zone', formation: 'pistol', type: 'run', scheme: 'outside', carrier: 'RB', aim: 8,
    routes: {}, blocks: { ...RUN_OL, TE: 'run', WR1: 'runblock', WR2: 'runblock', WR3: 'runblock' }, reads: [],
    desc: 'Stretch run from the pistol.',
  },
  {
    id: 'p_counter', name: 'Counter', formation: 'pistol', type: 'run', scheme: 'counter', carrier: 'RB', aim: 3,
    routes: {}, blocks: { LT: 'run', LG: 'pull', C: 'run', RG: 'run', RT: 'run', TE: 'run', WR1: 'runblock', WR2: 'runblock', WR3: 'runblock' }, reads: [],
    desc: 'Counter with the backside guard pulling.',
  },
  {
    id: 'p_smash', name: 'Smash', formation: 'pistol', type: 'pass', drop: 6,
    routes: { WR1: 'hitch', WR3: 'smashCorner', WR2: 'hitch', TE: 'smashCorner', RB: 'flat' }, blocks: { ...PASS_OL },
    reads: ['WR3', 'TE', 'WR1', 'WR2', 'RB'], desc: 'Corner over hitch.',
  },
  {
    id: 'p_4v', name: 'Four Verticals', formation: 'pistol', type: 'pass', drop: 7,
    routes: { WR1: 'go', WR2: 'go', WR3: 'seam', TE: 'seam', RB: 'swing' }, blocks: { ...PASS_OL },
    reads: ['WR3', 'TE', 'WR2', 'WR1', 'RB'], desc: 'Four verticals.',
  },
  {
    id: 'p_stick', name: 'Stick', formation: 'pistol', type: 'pass', drop: 6,
    routes: { WR1: 'go', WR2: 'hitch', WR3: 'stick', TE: 'stick', RB: 'flat' }, blocks: { ...PASS_OL },
    reads: ['WR3', 'TE', 'RB', 'WR2', 'WR1'], desc: 'Stick concept.',
  },
  // ---------------- Goal line ----------------
  {
    id: 'gl_sneak', name: 'QB Sneak', formation: 'goalline', type: 'qbrun', scheme: 'sneak', carrier: 'QB', aim: 0.5,
    routes: {}, blocks: { ...RUN_OL, TE: 'run', TE2: 'run', TE3: 'run', FB: 'lead', RB: 'lead' }, reads: [],
    desc: 'Push the pile behind the center.',
  },
  {
    id: 'gl_dive', name: 'Dive', formation: 'goalline', type: 'run', scheme: 'dive', carrier: 'RB', aim: 1.5,
    routes: {}, blocks: { ...RUN_OL, TE: 'run', TE2: 'run', TE3: 'run', FB: 'lead' }, reads: [],
    desc: 'Short-yardage dive.',
  },
  {
    id: 'gl_power', name: 'Power', formation: 'goalline', type: 'run', scheme: 'power', carrier: 'RB', aim: 3,
    routes: {}, blocks: { LT: 'run', LG: 'pull', C: 'run', RG: 'run', RT: 'run', TE: 'run', TE2: 'run', TE3: 'run', FB: 'lead' }, reads: [],
    desc: 'Power with an extra tight end.',
  },
  {
    id: 'gl_pa', name: 'PA TE Flat', formation: 'goalline', type: 'pa', drop: 6,
    routes: { TE3: 'flat', TE2: 'drag', FB: 'flat' }, blocks: { ...PASS_OL, TE: 'pass', RB: 'pass' },
    reads: ['TE3', 'TE2', 'FB'], desc: 'Fake the run, tight end leaks to the flat.',
  },
];

export const KNEEL_PLAY_ID = 'kneel';
export const SPIKE_PLAY_ID = 'spike';

// ======================== DEFENSE ========================

export interface DefSlot {
  id: string;
  pos: PositionGroup;
  x: number; // depth off the ball (positive)
  y: number; // lateral relative to ball
}
export interface DefFormation {
  id: string;
  name: string;
  slots: DefSlot[];
}

const DL4: DefSlot[] = [
  { id: 'DE1', pos: 'DL', x: 1, y: -4.5 },
  { id: 'DT1', pos: 'DL', x: 1, y: -1.2 },
  { id: 'DT2', pos: 'DL', x: 1, y: 1.2 },
  { id: 'DE2', pos: 'DL', x: 1, y: 4.5 },
];
const CB2: DefSlot[] = [
  { id: 'CB1', pos: 'CB', x: 6, y: -17 },
  { id: 'CB2', pos: 'CB', x: 6, y: 17 },
];
const S2: DefSlot[] = [
  { id: 'S1', pos: 'S', x: 12, y: -8 },
  { id: 'S2', pos: 'S', x: 12, y: 8 },
];

export const DEF_FORMATIONS: Record<string, DefFormation> = {
  '43': {
    id: '43', name: '4-3',
    slots: [...DL4, { id: 'LB1', pos: 'LB', x: 4.5, y: -4 }, { id: 'LB2', pos: 'LB', x: 5, y: 0 }, { id: 'LB3', pos: 'LB', x: 4.5, y: 4 }, ...CB2, ...S2],
  },
  '34': {
    id: '34', name: '3-4',
    slots: [
      { id: 'DE1', pos: 'DL', x: 1, y: -3 }, { id: 'NT', pos: 'DL', x: 1, y: 0 }, { id: 'DE2', pos: 'DL', x: 1, y: 3 },
      { id: 'LB1', pos: 'LB', x: 1.5, y: -6.5 }, { id: 'LB2', pos: 'LB', x: 4.5, y: -2 }, { id: 'LB3', pos: 'LB', x: 4.5, y: 2 }, { id: 'LB4', pos: 'LB', x: 1.5, y: 6.5 },
      ...CB2, ...S2,
    ],
  },
  '425': {
    id: '425', name: '4-2-5',
    slots: [...DL4, { id: 'LB1', pos: 'LB', x: 5, y: -2.5 }, { id: 'LB2', pos: 'LB', x: 5, y: 2.5 }, ...CB2, ...S2, { id: 'S3', pos: 'S', x: 6, y: -9 }],
  },
  nickel: {
    id: 'nickel', name: 'Nickel',
    slots: [...DL4, { id: 'LB1', pos: 'LB', x: 5, y: -2.5 }, { id: 'LB2', pos: 'LB', x: 5, y: 2.5 }, ...CB2, { id: 'NB', pos: 'CB', x: 5, y: -10 }, ...S2],
  },
  dime: {
    id: 'dime', name: 'Dime',
    slots: [...DL4, { id: 'LB1', pos: 'LB', x: 5.5, y: 0 }, ...CB2, { id: 'NB', pos: 'CB', x: 5, y: -10 }, { id: 'DB', pos: 'CB', x: 5, y: 10 }, ...S2],
  },
  goalline: {
    id: 'goalline', name: 'Goal Line',
    slots: [
      { id: 'DE1', pos: 'DL', x: 1, y: -4.5 }, { id: 'DT1', pos: 'DL', x: 1, y: -1.5 }, { id: 'DT2', pos: 'DL', x: 1, y: 1.5 }, { id: 'DE2', pos: 'DL', x: 1, y: 4.5 },
      { id: 'LB1', pos: 'LB', x: 3, y: -6 }, { id: 'LB2', pos: 'LB', x: 3.5, y: -2 }, { id: 'LB3', pos: 'LB', x: 3.5, y: 2 }, { id: 'LB4', pos: 'LB', x: 3, y: 6 },
      { id: 'CB1', pos: 'CB', x: 3, y: -12 }, { id: 'CB2', pos: 'CB', x: 3, y: 12 },
      { id: 'S1', pos: 'S', x: 6, y: 0 },
    ],
  },
};

/** Zone landmarks. depth = yards off LOS. y = absolute field y unless rel (then relative to ball). */
export interface ZoneDef {
  depth: number;
  y: number;
  rel?: boolean;
  deep?: boolean;
}
export const ZONES: Record<string, ZoneDef> = {
  deepL: { depth: 18, y: 9, deep: true },
  deepM: { depth: 18, y: 26.7, deep: true },
  deepR: { depth: 18, y: 44.4, deep: true },
  halfL: { depth: 17, y: 14, deep: true },
  halfR: { depth: 17, y: 39.3, deep: true },
  qL: { depth: 15, y: 7, deep: true },
  qML: { depth: 15, y: 20, deep: true },
  qMR: { depth: 15, y: 33.3, deep: true },
  qR: { depth: 15, y: 46.3, deep: true },
  pL: { depth: 26, y: 12, deep: true },
  pM: { depth: 28, y: 26.7, deep: true },
  pR: { depth: 26, y: 41.3, deep: true },
  tampa: { depth: 14, y: 0, rel: true, deep: true },
  flatL: { depth: 5, y: 6 },
  flatR: { depth: 5, y: 47.3 },
  curlL: { depth: 10, y: 15 },
  curlR: { depth: 10, y: 38.3 },
  hookL: { depth: 8, y: -6, rel: true },
  hookM: { depth: 8, y: 0, rel: true },
  hookR: { depth: 8, y: 6, rel: true },
  deepHook: { depth: 12, y: 0, rel: true },
};

export type DefAssign =
  | { t: 'rush' }
  | { t: 'blitz' }
  | { t: 'man' }
  | { t: 'zone'; z: string }
  | { t: 'spy' };

export interface DefPlay {
  id: string;
  name: string;
  concept: string;
  formation: string;
  assignments: Record<string, DefAssign>;
  desc: string;
}

export const DEF_CONCEPTS: Record<string, string> = {
  cover0: 'Cover 0 — all-out man, no deep help.',
  cover1: 'Cover 1 — man under, one deep safety.',
  cover2: 'Cover 2 — two deep halves, five underneath zones.',
  cover3: 'Cover 3 — three deep thirds, four underneath.',
  cover4: 'Cover 4 — quarters coverage, deep help everywhere.',
  tampa2: 'Tampa 2 — Cover 2 with the middle LB running the seam.',
  cover6: 'Cover 6 — quarters to one side, Cover 2 to the other.',
  manblitz: 'Man Blitz — send linebackers, man everywhere.',
  zoneblitz: 'Zone Blitz — drop an end, blitz linebackers, three deep.',
  qbspy: 'QB Spy — man coverage with a spy on the quarterback.',
  runblitz: 'Run Blitz — fill gaps with linebackers.',
  prevent: 'Prevent — rush three, protect the deep field.',
};

const CONCEPT_NAMES: Record<string, string> = {
  cover0: 'Cover 0', cover1: 'Cover 1', cover2: 'Cover 2', cover3: 'Cover 3', cover4: 'Cover 4', tampa2: 'Tampa 2',
  cover6: 'Cover 6', manblitz: 'Man Blitz', zoneblitz: 'Zone Blitz', qbspy: 'QB Spy', runblitz: 'Run Blitz', prevent: 'Prevent',
};

function sortByY(slots: DefSlot[]) {
  return [...slots].sort((a, b) => a.y - b.y);
}

/** Builds assignments for a coverage concept on any formation by role. */
export function buildDefAssignments(f: DefFormation, concept: string): Record<string, DefAssign> {
  const A: Record<string, DefAssign> = {};
  const dl = sortByY(f.slots.filter((s) => s.pos === 'DL'));
  const lb = sortByY(f.slots.filter((s) => s.pos === 'LB'));
  const cbAll = sortByY(f.slots.filter((s) => s.pos === 'CB'));
  const cbOut = cbAll.length >= 2 ? [cbAll[0], cbAll[cbAll.length - 1]] : cbAll;
  const cbIn = cbAll.filter((c) => !cbOut.includes(c));
  const sf = sortByY(f.slots.filter((s) => s.pos === 'S'));
  const mid = <T,>(arr: T[]) => arr[Math.floor(arr.length / 2)];
  dl.forEach((d) => (A[d.id] = { t: 'rush' }));
  const under = [...lb, ...cbIn, ...sf.slice(2)].sort((a, b) => a.y - b.y);
  const assignUnder = (zones: string[]) => {
    under.forEach((d, i) => {
      const z = zones[Math.min(zones.length - 1, Math.round((i / Math.max(1, under.length - 1)) * (zones.length - 1)))];
      A[d.id] = { t: 'zone', z };
    });
  };
  const allMan = () => [...cbAll, ...sf, ...lb].forEach((d) => (A[d.id] = { t: 'man' }));
  switch (concept) {
    case 'cover0':
      allMan();
      lb.forEach((d, i) => { if (i % 2 === 0) A[d.id] = { t: 'blitz' }; });
      break;
    case 'cover1':
      allMan();
      if (sf.length) A[sf[sf.length - 1].id] = { t: 'zone', z: 'deepM' };
      break;
    case 'cover2':
    case 'tampa2':
      if (cbOut[0]) A[cbOut[0].id] = { t: 'zone', z: 'flatL' };
      if (cbOut[1]) A[cbOut[1].id] = { t: 'zone', z: 'flatR' };
      if (sf[0]) A[sf[0].id] = { t: 'zone', z: 'halfL' };
      if (sf[1]) A[sf[1].id] = { t: 'zone', z: 'halfR' };
      assignUnder(['curlL', 'hookL', 'hookM', 'hookR', 'curlR']);
      if (concept === 'tampa2' && lb.length) A[mid(lb).id] = { t: 'zone', z: 'tampa' };
      break;
    case 'cover3':
      if (cbOut[0]) A[cbOut[0].id] = { t: 'zone', z: 'deepL' };
      if (cbOut[1]) A[cbOut[1].id] = { t: 'zone', z: 'deepR' };
      if (sf.length) A[sf[0].id] = { t: 'zone', z: 'deepM' };
      under.push(...sf.slice(1, 2));
      under.sort((a, b) => a.y - b.y);
      assignUnder(['flatL', 'curlL', 'hookM', 'curlR', 'flatR']);
      break;
    case 'cover4':
      if (cbOut[0]) A[cbOut[0].id] = { t: 'zone', z: 'qL' };
      if (cbOut[1]) A[cbOut[1].id] = { t: 'zone', z: 'qR' };
      if (sf[0]) A[sf[0].id] = { t: 'zone', z: 'qML' };
      if (sf[1]) A[sf[1].id] = { t: 'zone', z: 'qMR' };
      assignUnder(['flatL', 'hookL', 'hookM', 'hookR', 'flatR']);
      break;
    case 'cover6':
      if (cbOut[0]) A[cbOut[0].id] = { t: 'zone', z: 'qL' };
      if (sf[0]) A[sf[0].id] = { t: 'zone', z: 'qML' };
      if (cbOut[1]) A[cbOut[1].id] = { t: 'zone', z: 'flatR' };
      if (sf[1]) A[sf[1].id] = { t: 'zone', z: 'halfR' };
      assignUnder(['curlL', 'hookL', 'hookM', 'curlR']);
      break;
    case 'manblitz':
      allMan();
      lb.forEach((d) => (A[d.id] = { t: 'blitz' }));
      if (sf.length) A[sf[sf.length - 1].id] = { t: 'zone', z: 'deepM' };
      break;
    case 'zoneblitz':
      if (cbOut[0]) A[cbOut[0].id] = { t: 'zone', z: 'deepL' };
      if (cbOut[1]) A[cbOut[1].id] = { t: 'zone', z: 'deepR' };
      if (sf.length) A[sf[0].id] = { t: 'zone', z: 'deepM' };
      if (sf[1]) A[sf[1].id] = { t: 'zone', z: 'curlR' };
      if (dl.length) A[dl[0].id] = { t: 'zone', z: 'hookL' };
      lb.forEach((d, i) => (A[d.id] = i < 2 ? { t: 'blitz' } : { t: 'zone', z: 'hookM' }));
      cbIn.forEach((d) => (A[d.id] = { t: 'zone', z: 'flatL' }));
      break;
    case 'qbspy':
      allMan();
      if (sf.length) A[sf[sf.length - 1].id] = { t: 'zone', z: 'deepM' };
      if (lb.length) A[mid(lb).id] = { t: 'spy' };
      break;
    case 'runblitz':
      cbAll.forEach((d) => (A[d.id] = { t: 'man' }));
      lb.forEach((d) => (A[d.id] = { t: 'blitz' }));
      if (sf[0]) A[sf[0].id] = { t: 'zone', z: 'deepM' };
      sf.slice(1).forEach((d) => (A[d.id] = { t: 'zone', z: 'hookM' }));
      break;
    case 'prevent':
      if (dl.length === 4) A[dl[1].id] = { t: 'zone', z: 'deepHook' };
      if (cbOut[0]) A[cbOut[0].id] = { t: 'zone', z: 'pL' };
      if (cbOut[1]) A[cbOut[1].id] = { t: 'zone', z: 'pR' };
      if (sf[0]) A[sf[0].id] = { t: 'zone', z: 'pM' };
      if (sf[1]) A[sf[1].id] = { t: 'zone', z: 'halfR' };
      assignUnder(['curlL', 'deepHook', 'curlR']);
      break;
    default:
      allMan();
  }
  for (const s of f.slots) if (!A[s.id]) A[s.id] = { t: 'zone', z: 'hookM' };
  return A;
}

const FORMATION_CONCEPTS: Record<string, string[]> = {
  '43': ['cover1', 'cover2', 'cover3', 'cover4', 'tampa2', 'cover6', 'manblitz', 'zoneblitz', 'qbspy', 'runblitz'],
  '34': ['cover1', 'cover3', 'cover4', 'manblitz', 'zoneblitz', 'qbspy'],
  '425': ['cover1', 'cover3', 'cover4', 'cover6', 'zoneblitz'],
  nickel: ['cover0', 'cover1', 'cover2', 'cover3', 'tampa2', 'manblitz', 'qbspy', 'prevent'],
  dime: ['cover1', 'cover2', 'cover4', 'prevent', 'manblitz'],
  goalline: ['cover0', 'cover1', 'runblitz'],
};

export const DEF_PLAYS: DefPlay[] = Object.entries(FORMATION_CONCEPTS).flatMap(([fid, concepts]) =>
  concepts.map((c) => ({
    id: `${fid}_${c}`,
    name: CONCEPT_NAMES[c],
    concept: c,
    formation: fid,
    assignments: buildDefAssignments(DEF_FORMATIONS[fid], c),
    desc: DEF_CONCEPTS[c],
  })),
);

export function getOffPlay(id: string) {
  return OFF_PLAYS.find((p) => p.id === id);
}
export function getDefPlay(id: string) {
  return DEF_PLAYS.find((p) => p.id === id);
}

/** Special-teams "plays" that appear in the play-call menus. */
export const ST_OFFENSE = {
  punt: { id: 'st_punt', name: 'Punt' },
  fg: { id: 'st_fg', name: 'Field Goal' },
  xp: { id: 'st_xp', name: 'Extra Point' },
  kneel: { id: KNEEL_PLAY_ID, name: 'QB Kneel' },
  spike: { id: SPIKE_PLAY_ID, name: 'Spike' },
  kickoff: { id: 'st_kickoff', name: 'Kickoff' },
  onside: { id: 'st_onside', name: 'Onside Kick' },
};
