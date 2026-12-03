import express from 'express';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Server } from 'socket.io';
import { openDb, ensureAdmin, logEvent } from './db';
import { createApi } from './api';
import { LobbyManager } from './lobby';
import { seedIfEmpty } from './seed';

const PORT = Number(process.env.PORT ?? 3001);

openDb();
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

const app = express();
const http = createServer(app);
const io = new Server(http, { cors: { origin: true }, maxHttpBufferSize: 1e6 });
const lobbies = new LobbyManager();
lobbies.attach(io);
lobbies.restoreScheduled();

app.disable('x-powered-by');
app.use('/api', createApi(() => lobbies));
app.get('/healthz', (_req, res) => res.json({ ok: true, lobbies: lobbies.lobbies.size }));

const dist = resolve(process.cwd(), 'dist');
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api|socket\.io).*/, (_req, res) => res.sendFile(join(dist, 'index.html')));
}

http.listen(PORT, () => {
  console.log(`MCAA Football server listening on http://localhost:${PORT}`);
  logEvent(null, 'server', `Server started on port ${PORT}`);
});
