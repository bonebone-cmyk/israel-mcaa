import type { TeamIndex } from '../../shared/constants';
import type { TeamInfo } from '../../shared/protocol';
import type { Game } from './Game';
import type { StatLine, TeamStats } from './stats';

export interface Award {
  key: string;
  name: string;
  team: TeamIndex;
  line: string;
}

export interface GameSummary {
  teams: [TeamInfo, TeamInfo];
  score: [number, number];
  quarterScores: [number[], number[]];
  teamStats: [TeamStats, TeamStats];
  lines: StatLine[];
  scoring: { q: number; clock: number; team: TeamIndex; text: string; score: [number, number] }[];
  potg: Award | null;
  opotg: Award | null;
  dpotg: Award | null;
  bigPlays: string[];
  durationSec: number;
  recap: string;
  discord: string;
  overtime: boolean;
}

function offScore(l: StatLine) {
  const s = l.s;
  return s.passYds * 0.04 + s.passTD * 4 - s.passInt * 2.5 + s.rushYds * 0.1 + s.rushTD * 6 + s.recYds * 0.1 + s.recTD * 6 + s.rec * 0.3 - s.fumblesLost * 2.5 + s.fgm * 3 + s.xpm + s.retTD * 6 + (s.krYds + s.prYds) * 0.03 + s.pancakes * 1.5 + s.blocksWon * 0.4 - s.sacksAllowed * 1.5;
}
function defScore(l: StatLine) {
  const s = l.s;
  return s.tackles * 1 + s.tfl * 1.5 + s.sacks * 3 + s.ints * 5 + s.pbu * 1.5 + s.ff * 3 + s.fr * 2 + s.defTD * 6 + s.pressures * 0.5;
}

export function statLineText(l: StatLine): string {
  const s = l.s;
  const parts: string[] = [];
  if (s.passAtt) parts.push(`${s.passCmp}/${s.passAtt}, ${s.passYds} pass yds${s.passTD ? `, ${s.passTD} TD` : ''}${s.passInt ? `, ${s.passInt} INT` : ''}`);
  if (s.rushAtt) parts.push(`${s.rushAtt} car, ${s.rushYds} rush yds${s.rushTD ? `, ${s.rushTD} TD` : ''}`);
  if (s.rec) parts.push(`${s.rec} rec, ${s.recYds} yds${s.recTD ? `, ${s.recTD} TD` : ''}`);
  if (s.tackles) parts.push(`${s.tackles} tkl${s.tfl ? `, ${+s.tfl.toFixed(1)} TFL` : ''}`);
  if (s.sacks) parts.push(`${+s.sacks.toFixed(1)} sacks`);
  if (s.ints) parts.push(`${s.ints} INT`);
  if (s.pbu) parts.push(`${s.pbu} PBU`);
  if (s.ff) parts.push(`${s.ff} FF`);
  if (s.fga) parts.push(`${s.fgm}/${s.fga} FG`);
  if (s.pancakes) parts.push(`${s.pancakes} pancakes`);
  if (s.kr || s.pr) parts.push(`${s.krYds + s.prYds} ret yds`);
  return parts.join(', ') || 'no recorded stats';
}

