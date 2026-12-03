import type { PositionGroup } from './constants';

export const ATTRIBUTE_GROUPS = {
  General: ['speed', 'acceleration', 'agility', 'strength', 'stamina', 'awareness', 'reaction'],
  Quarterback: ['throwPower', 'shortAcc', 'mediumAcc', 'deepAcc', 'throwOnRun', 'throwUnderPressure'],
  'Ball carrier': ['carrying', 'breakTackle', 'trucking', 'juking', 'changeOfDirection', 'ballSecurity'],
  Receiving: ['catching', 'catchInTraffic', 'spectacularCatch', 'release', 'shortRoute', 'mediumRoute', 'deepRoute'],
  Blocking: ['runBlock', 'passBlock', 'impactBlock', 'blockStrength', 'blockTechnique'],
  Defense: [
    'tackling',
    'hitPower',
    'pursuit',
    'blockShedding',
    'powerMoves',
    'finesseMoves',
    'manCoverage',
    'zoneCoverage',
    'interception',
    'press',
  ],
  'Special teams': ['kickPower', 'kickAccuracy', 'puntPower', 'puntAccuracy', 'returnAbility'],
} as const;

export type AttributeKey = (typeof ATTRIBUTE_GROUPS)[keyof typeof ATTRIBUTE_GROUPS][number];
export const ATTRIBUTE_KEYS: AttributeKey[] = Object.values(ATTRIBUTE_GROUPS).flat() as AttributeKey[];
export type Attributes = Record<AttributeKey, number>;

export const ATTRIBUTE_LABELS: Record<AttributeKey, string> = {
  speed: 'Speed',
  acceleration: 'Acceleration',
  agility: 'Agility',
  strength: 'Strength',
  stamina: 'Stamina',
  awareness: 'Awareness',
  reaction: 'Reaction time',
  throwPower: 'Throw power',
  shortAcc: 'Short accuracy',
  mediumAcc: 'Medium accuracy',
  deepAcc: 'Deep accuracy',
  throwOnRun: 'Throw on the run',
  throwUnderPressure: 'Throw under pressure',
  carrying: 'Carrying',
  breakTackle: 'Break tackle',
  trucking: 'Trucking',
  juking: 'Juking',
  changeOfDirection: 'Change of direction',
  ballSecurity: 'Ball security',
  catching: 'Catching',
  catchInTraffic: 'Catch in traffic',
  spectacularCatch: 'Spectacular catch',
  release: 'Release',
  shortRoute: 'Short route running',
  mediumRoute: 'Medium route running',
  deepRoute: 'Deep route running',
  runBlock: 'Run blocking',
  passBlock: 'Pass blocking',
  impactBlock: 'Impact blocking',
  blockStrength: 'Blocking strength',
  blockTechnique: 'Blocking technique',
  tackling: 'Tackling',
  hitPower: 'Hit power',
  pursuit: 'Pursuit',
  blockShedding: 'Block shedding',
  powerMoves: 'Power moves',
  finesseMoves: 'Finesse moves',
  manCoverage: 'Man coverage',
  zoneCoverage: 'Zone coverage',
  interception: 'Interception',
  press: 'Press coverage',
  kickPower: 'Kick power',
  kickAccuracy: 'Kick accuracy',
  puntPower: 'Punt power',
  puntAccuracy: 'Punt accuracy',
  returnAbility: 'Return ability',
};

/** Position-specific weights used to compute overall rating. */
export const OVR_WEIGHTS: Record<PositionGroup, Partial<Record<AttributeKey, number>>> = {
  QB: { throwPower: 3, shortAcc: 3, mediumAcc: 3, deepAcc: 2, throwOnRun: 1.5, throwUnderPressure: 2, awareness: 2, speed: 0.5, agility: 0.5 },
  RB: { speed: 2.5, acceleration: 2, agility: 2, carrying: 1.5, breakTackle: 2, trucking: 1, juking: 1.5, changeOfDirection: 1.5, ballSecurity: 1.5, catching: 0.7, awareness: 0.6 },
  WR: { speed: 2.5, acceleration: 1.5, agility: 1.2, catching: 3, catchInTraffic: 1.5, spectacularCatch: 1, release: 1.2, shortRoute: 1.5, mediumRoute: 1.5, deepRoute: 1.5, awareness: 0.6 },
  TE: { speed: 1, strength: 1.2, catching: 2.5, catchInTraffic: 1.5, shortRoute: 1, mediumRoute: 1, runBlock: 1.5, passBlock: 1.2, blockStrength: 1, awareness: 0.8 },
  OL: { strength: 2.5, runBlock: 3, passBlock: 3, impactBlock: 1, blockStrength: 2, blockTechnique: 2, awareness: 1.2, acceleration: 0.5 },
  DL: { strength: 2.5, blockShedding: 2.5, powerMoves: 2, finesseMoves: 2, tackling: 1.5, hitPower: 0.8, pursuit: 1.2, acceleration: 1.2, awareness: 0.8 },
  LB: { speed: 1.4, tackling: 2.5, hitPower: 1.2, pursuit: 2, blockShedding: 1.4, zoneCoverage: 1.5, manCoverage: 1, awareness: 2, reaction: 1 },
  CB: { speed: 3, acceleration: 1.5, agility: 1.5, manCoverage: 3, zoneCoverage: 2, press: 1.5, interception: 1.2, tackling: 0.8, reaction: 1.2, awareness: 0.8 },
  S: { speed: 2, zoneCoverage: 3, manCoverage: 1.5, tackling: 1.8, hitPower: 1, pursuit: 1.5, interception: 1.2, awareness: 2, reaction: 1 },
  K: { kickPower: 4, kickAccuracy: 4, awareness: 0.5 },
  P: { puntPower: 4, puntAccuracy: 4, awareness: 0.5 },
};

