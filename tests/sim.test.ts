/**
 * Headless simulation: plays complete CPU-vs-CPU games at accelerated speed
 * and checks that the game always reaches FINAL with sane statistics.
 */
import { Game } from '../server/game/Game';
import { DEFAULT_SETTINGS } from '../shared/constants';
import { standardCpuAttributes } from '../shared/attributes';
import type { RosterEntry } from '../server/game/types';

function seeded(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

function humanEntry(gid: number, pos: any, name: string, connected = true): RosterEntry {
  return {
    userKey: `u${gid}`, userName: name, guest: false, dbAthleteId: gid, athleteName: name, number: gid, pos, secondary: null,
    attrs: standardCpuAttributes(pos, 80), connected, benched: false, gid,
  };
}

const games = Number(process.env.GAMES ?? 6);
let failures = 0;
const totals = { plays: 0, points: 0, passAtt: 0, passCmp: 0, rush: 0, ints: 0, fumbles: 0, sacks: 0, fg: 0, punts: 0 };
for (let i = 0; i < games; i++) {
  // offline "humans" that are disconnected -> pure CPU control, but exercise roster code
  const rosters: [RosterEntry[], RosterEntry[]] = [[], []];
  if (i % 2 === 1) {
    rosters[0].push(humanEntry(1, 'QB', 'Test QB', false));
  }
  const g = new Game({
    settings: { ...DEFAULT_SETTINGS, quarterLengthSec: 180, playSelectSec: 3, playClockSec: 5 },
    teams: [
      { name: 'Home Team', abbr: 'HOM', primary: '#a00', secondary: '#fff' },
      { name: 'Away Team', abbr: 'AWY', primary: '#00a', secondary: '#fff' },
    ],
    rosters,
    rng: seeded(1234 + i * 77),
  });
  g.start();
  let ticks = 0;
  const maxTicks = 20 * 60 * 120;
  let stuck = 0;
  let lastPhase = '';
  let phaseSince = 0;
  while (!g.finished && ticks < maxTicks) {
    g.tick();
    ticks++;
    if (g.phase !== lastPhase) { lastPhase = g.phase; phaseSince = ticks; }
    if (ticks - phaseSince > 20 * 70 && g.phase !== 'live') { stuck++; break; }
  }
  const s = g.summary;
  if (!g.finished || !s) {
    failures++;
    console.log(`Game ${i}: DID NOT FINISH (phase=${g.phase}, q=${g.quarter}, clock=${g.clock.toFixed(1)}, ticks=${ticks}, stuck=${stuck}) last="${g.lastResult}"`);
    continue;
  }
  const cpu = s.lines;
  const sum = (f: string) => cpu.reduce((a, l) => a + (l.s as any)[f], 0);
  totals.plays += s.teamStats[0].plays + s.teamStats[1].plays;
  totals.points += s.score[0] + s.score[1];
  totals.passAtt += sum('passAtt');
  totals.passCmp += sum('passCmp');
  totals.rush += sum('rushAtt');
  totals.ints += sum('ints');
  totals.fumbles += sum('fumbles');
  totals.sacks += sum('sacks');
  totals.fg += sum('fgm');
  totals.punts += sum('punts');
  console.log(`Game ${i}: ${s.score[0]}-${s.score[1]}${s.overtime ? ' OT' : ''} | plays ${s.teamStats[0].plays}/${s.teamStats[1].plays} | yds ${s.teamStats[0].totalYds}/${s.teamStats[1].totalYds} | sim ${(ticks / 20 / 60).toFixed(1)} min`);
  if (s.score[0] < 0 || s.score[1] < 0) failures++;
  if (s.lines.some((l) => !l.cpu)) { console.log('  unexpected human stat line'); failures++; }
}
console.log('Totals:', totals, `cmp% ${(100 * totals.passCmp / Math.max(1, totals.passAtt)).toFixed(1)}`);
if (failures) { console.log(`${failures} failure(s)`); process.exit(1); }
console.log('All simulated games completed.');
