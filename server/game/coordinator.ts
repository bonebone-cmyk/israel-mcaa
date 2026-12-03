import type { TeamIndex } from '../../shared/constants';
import { DEF_PLAYS, OFF_PLAYS, ST_OFFENSE, KNEEL_PLAY_ID, SPIKE_PLAY_ID, type OffPlay } from '../../shared/playbook';
import type { Game } from './Game';

/**
 * CPU coordinator: picks a reasonable play from the situation and the team's
 * gameplan. It only uses public game state (score, clock, down, distance,
 * field position) — never the opponent's call. Gameplans shape choices only;
 * they never change ratings.
 */
export function cpuCallPlay(g: Game, t: TeamIndex): string {
  const rng = g.rng;
  const pick = <T,>(arr: T[]) => arr[Math.floor(rng() * arr.length)];
  if (g.situation === 'kickoff' || g.situation === 'free_kick') {
    if (t !== g.kickingTeam) return 'st_return';
    const diff = g.score[t] - g.score[1 - t];
    if (g.quarter === 4 && g.clock < 150 && diff < 0 && diff >= -16) return ST_OFFENSE.onside.id;
    return ST_OFFENSE.kickoff.id;
  }
  const off = g.possession;
  const gp = g.gameplans[t];
  if (t !== off) return defenseCall(g, t);

  const diff = g.score[t] - g.score[1 - t];
  const late = g.quarter >= 4 && !g.ot;
  if (g.situation === 'pat') {
    const need2 = late && g.clock < 420 && [-2, 1, -5, -10].includes(diff);
    if (need2 || (g.ot && g.ot.period >= 3)) return pick(['sg_slants', 'sg_mesh', 'gl_pa', 'gl_dive']);
    return ST_OFFENSE.xp.id;
  }
  const dist = g.distance();
  const yl = g.toYardLine(off, g.losX);
  const toGoal = 100 - yl;
  // victory formation
  if (late && diff > 0 && g.clock < 40 * (5 - g.down) && g.clock > 0) return KNEEL_PLAY_ID;
  if (late && diff < 0 && g.clock < 25 && g.clockRunning && g.down < 4 && g.timeouts[t] === 0 && yl > 20) return SPIKE_PLAY_ID;
  if (g.down === 4) {
    const fgDist = toGoal + 17;
    const phil = gp.fourthDown;
    const desperate = late && diff < 0 && (g.clock < 240 || diff < -8);
    let goFor = false;
    if (desperate && !(diff >= -3 && fgDist <= 45)) goFor = true;
    else if (phil === 'Aggressive') goFor = dist <= 4 && yl > 35;
    else if (phil === 'Normal') goFor = (dist <= 2 && yl > 50) || (dist <= 1 && yl > 40);
    else goFor = dist <= 1 && yl > 60 && toGoal > 3;
    if (!goFor) {
      if (fgDist <= 50) return ST_OFFENSE.fg.id;
      return ST_OFFENSE.punt.id;
    }
  }
  let runProb = {
    Balanced: 0.5, 'Run heavy': 0.68, 'Pass heavy': 0.32, 'Physical spread': 0.5, 'Quick passing': 0.35,
    'Vertical passing': 0.35, 'Ball control': 0.65, 'Hurry-up offense': 0.3,
  }[gp.offense];
  if (g.down >= 3 && dist >= 7) runProb *= 0.3;
  else if (dist <= 2) runProb = Math.min(0.85, runProb + 0.3);
  if (late && diff < 0 && g.clock < 120) runProb *= 0.25;
  if (late && diff > 0) runProb = Math.min(0.9, runProb + 0.25);
  const isRun = rng() < runProb;
  let pool: OffPlay[];
  if (toGoal <= 3) pool = OFF_PLAYS.filter((p) => p.formation === 'goalline' && (isRun ? p.type !== 'pa' : true));
  else {
    pool = OFF_PLAYS.filter((p) => p.formation !== 'goalline' && (isRun ? p.type === 'run' || p.type === 'qbrun' : p.type === 'pass' || p.type === 'pa' || p.type === 'screen'));
    const pref: Record<string, string[]> = {
      'Physical spread': ['shotgun', 'pistol'],
      'Quick passing': ['sg_slants', 'sg_stick', 'p_stick', 'sg_curlflat', 'sb_curlflat', 'sg_mesh', 'sg_screen'],
      'Vertical passing': ['sg_4v', 'p_4v', 'sg_flood', 'sb_pa_cross', 'i_pa', 'p_smash', 'sg_smash'],
      'Ball control': ['iform', 'singleback'],
      'Hurry-up offense': ['shotgun'],
    };
    const prefs = pref[gp.offense];
    if (prefs) {
      const preferred = pool.filter((p) => prefs.includes(p.id) || prefs.includes(p.formation));
      if (preferred.length && rng() < 0.7) pool = preferred;
    }
    if (dist <= 1 && isRun && rng() < 0.4) pool = OFF_PLAYS.filter((p) => p.id === 'i_dive' || p.id === 'gl_sneak' || p.id === 'sb_iz');
  }
  if (!pool.length) pool = OFF_PLAYS;
  return pick(pool).id;
}

function defenseCall(g: Game, t: TeamIndex): string {
  const rng = g.rng;
  const pick = <T,>(arr: T[]) => arr[Math.floor(rng() * arr.length)];
  const off = g.possession;
  const gp = g.gameplans[t];
  const dist = g.distance();
  const toGoal = 100 - g.toYardLine(off, g.losX);
  const diff = g.score[t] - g.score[off];
  if (g.situation === 'pat' || toGoal <= 3) return pick(DEF_PLAYS.filter((p) => p.formation === 'goalline')).id;
  let concepts: string[];
  switch (gp.defense) {
    case 'Run defense': concepts = ['runblitz', 'cover1', 'cover3', 'qbspy']; break;
    case 'Pass defense': concepts = ['cover3', 'cover4', 'cover2', 'tampa2', 'cover6']; break;
    case 'Aggressive blitzing': concepts = ['manblitz', 'zoneblitz', 'cover0', 'runblitz', 'cover1']; break;
    case 'Conservative coverage': concepts = ['cover3', 'cover4', 'cover2', 'prevent']; break;
    case 'Man coverage': concepts = ['cover1', 'cover0', 'manblitz', 'qbspy']; break;
    case 'Zone coverage': concepts = ['cover2', 'cover3', 'cover4', 'tampa2', 'cover6', 'zoneblitz']; break;
    case "Bend but don't break": concepts = ['cover4', 'cover3', 'cover2', 'tampa2']; break;
    default: concepts = ['cover1', 'cover2', 'cover3', 'cover4', 'tampa2', 'manblitz', 'zoneblitz', 'qbspy'];
  }
  let formations: string[] | null = null;
  if (dist >= 9 && g.down >= 2) formations = ['nickel', 'dime', '425'];
  else if (dist <= 2) formations = ['43', '34'];
  if (g.quarter >= 4 && g.clock < 60 && diff > 0 && diff <= 8 && toGoal > 30) concepts = ['prevent', 'cover4'];
  let pool = DEF_PLAYS.filter((p) => p.formation !== 'goalline' && concepts.includes(p.concept) && (!formations || formations.includes(p.formation)));
  if (!pool.length) pool = DEF_PLAYS.filter((p) => p.formation !== 'goalline' && concepts.includes(p.concept));
  if (!pool.length) pool = DEF_PLAYS.filter((p) => p.formation !== 'goalline');
  return pick(pool).id;
}
