/**
 * Pocket harness: a scripted "human" QB snaps, lets the auto pocket work, then
 * aims at the most open receiver's lead spot after HOLD seconds (like a player
 * picking a target). Reports sacks, time to first pressure, completions, drops.
 *   HOLD=2.5 GAMES=4 npx tsx tests/qb.harness.ts  (also prints who made each sack, why passes fell incomplete, and how far balls landed from receivers)
 */
import { Game } from '../server/game/Game';
import { DEFAULT_SETTINGS } from '../shared/constants';
import { standardCpuAttributes } from '../shared/attributes';
import type { RosterEntry } from '../server/game/types';

function seeded(seed: number) {
  return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
}
const HOLD = Number(process.env.HOLD ?? 2.5);
const GAMES = Number(process.env.GAMES ?? 4);
const INC: Record<string, number> = {};
const MISS: number[] = [];
const SK: Record<string, number> = {};
const R = { dropbacks: 0, sacks: 0, thrown: 0, cmp: 0, drops: 0, ints: 0, drops2: 0, pressureT: [] as number[], sackT: [] as number[] };

for (let gi = 0; gi < GAMES; gi++) {
  const qb: RosterEntry = {
    userKey: 'u1', userName: 'QB', guest: false, dbAthleteId: 1, athleteName: 'QB', number: 1, pos: 'QB', secondary: null,
    attrs: standardCpuAttributes('QB', 75), connected: true, benched: false, gid: 1,
  };
  const g = new Game({
    settings: { ...DEFAULT_SETTINGS, quarterLengthSec: 180, playSelectSec: 2, playClockSec: 5 },
    teams: [{ name: 'H', abbr: 'H', primary: '#a00', secondary: '#fff' }, { name: 'A', abbr: 'A', primary: '#00a', secondary: '#fff' }],
    rosters: [[qb], []],
    rng: seeded(99 + gi * 31),
  });
  const oc = (g as any).creditTackle.bind(g);
  (g as any).creditTackle = (d: any, as: any, c: any) => {
    const wasSack = (g.play as any)?.sack;
    oc(d, as, c);
    if (!wasSack && (g.play as any)?.sack && c.human) {
      const ps: any = g.play;
      const key = `${d.role}/${d.pos}/${ps.lastBlocker.has(d.id) ? 'wasBlocked' : 'neverBlocked'}`;
      SK[key] = (SK[key] ?? 0) + 1;
    }
  };
  const orc = (g as any).resolveCatch.bind(g);
  (g as any).resolveCatch = () => {
    const b: any = g.ball; const ps: any = g.play;
    const passer = g.athlete(b.passer);
    if (passer?.human && !b.snap && !b.pitch) {
      const offs = g.athletes.filter((a) => a.team === ps.offense && a.pos !== 'OL' && a.id !== b.passer);
      const m = Math.min(...offs.map((a) => Math.hypot(a.x - b.x, a.y - b.y)));
      MISS.push(m);
    }
    orc();
  };
  const origEvent = (g as any).hooks.event;
  (g as any).hooks.event = (text: string, kind: any) => { if (/Dropped/.test(text)) R.drops++; if (kind==='play' && /Incomplete|broken up|INTERCEPT/i.test(text)) { const k = text.slice(0, 40); INC[k] = (INC[k] ?? 0) + 1; } origEvent?.(text, kind); };
  g.start();
  let ticks = 0;
  let cur: { snap: number; pressured: boolean; thrown: boolean; counted: boolean } | null = null;
  while (!g.finished && ticks < 20 * 60 * 90) {
    const me = g.athletes.find((a) => a.human && a.slot === 'QB');
    if (g.phase === 'presnap' && me) g.press('u1', 'primary');
    const ps = g.play;
    if (g.phase === 'live' && me && ps && ps.offense === me.team) {
      if (!cur || cur.snap !== ps.snapAt) cur = { snap: ps.snapAt, pressured: false, thrown: false, counted: false };
      const inPocket = (g as any).inPocket(me);
      if (inPocket && !cur.counted) { cur.counted = true; R.dropbacks++; }
      const dt = g.time - ps.snapAt;
      if (inPocket && !cur.pressured && g.athletes.some((d) => d.team !== me.team && Math.hypot(d.x - me.x, d.y - me.y) < 2.3)) { cur.pressured = true; R.pressureT.push(dt); }
      if (inPocket && dt >= HOLD && !cur.thrown) {
        // most open receiver, aim at his spot 1s ahead
        const recs = g.athletes.filter((r) => r.team === me.team && r.role === 'route');
        let best: any = null, bs = -1;
        for (const r of recs) {
          const sep = Math.min(...g.athletes.filter((d) => d.team !== me.team).map((d) => Math.hypot(d.x - r.x, d.y - r.y)));
          if (sep > bs) { bs = sep; best = r; }
        }
        if (best) { g.press('u1', 'throw', undefined, { x: best.x + best.vx * 0.9, y: best.y + best.vy * 0.9 }); cur.thrown = true; R.thrown++; }
      }
    }
    const before = (ps as any)?.sack;
    g.tick();
    ticks++;
    if (cur && !before && (g.play as any)?.sack && g.play?.snapAt === cur.snap) { R.sacks++; R.sackT.push(g.time - cur.snap); }
  }
  for (const l of (g as any).stats.all()) if (l.team === 0) { if (l.name === 'QB') { R.cmp += l.s.passCmp; R.ints += l.s.ints; } R.drops2 += l.s.drops; }
}
const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
console.log(`HOLD ${HOLD}s | dropbacks ${R.dropbacks} | sacks ${R.sacks} (${((R.sacks / R.dropbacks) * 100).toFixed(1)}%) avg ${avg(R.sackT).toFixed(2)}s | pressured ${R.pressureT.length} first at ${avg(R.pressureT).toFixed(2)}s | thrown ${R.thrown} cmp ${R.cmp} (${((R.cmp / Math.max(1, R.thrown)) * 100).toFixed(0)}%) drops ${R.drops2} ints ${R.ints}`);
console.log(SK);
console.log(Object.entries(INC).sort((a,b)=>b[1]-a[1]).slice(0,8));
MISS.sort((a,b)=>a-b); console.log('miss dist pct', [0.25,0.5,0.75,0.9].map((q)=>MISS[Math.floor(q*MISS.length)]?.toFixed(2)), 'within1.05', (MISS.filter((m)=>m<1.05).length/MISS.length).toFixed(2));
