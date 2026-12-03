/**
 * Builds a self-contained Cloudflare upload folder + zip:
 *   release/mcaa-football-cloudflare/   (worker.js, public/, wrangler.jsonc, deploy scripts, instructions)
 *   release/mcaa-football-cloudflare.zip
 * The folder needs nothing from this repository: unzip it anywhere and run deploy-windows.cmd / deploy-mac-linux.sh.
 * Run with: npm run cf:package
 */
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const out = join(root, 'release', 'mcaa-football-cloudflare');
const tmp = join(root, 'release', '.bundle');
const run = (cmd) => execSync(cmd, { cwd: root, stdio: 'inherit' });

rmSync(join(root, 'release'), { recursive: true, force: true });
run('npx vite build');
run(`npx wrangler deploy --dry-run --outdir "${tmp}"`);
mkdirSync(out, { recursive: true });
cpSync(join(tmp, 'worker.js'), join(out, 'worker.js'));
cpSync(join(root, 'dist'), join(out, 'public'), { recursive: true });

const cfg = readFileSync(join(root, 'wrangler.jsonc'), 'utf8')
  .replace(/"main":\s*"[^"]+"/, '"main": "worker.js"')
  .replace(/"directory":\s*"[^"]+"/, '"directory": "./public"')
  .replace(/"\$schema":[^\n]*\n/, '')
  .replace(/\/\/[^\n]*\n/g, '');
writeFileSync(join(out, 'wrangler.jsonc'), cfg);

writeFileSync(join(out, 'package.json'), JSON.stringify({
  name: 'mcaa-football-cloudflare', private: true,
  scripts: { deploy: 'wrangler deploy', login: 'wrangler login', logs: 'wrangler tail' },
  devDependencies: { wrangler: '^4.170.0' },
}, null, 2) + '\n');

writeFileSync(join(out, 'deploy-windows.cmd'), [
  '@echo off',
  'cd /d "%~dp0"',
  'echo === MCAA Football: deploying to Cloudflare ===',
  'echo A browser window will open: log in to Cloudflare (free account is fine) and click Allow.',
  'call npx --yes wrangler@4 login',
  'call npx --yes wrangler@4 deploy',
  'echo.',
  'echo Done. Your game link is the https://....workers.dev address printed above.',
  'pause',
  '',
].join('\r\n'));
const sh = join(out, 'deploy-mac-linux.sh');
writeFileSync(sh, [
  '#!/bin/sh',
  'cd "$(dirname "$0")" || exit 1',
  'echo "=== MCAA Football: deploying to Cloudflare ==="',
  'echo "A browser window will open: log in to Cloudflare (free account is fine) and click Allow."',
  'npx --yes wrangler@4 login && npx --yes wrangler@4 deploy',
  'echo',
  'echo "Done. Your game link is the https://....workers.dev address printed above."',
  '',
].join('\n'));
chmodSync(sh, 0o755);

writeFileSync(join(out, 'HOW-TO-DEPLOY.txt'), `MCAA FOOTBALL — PUT THE GAME ONLINE WITH CLOUDFLARE (no domain, no GitHub)
================================================================================

You need:
  * A free Cloudflare account  -> https://dash.cloudflare.com/sign-up
  * Node.js 20 or newer (LTS)   -> https://nodejs.org  (just click through the installer)

Steps:
  1. Unzip this folder anywhere (e.g. your Desktop).
  2. Windows: double-click  deploy-windows.cmd
     Mac:     open Terminal, type  sh   and a space, drag deploy-mac-linux.sh into the window, press Enter
     Linux:   ./deploy-mac-linux.sh
  3. A browser tab opens: log in to Cloudflare and click "Allow".
     (First time only, Cloudflare may ask you to pick a free workers.dev subdomain — any name works.)
  4. When it finishes it prints your link, like:
         https://mcaa-football.YOUR-NAME.workers.dev
     That is the game. Send that link to your players.

First visit:
  Open the link yourself right away. The login screen shows "First-time setup":
  create the league administrator account there (the first account created becomes the admin,
  and the form disappears afterwards). Then use the Admin page to create teams, member
  accounts and athlete builds.
  (Optional, stricter: before step 2 run  npx wrangler@4 secret put ADMIN_PASSWORD  to have the
  admin account "admin" created with that password instead of the first-visit form.)

Updating later:
  Get a new copy of this folder and run the deploy script again. Your league data
  (accounts, teams, athletes, results) is kept — it lives in Cloudflare, not in this folder.

Free-plan notes:
  * Everything here runs on Cloudflare's free Workers plan (Durable Objects with SQLite storage).
  * The whole league runs in one Cloudflare "Durable Object", so all players share one server.
  * Free-plan daily request allowance (100,000 Durable Object requests/day; 20 WebSocket messages
    count as 1): a full game with ten human players uses roughly 5,000-10,000, so about ten
    such games per day fit. If you ever hit it, games pause until the
    daily reset (00:00 UTC) or you can upgrade to Workers Paid ($5/month).
  * If the server is restarted by Cloudflare during a game (rare), running exhibition games are
    lost and official games go back to "scheduled" so they can be replayed.

Logs / troubleshooting:
  npx wrangler@4 tail          (live server logs)
  Cloudflare dashboard -> Workers & Pages -> mcaa-football
`);

rmSync(tmp, { recursive: true, force: true });
if (existsSync('/usr/bin/zip') || process.platform !== 'win32') {
  try {
    execSync('zip -qr mcaa-football-cloudflare.zip mcaa-football-cloudflare', { cwd: join(root, 'release'), stdio: 'inherit' });
    console.log('\nCreated release/mcaa-football-cloudflare.zip');
  } catch {
    console.log('\n(zip not available — upload folder is release/mcaa-football-cloudflare)');
  }
}
console.log('Upload folder: release/mcaa-football-cloudflare');