export function buildSummary(g: Game): GameSummary {
  const lines = g.stats.all();
  const humans = lines.filter((l) => !l.cpu);
  const best = (f: (l: StatLine) => number) => {
    let b: StatLine | null = null;
    let bs = 0.5;
    for (const l of humans) {
      const v = f(l);
      if (v > bs) { bs = v; b = l; }
    }
    return b;
  };
  const award = (l: StatLine | null): Award | null => (l ? { key: l.key, name: l.name, team: l.team, line: statLineText(l) } : null);
  const winner: TeamIndex | null = g.score[0] === g.score[1] ? null : g.score[0] > g.score[1] ? 0 : 1;
  const potgLine = best((l) => (offScore(l) + defScore(l)) * (winner === null || l.team === winner ? 1.15 : 1));
  const opotg = best(offScore);
  const dpotg = best(defScore);
  const T = g.teams;
  const ts = g.stats.team;
  const durationSec = Math.round((Date.now() - g.startedAtWall) / 1000);

  // recap from recorded events only
  const recapParts: string[] = [];
  if (winner === null) recapParts.push(`${T[0].name} and ${T[1].name} finished tied at ${g.score[0]}.`);
  else {
    const loser = (1 - winner) as TeamIndex;
    recapParts.push(`${T[winner].name} defeated ${T[loser].name} ${g.score[winner]}-${g.score[loser]}${g.ot ? ' in overtime' : ''}${T[0].stadium ? ` at ${T[0].stadium}` : ''}.`);
  }
  for (const t of [0, 1] as TeamIndex[]) {
    const tl = lines.filter((l) => l.team === t);
    const passer = tl.filter((l) => l.s.passAtt > 0).sort((a, b) => b.s.passYds - a.s.passYds)[0];
    const rusher = tl.filter((l) => l.s.rushAtt > 0).sort((a, b) => b.s.rushYds - a.s.rushYds)[0];
    const bits: string[] = [];
    if (passer) bits.push(`${passer.name} went ${passer.s.passCmp}-for-${passer.s.passAtt} for ${passer.s.passYds} yards${passer.s.passTD ? ` and ${passer.s.passTD} touchdown${passer.s.passTD > 1 ? 's' : ''}` : ''}`);
    if (rusher && rusher.s.rushYds > 0) bits.push(`${rusher.name} ran for ${rusher.s.rushYds} yards on ${rusher.s.rushAtt} carries`);
    if (bits.length) recapParts.push(`For ${T[t].abbr}, ${bits.join(', while ')}.`);
    recapParts.push(`${T[t].abbr} totaled ${ts[t].totalYds} yards and committed ${ts[t].turnovers} turnover${ts[t].turnovers === 1 ? '' : 's'}.`);
  }
  if (potgLine) recapParts.push(`Player of the Game: ${potgLine.name} (${statLineText(potgLine)}).`);
  if (humans.length === 0) recapParts.push('All participants were standardized CPU athletes; no individual awards were given.');
  const recap = recapParts.join(' ');

  const pad = (s: string, n: number) => (s + ' '.repeat(n)).slice(0, n);
  const qs = g.qScores;
  const nq = Math.max(qs[0].length, 4);
  const qHeader = Array.from({ length: nq }, (_, i) => (i < 4 ? `Q${i + 1}` : `OT`)).map((s) => pad(s, 4)).join('');
  const discord = [
    `**${T[0].name} ${g.score[0]} — ${g.score[1]} ${T[1].name}**${g.ot ? ' (OT)' : ''}`,
    '```',
    `${pad('', 6)}${qHeader}T`,
    `${pad(T[0].abbr, 6)}${Array.from({ length: nq }, (_, i) => pad(String(qs[0][i] ?? 0), 4)).join('')}${g.score[0]}`,
    `${pad(T[1].abbr, 6)}${Array.from({ length: nq }, (_, i) => pad(String(qs[1][i] ?? 0), 4)).join('')}${g.score[1]}`,
    '',
    `${pad('', 16)}${pad(T[0].abbr, 8)}${T[1].abbr}`,
    `${pad('Total yards', 16)}${pad(String(ts[0].totalYds), 8)}${ts[1].totalYds}`,
    `${pad('Passing', 16)}${pad(String(ts[0].passYds), 8)}${ts[1].passYds}`,
    `${pad('Rushing', 16)}${pad(String(ts[0].rushYds), 8)}${ts[1].rushYds}`,
    `${pad('First downs', 16)}${pad(String(ts[0].firstDowns), 8)}${ts[1].firstDowns}`,
    `${pad('Turnovers', 16)}${pad(String(ts[0].turnovers), 8)}${ts[1].turnovers}`,
    '```',
    potgLine ? `🏆 Player of the Game: **${potgLine.name}** — ${statLineText(potgLine)}` : '',
    opotg ? `🏈 Offensive POTG: **${opotg.name}** — ${statLineText(opotg)}` : '',
    dpotg ? `🛡️ Defensive POTG: **${dpotg.name}** — ${statLineText(dpotg)}` : '',
    ...g.scoring.map((s) => `• Q${s.q > 4 ? 'OT' : s.q} ${fmt(s.clock)} ${T[s.team].abbr} — ${s.text} (${s.score[0]}-${s.score[1]})`),
  ].filter(Boolean).join('\n');

  return {
    teams: g.teams,
    score: [g.score[0], g.score[1]],
    quarterScores: [[...qs[0]], [...qs[1]]],
    teamStats: [ts[0], ts[1]],
    lines,
    scoring: g.scoring,
    potg: award(potgLine),
    opotg: award(opotg),
    dpotg: award(dpotg),
    bigPlays: g.bigPlays.slice(-12),
    durationSec,
    recap,
    discord,
    overtime: !!g.ot,
  };
}

function fmt(c: number) {
  const s = Math.max(0, Math.ceil(c));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