export function computeOverall(attrs: Attributes, pos: PositionGroup): number {
  const w = OVR_WEIGHTS[pos];
  let sum = 0;
  let tw = 0;
  for (const [k, wt] of Object.entries(w)) {
    sum += (attrs[k as AttributeKey] ?? 50) * (wt as number);
    tw += wt as number;
  }
  return Math.round(sum / tw);
}

export function clampAttr(v: number): number {
  return Math.max(1, Math.min(99, Math.round(v)));
}

export function blankAttributes(value = 50): Attributes {
  const a = {} as Attributes;
  for (const k of ATTRIBUTE_KEYS) a[k] = value;
  return a;
}

/** Physical attributes every position gets independently of its key skills. */
const PHYSICAL_PROFILE: Record<PositionGroup, Partial<Record<AttributeKey, number>>> = {
  QB: { speed: -8, strength: -15 },
  RB: { strength: -5 },
  WR: { strength: -20 },
  TE: { speed: -10 },
  OL: { speed: -35, agility: -30, acceleration: -15 },
  DL: { speed: -20, agility: -20 },
  LB: { speed: -6 },
  CB: { strength: -20 },
  S: { strength: -12 },
  K: { speed: -30, strength: -30 },
  P: { speed: -30, strength: -30 },
};

/**
 * Standardized CPU build. Every generic CPU at the same position receives
 * exactly these attributes, regardless of team. Key attributes for the
 * position are set so the overall equals the target rating.
 */
export function standardCpuAttributes(pos: PositionGroup, ovr: number): Attributes {
  const off = Math.max(25, ovr - 30);
  const a = blankAttributes(off);
  // general athleticism near target
  for (const k of ['speed', 'acceleration', 'agility', 'strength', 'stamina', 'awareness', 'reaction'] as AttributeKey[]) a[k] = ovr;
  for (const [k, d] of Object.entries(PHYSICAL_PROFILE[pos])) a[k as AttributeKey] = clampAttr(ovr + (d as number));
  for (const k of Object.keys(OVR_WEIGHTS[pos]) as AttributeKey[]) a[k] = clampAttr(ovr);
  // fix OVR to exactly target after physical tweaks
  let cur = computeOverall(a, pos);
  let guard = 0;
  while (cur !== ovr && guard++ < 40) {
    const delta = ovr > cur ? 1 : -1;
    for (const k of Object.keys(OVR_WEIGHTS[pos]) as AttributeKey[]) {
      if (PHYSICAL_PROFILE[pos][k] === undefined) a[k] = clampAttr(a[k] + delta);
    }
    cur = computeOverall(a, pos);
  }
  return a;
}

export const ARCHETYPES: Record<PositionGroup, string[]> = {
  QB: ['Pocket passer', 'Scrambler', 'Field general'],
  RB: ['Power back', 'Elusive back', 'Receiving back'],
  WR: ['Deep threat', 'Possession', 'Route technician'],
  TE: ['Receiving TE', 'Blocking TE', 'Vertical threat'],
  OL: ['Pass protector', 'Run blocker', 'Agile'],
  DL: ['Pass rusher', 'Run stopper', 'Power rusher'],
  LB: ['Coverage LB', 'Run stopper', 'Field general'],
  CB: ['Man coverage', 'Zone coverage', 'Slot'],
  S: ['Zone safety', 'Run support', 'Hybrid'],
  K: ['Accurate', 'Power'],
  P: ['Accurate', 'Power'],
};
