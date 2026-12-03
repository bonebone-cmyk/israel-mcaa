import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { WebSocketServer } from 'ws';
import { openDb, ensureAdmin, logEvent } from './db';
import { nodeSqlite } from './node-db';
import { createApi } from './api';
import { LobbyManager } from './lobby';
import { MAX_BODY } from './router';
import { RtHub } from './rt';
import { seedIfEmpty } from './seed';

const PORT = Number(process.env.PORT ?? 3001);

openDb(nodeSqlite(process.env.MCAA_DB ?? 'data/mcaa.db'));
const created = ensureAdmin();
if (created) {
  console.log('==================================================================');
  console.log(' MCAA Football: initial administrator account created');
  console.log(`   username: ${created.username}`);
  console.log(`   password: ${created.password}`);
  console.log(' Change it after logging in (Profile → Change password).');
  console.log('==================================================================');
}
if (process.env.MCAA_SEED === '1') seedIfEmpty();

const hub = new RtHub();
const lobbies = new LobbyManager();
lobbies.attach(hub);
lobbies.restoreScheduled();
const api = createApi(() => lobbies);

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json',
};
const dist = resolve(process.cwd(), 'dist');

function serveStatic(req: IncomingMessage, res: ServerResponse) {
  if (!existsSync(dist)) { res.writeHead(404).end('Client not built. Run `npm run build` (or use `npm run dev`).'); return; }
  const urlPath = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  let file = normalize(join(dist, urlPath));
  if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html');
  res.writeHead(200, {
    'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
    'Cache-Control': file.includes(`${join(dist, 'assets')}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  createReadStream(file).pipe(res);
}

const http = createServer((req, res) => {
  const url = req.url ?? '/';
  if (url === '/healthz') { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, lobbies: lobbies.lobbies.size })); return; }
  if (!url.startsWith('/api/')) return serveStatic(req, res);
  let body = '';
  let tooBig = false;
  req.setEncoding('utf8');
  req.on('data', (c: string) => { body += c; if (body.length > MAX_BODY) { tooBig = true; req.destroy(); } });
  req.on('end', () => {
    if (tooBig) return;
    const out = api.handle({ method: req.method ?? 'GET', url: url.slice(4), authorization: req.headers.authorization, bodyText: body });
    res.writeHead(out.status, out.headers).end(out.body);
  });
});

const wss = new WebSocketServer({ server: http, path: '/ws', maxPayload: 64 * 1024 });
wss.on('connection', (ws) => {
  const cb = hub.accept({ send: (t) => ws.send(t), close: (c, r) => ws.close(c, r) });
  ws.on('message', (data, isBinary) => { if (!isBinary) cb.onMessage(data.toString()); });
  ws.on('close', () => cb.onClose());
  ws.on('error', () => cb.onClose());
});

http.listen(PORT, () => {
  console.log(`MCAA Football server listening on http://localhost:${PORT}`);
  logEvent(null, 'server', `Server started on port ${PORT}`);
});
