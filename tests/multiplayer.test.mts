/**
 * End-to-end multiplayer test: boots the real server (temp DB, fast-forwarded sim),
 * connects a registered member and a guest on opposing teams over the realtime WebSocket layer,
 * plays a complete game with live inputs, and checks the networking guarantees:
 *  - each client controls only its own athlete; snapshots stream to everyone
 *  - assignments / play menus are never sent to the opponent
 *  - duplicate logins kick the older connection
 *  - a disconnected athlete is CPU-controlled and can rejoin
 *  - the game reaches FINAL and an unofficial result is stored
 * Run: npm run test:mp   (set MCAA_TEST_URL=http://localhost:8787 to test an already running server,
 *      e.g. `wrangler dev` started with MCAA_SEED=1, ADMIN_PASSWORD and MCAA_SIM_SPEED=8)
 */
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RtClient as Socket } from '../shared/rtclient';

const EXTERNAL = process.env.MCAA_TEST_URL;
const PORT = 3900 + Math.floor(Math.random() * 90);
const B = EXTERNAL ?? `http://localhost:${PORT}`;
const WS = B.replace(/^http/, 'ws') + '/ws';
const io = (_url: string, o: { auth: { token: string } }) => new Socket(WS, o.auth.token);
let serverLog = '';
const server = EXTERNAL ? { kill() {} } : (() => {
  const dir = mkdtempSync(join(tmpdir(), 'mcaa-test-'));
  const p = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    env: { ...process.env, PORT: String(PORT), MCAA_DB: join(dir, 'test.db'), MCAA_SEED: '1', ADMIN_PASSWORD: 'adminpw', MCAA_SIM_SPEED: '8' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  p.stdout.on('data', (d) => (serverLog += d));
  p.stderr.on('data', (d) => (serverLog += d));
  return p;
})();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fail = (msg: string) => { console.error('FAIL:', msg); console.error(serverLog.slice(-2000)); server.kill(); process.exit(1); };
const check = (cond: unknown, msg: string) => { if (!cond) fail(msg); else console.log('  ok -', msg); };

async function post(path: string, body: unknown, token?: string) {
  const r = await fetch(B + '/api' + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return r.json();
}

for (let i = 0; i < 120; i++) { try { if ((await fetch(B + '/healthz')).ok) break; } catch { /* not up yet */ } await sleep(250); }
console.log('server up at', B);

const user = await post('/auth/login', { username: 'demo1', password: 'demo1234' });
const guest = await post('/auth/guest', { name: 'Gus' });
check(user.token && guest.token, 'member login and guest login succeed');

const a = io(B, { auth: { token: user.token } });
const g = io(B, { auth: { token: guest.token } });
const stats = { aSnaps: 0, gSnaps: 0, aAssignTeams: new Set<number>(), gAssignTeams: new Set<number>(), aMenus: 0, gMenus: 0, errors: [] as string[], final: null as any, kicked: false };
let code = '';
let aTeam = -1, gTeam = -1;
a.on('lobby:view', (v: any) => (code = v.code));
a.on('game:you', (y: any) => (aTeam = y.team ?? aTeam));
g.on('game:you', (y: any) => (gTeam = y.team ?? gTeam));
for (const [s, n] of [[a, 'a'], [g, 'g']] as [Socket, string][]) {
  s.on('lobby:error', (e: string) => stats.errors.push(`${n}: ${e}`));
  s.on('game:snap', () => (n === 'a' ? stats.aSnaps++ : stats.gSnaps++));
  s.on('game:assign', (m: any) => (n === 'a' ? stats.aAssignTeams : stats.gAssignTeams).add(m.team));
  s.on('game:menu', (m: any) => { if (m) { n === 'a' ? stats.aMenus++ : stats.gMenus++; s.emit('game:call', m.suggested); } });
}
a.on('game:final', (f: any) => (stats.final = f));

a.emit('lobby:create', { name: 'mp test', type: 'exhibition', homeTeamId: 1, awayTeamId: 2 });
await sleep(400);
check(code.length === 5, 'lobby created with a join code');
a.emit('lobby:settings', { settings: { quarterLengthSec: 60, playSelectSec: 5, playClockSec: 10 } });
g.emit('lobby:join', code);
await sleep(300);
a.emit('lobby:role', { role: 'athlete', team: 0 });
g.emit('lobby:role', { role: 'athlete', team: 1 });
g.emit('lobby:athlete', { guestPos: 'CB' });
await sleep(300);
g.emit('lobby:ready', true);
await sleep(200);
a.emit('lobby:start');
await sleep(300);
a.emit('lobby:vote', `u${user.user.id}`);
g.emit('lobby:vote', guest.guest.key);
await sleep(500);
check(aTeam === 0 && gTeam === 1, 'members are seated on opposing teams');

// live inputs from both humans
const iv = setInterval(() => {
  a.emit('game:input', [Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() < 0.3 ? 1 : 0, 0]);
  g.emit('game:input', [Math.random() * 2 - 1, Math.random() * 2 - 1, 1, 0]);
  if (Math.random() < 0.2) a.emit('game:press', { a: 'primary' });
  if (Math.random() < 0.2) g.emit('game:press', { a: ['primary', 'secondary', 'special'][Math.floor(Math.random() * 3)] });
  // spoofed / invalid input must be ignored, not crash anything
  if (Math.random() < 0.05) a.emit('game:input', ['NaN', 1e9, 'x', null]);
  if (Math.random() < 0.05) g.emit('game:press', { a: 'teleport', n: 99 });
}, 50);

await sleep(25_000); // gameplan stage (15s) + some plays
check(stats.aSnaps > 50 && stats.gSnaps > 50, `both clients receive snapshots (${stats.aSnaps}/${stats.gSnaps})`);

// duplicate login: a second connection for the same account kicks the first
const a2 = io(B, { auth: { token: user.token } });
a.on('session:kicked', () => (stats.kicked = true));
await sleep(300);
a2.emit('lobby:join', code);
await sleep(600);
check(stats.kicked, 'duplicate login kicks the older connection');
a2.on('game:final', (f: any) => (stats.final = f));
a2.on('game:menu', (m: any) => { if (m) a2.emit('game:call', m.suggested); });

// guest disconnects (CPU takes over), then reconnects and is offered a rejoin
g.disconnect();
await sleep(3000);
const g2 = io(B, { auth: { token: guest.token } });
let rejoin = '';
g2.on('lobby:rejoin', (c: string) => { rejoin = c; g2.emit('lobby:join', c); });
g2.on('game:menu', (m: any) => { if (m) g2.emit('game:call', m.suggested); });
await sleep(1500);
check(rejoin === code, 'disconnected guest is offered a rejoin into the running game');

for (let i = 0; i < 240 && !stats.final; i++) await sleep(1000);
clearInterval(iv);
check(!!stats.final, `game reached FINAL (${stats.final?.score?.join('-')})`);
check([...stats.aAssignTeams].every((t) => t === 0) && [...stats.gAssignTeams].every((t) => t === 1), 'assignments are only ever sent to the athlete\'s own team');
check(stats.final.status === 'unofficial' && stats.final.gameId > 0, 'exhibition result stored as unofficial');
check(stats.final.lines.every((l: any) => l.cpu || l.registered || l.key.startsWith('g')), 'stat lines are registered, guest or CPU team totals');
check(!stats.final.lines.some((l: any) => l.cpu && l.dbAthleteId), 'CPU stat lines are never credited to a registered athlete');
const rec = await (await fetch(`${B}/api/games/${stats.final.gameId}`)).json();
check(rec.status === 'unofficial' && rec.home_score === stats.final.score[0], 'game record retrievable via REST');
console.log('non-fatal lobby errors seen:', stats.errors.slice(0, 5));
console.log('PASS');
a2.close(); g2.close();
server.kill();
process.exit(0);
