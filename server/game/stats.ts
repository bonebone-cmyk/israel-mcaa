import type { TeamIndex } from '../../shared/constants';

export const STAT_FIELDS = [
  'passAtt', 'passCmp', 'passYds', 'passTD', 'passInt', 'sacked', 'passLong',
  'rushAtt', 'rushYds', 'rushTD', 'fumbles', 'fumblesLost', 'rushLong',
  'targets', 'rec', 'recYds', 'recTD', 'drops', 'recLong', 'yac',
  'blocksWon', 'blocksLost', 'pancakes', 'pressuresAllowed', 'sacksAllowed',
  'tackles', 'soloTackles', 'assistTackles', 'tfl', 'sacks', 'ints', 'pbu', 'ff', 'fr', 'defTD', 'pressures',
  'fgm', 'fga', 'fgLong', 'xpm', 'xpa', 'punts', 'puntYds', 'krYds', 'kr', 'prYds', 'pr', 'retTD',
] as const;
export type StatField = (typeof STAT_FIELDS)[number];

export interface StatLine {
  key: string; // a<dbId> | g<userKey> | cpu<team>
  name: string;
  team: TeamIndex;
  registered: boolean; // registered MCAA athlete (eligible for leaderboards)
  dbAthleteId: number | null;
  cpu: boolean;
  pos: string;
  s: Record<StatField, number>;
}

export interface TeamStats {
  totalYds: number;
  passYds: number;
  rushYds: number;
  firstDowns: number;
  thirdAtt: number;
  thirdConv: number;
  fourthAtt: number;
  fourthConv: number;
  turnovers: number;
  top: number; // seconds
  penalties: number;
  penaltyYds: number;
  plays: number;
  rzTrips: number;
  rzScores: number;
}

export function emptyTeamStats(): TeamStats {
  return { totalYds: 0, passYds: 0, rushYds: 0, firstDowns: 0, thirdAtt: 0, thirdConv: 0, fourthAtt: 0, fourthConv: 0, turnovers: 0, top: 0, penalties: 0, penaltyYds: 0, plays: 0, rzTrips: 0, rzScores: 0 };
}

export interface StatOwner {
  key: string;
  name: string;
  team: TeamIndex;
  registered: boolean;
  dbAthleteId: number | null;
  cpu: boolean;
  pos: string;
}

export class StatTracker {
  lines = new Map<string, StatLine>();
  team: [TeamStats, TeamStats] = [emptyTeamStats(), emptyTeamStats()];

  line(o: StatOwner): StatLine {
    let l = this.lines.get(o.key);
    if (!l) {
      const s = {} as Record<StatField, number>;
      for (const f of STAT_FIELDS) s[f] = 0;
      l = { key: o.key, name: o.name, team: o.team, registered: o.registered, dbAthleteId: o.dbAthleteId, cpu: o.cpu, pos: o.pos, s };
      this.lines.set(o.key, l);
    }
    return l;
  }

  add(o: StatOwner | null, f: StatField, v = 1) {
    if (!o) return;
    this.line(o).s[f] += v;
  }

  max(o: StatOwner | null, f: StatField, v: number) {
    if (!o) return;
    const l = this.line(o);
    if (v > l.s[f]) l.s[f] = v;
  }

  all(): StatLine[] {
    return [...this.lines.values()];
  }
}
