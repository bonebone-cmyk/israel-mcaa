/**
 * Cloudflare Workers entry point.
 *
 * - Static client files (Vite build in dist/) are served by Workers Static Assets.
 * - /api/*, /ws and /healthz go to ONE Durable Object ("league") that runs the complete game server:
 *   REST API, WebSocket lobbies, the 20 Hz game simulation and the SQLite database (Durable Object storage).
 */
import { DurableObject } from 'cloudflare:workers';
import { openDb, ensureAdmin, logEvent, type SqlDb } from '../server/db';
import { createApi } from '../server/api';
import { LobbyManager } from '../server/lobby';
import { RtHub } from '../server/rt';
import { MAX_BODY, type Router } from '../server/router';
import { setEnv } from '../server/env';
import { seedIfEmpty } from '../server/seed';

export interface Env {
  LEAGUE: DurableObjectNamespace<LeagueServer>;
  ASSETS: Fetcher;
  ADMIN_USERNAME?: string;
  ADMIN_PASSWORD?: string;
  MCAA_SEED?: string;
  MCAA_SIM_SPEED?: string;
}

/** Durable Object SQLite storage → the server's synchronous SqlDb interface */
function doSql(sql: SqlStorage): SqlDb {
  const lastId = () => Number(sql.exec('SELECT last_insert_rowid() AS id').one().id);
  const norm = (p: unknown[]) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v)) as (string | number | null)[];
  return {
    exec(q) {
      sql.exec(q);
    },
    prepare(q) {
      return {
        get: (...p) => sql.exec(q, ...norm(p)).toArray()[0] as Record<string, any> | undefined,
        all: (...p) => sql.exec(q, ...norm(p)).toArray() as Record<string, any>[],
        run: (...p) => {
          const c = sql.exec(q, ...norm(p));
          c.toArray();
          return { lastInsertRowid: lastId(), changes: c.rowsWritten };
        },
      };
    },
  };
}

const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

export class LeagueServer extends DurableObject<Env> {
  private hub = new RtHub();
  private lobbies = new LobbyManager();
  private api: Router;
  private loop: ReturnType<typeof setInterval> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    setEnv(env as unknown as Record<string, unknown>);
    openDb(doSql(ctx.storage.sql));
    // Admin bootstrap: with an ADMIN_PASSWORD secret the admin is created from it; otherwise the first
    // visitor creates the admin account on the login screen (first-run setup, closed once an admin exists).
    if (env.ADMIN_PASSWORD) ensureAdmin();
    if (env.MCAA_SEED === '1') seedIfEmpty();
    this.lobbies.attach(this.hub, { tick: false });
    this.lobbies.restoreScheduled();
    this.api = createApi(() => this.lobbies);
    logEvent(null, 'server', 'Cloudflare Durable Object started');
  }

  /** The 20 Hz loop only runs while there are lobbies or connections, so an idle league costs nothing. */
  private ensureLoop() {
    if (this.loop) return;
    this.loop = setInterval(() => {
      this.lobbies.tickAll();
      if (!this.lobbies.busy()) {
        clearInterval(this.loop!);
        this.loop = null;
      }
    }, 50);
    // Keep the object awake while a game runs even if every player disconnected (CPU finishes the game).
    void this.ctx.storage.setAlarm(Date.now() + 10_000);
  }

  async alarm() {
    if (this.lobbies.lobbies.size > 0) {
      this.ensureLoop();
      await this.ctx.storage.setAlarm(Date.now() + 10_000);
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') return json(200, { ok: true, lobbies: this.lobbies.lobbies.size, runtime: 'cloudflare' });

    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.accept();
      const cb = this.hub.accept({ send: (t) => server.send(t), close: (c, r) => server.close(c, r) });
      server.addEventListener('message', (e) => {
        cb.onMessage(typeof e.data === 'string' ? e.data : '');
        this.ensureLoop();
      });
      const closed = () => cb.onClose();
      server.addEventListener('close', closed);
      server.addEventListener('error', closed);
      this.ensureLoop();
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname.startsWith('/api/')) {
      const len = Number(request.headers.get('content-length') ?? 0);
      if (len > MAX_BODY) return json(413, { error: 'Request too large' });
      const bodyText = request.method === 'GET' || request.method === 'HEAD' ? '' : await request.text();
      const out = this.api.handle({
        method: request.method,
        url: url.pathname.slice(4) + url.search,
        authorization: request.headers.get('authorization') ?? undefined,
        bodyText,
      });
      if (this.lobbies.lobbies.size) this.ensureLoop();
      return new Response(out.body, { status: out.status, headers: { ...out.headers, 'Cache-Control': 'no-store' } });
    }
    return new Response('Not found', { status: 404 });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/') || url.pathname === '/ws' || url.pathname === '/healthz') {
      return env.LEAGUE.get(env.LEAGUE.idFromName('league')).fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
