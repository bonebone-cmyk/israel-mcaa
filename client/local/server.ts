/**
 * In-browser edition: the complete game server (database, REST API, lobbies, 20 Hz simulation) runs inside
 * this page. Used for the Claude artifact build (`npm run build:artifact`). Data is saved in this browser
 * (IndexedDB). Online play between different devices is not available in this edition.
 */
import initSqlJs from 'sql.js/dist/sql-asm-memory-growth.js';
import { openDb, ensureAdmin, type SqlDb } from '../../server/db';
import { createApi } from '../../server/api';
import { LobbyManager } from '../../server/lobby';
import { RtHub } from '../../server/rt';
import { setEnv } from '../../server/env';
import { seedIfEmpty } from '../../server/seed';
import type { WsLike } from '../../shared/rtclient';
import type { RawResponse } from '../../server/router';

export const LOCAL_ADMIN = { username: 'admin', password: 'ashbonediddy' };

const IDB = { name: 'mcaa-football', store: 'kv', key: 'db' };
function idb(): Promise<IDBDatabase | null> {
  return new Promise((res) => {
    try {
      const r = indexedDB.open(IDB.name, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(IDB.store);
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch {
      res(null);
    }
  });
}
async function loadSaved(): Promise<Uint8Array | null> {
  const d = await idb();
  if (!d) return null;
  return new Promise((res) => {
    try {
      const g = d.transaction(IDB.store).objectStore(IDB.store).get(IDB.key);
      g.onsuccess = () => res(g.result instanceof Uint8Array ? g.result : null);
      g.onerror = () => res(null);
    } catch {
      res(null);
    }
  });
}
async function save(bytes: Uint8Array) {
  const d = await idb();
  if (!d) return false;
  return new Promise<boolean>((res) => {
    try {
      const t = d.transaction(IDB.store, 'readwrite');
      t.objectStore(IDB.store).put(bytes, IDB.key);
      t.oncomplete = () => res(true);
      t.onerror = () => res(false);
    } catch {
      res(false);
    }
  });
}

export interface LocalServer {
  api(method: string, url: string, token: string, body?: string): RawResponse;
  socket(url: string): WsLike;
  persistent: boolean;
}

let booting: Promise<LocalServer> | null = null;
export function localServer() {
  return (booting ??= boot());
}

async function boot(): Promise<LocalServer> {
  const SQL = await initSqlJs();
  const saved = await loadSaved();
  const sdb = saved ? new SQL.Database(saved) : new SQL.Database();
  let dirty = false;
  let persistent = !!(await idb());
  const flush = async () => {
    if (!dirty) return;
    dirty = false;
    if (!(await save(sdb.export()))) persistent = false;
  };
  setInterval(flush, 1500);
  addEventListener('pagehide', () => void flush());
  addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void flush(); });

  const norm = (p: unknown[]) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v)) as (string | number | null)[];
  const rows = (q: string, p: unknown[]) => {
    const st = sdb.prepare(q);
    try {
      st.bind(norm(p));
      const out: Record<string, any>[] = [];
      while (st.step()) out.push(st.getAsObject());
      return out;
    } finally {
      st.free();
    }
  };
  const driver: SqlDb = {
    exec(q) { sdb.exec(q); dirty = true; },
    prepare(q) {
      return {
        get: (...p) => rows(q, p)[0],
        all: (...p) => rows(q, p),
        run: (...p) => {
          sdb.run(q, norm(p));
          dirty = true;
          const id = sdb.exec('SELECT last_insert_rowid()')[0]?.values[0]?.[0] ?? 0;
          return { lastInsertRowid: Number(id), changes: sdb.getRowsModified() };
        },
      };
    },
  };
  driver.exec('PRAGMA foreign_keys = ON');
  setEnv({ ADMIN_USERNAME: LOCAL_ADMIN.username, ADMIN_PASSWORD: LOCAL_ADMIN.password });
  openDb(driver);
  ensureAdmin();
  seedIfEmpty(); // clearly labelled demo teams/accounts so a game can start immediately
  await flush();

  const hub = new RtHub();
  const lobbies = new LobbyManager();
  lobbies.attach(hub);
  lobbies.restoreScheduled();
  const router = createApi(() => lobbies);

  return {
    get persistent() { return persistent; },
    api: (method, url, token, body) => router.handle({ method, url, authorization: token ? `Bearer ${token}` : undefined, bodyText: body }),
    socket() {
      // loopback "WebSocket": frames are delivered asynchronously, like a real network
      const ws: WsLike = { readyState: 0, onopen: null, onmessage: null, onclose: null, onerror: null, send: () => {}, close: () => {} };
      let open = true;
      const cb = hub.accept({
        send: (t) => { if (open) setTimeout(() => open && ws.onmessage?.({ data: t }), 0); },
        close: () => shut(),
      });
      const shut = () => {
        if (!open) return;
        open = false;
        ws.readyState = 3;
        cb.onClose();
        setTimeout(() => ws.onclose?.(), 0);
      };
      ws.send = (t) => { if (open) queueMicrotask(() => open && cb.onMessage(t)); };
      ws.close = shut;
      setTimeout(() => { ws.readyState = 1; ws.onopen?.(); }, 0);
      return ws;
    },
  };
}
