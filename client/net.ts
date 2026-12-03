import { safeLocal } from './storage';
import { RtClient } from '../shared/rtclient';
import type { LocalServer } from './local/server';

/** true in the in-browser (artifact) edition, where the whole server runs inside this page */
export const LOCAL = __LOCAL__;
let localSrv: LocalServer | null = null;
export async function localReady() {
  if (!LOCAL) return null;
  if (!localSrv) localSrv = await (await import('./local/server')).localServer();
  return localSrv;
}
const store = { get: (k: string) => safeLocal.getItem(k), set: (k: string, v: string) => safeLocal.setItem(k, v), del: (k: string) => safeLocal.removeItem(k) };

type Socket = RtClient;

export interface Me {
  token: string;
  user?: { id: number; username: string; displayName: string; role: 'member' | 'admin'; canCreatePlayers: boolean; teamId: number | null; coachTeamId: number | null; suspended: boolean; discordId: string | null };
  guest?: { key: string; name: string };
}

let token = store.get('mcaa.token') ?? '';
export let me: Me | null = null;
export let socket: Socket | null = null;

export function setSession(m: Me | null) {
  me = m;
  token = m?.token ?? '';
  if (m) store.set('mcaa.token', m.token);
  else store.del('mcaa.token');
  if (socket) { socket.disconnect(); socket = null; }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  if (LOCAL) {
    const srv = (await localReady())!;
    const out = srv.api(opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'), path, token, opts.body !== undefined ? JSON.stringify(opts.body) : undefined);
    const data = (out.headers['Content-Type'] ?? '').includes('json') ? JSON.parse(out.body) : out.body;
    if (out.status >= 400) throw new Error((data as { error?: string })?.error ?? `Request failed (${out.status})`);
    return data as T;
  }
  const res = await fetch('/api' + path, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const ct = res.headers.get('content-type') ?? '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new Error((data as { error?: string })?.error ?? `Request failed (${res.status})`);
  return data as T;
}

export async function download(path: string, filename: string) {
  if (LOCAL) {
    // file downloads are blocked inside the Claude artifact viewer: copy the export to the clipboard instead
    const data = await api(path);
    await navigator.clipboard.writeText(typeof data === 'string' ? data : JSON.stringify(data, null, 2));
    throw new Error(`Downloads are unavailable in the artifact edition — ${filename} was copied to your clipboard instead.`);
  }
  const res = await fetch('/api' + path, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error('Download failed');
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export async function restoreSession(): Promise<Me | null> {
  if (!token) return null;
  try {
    const r = await api('/me');
    me = r.guest ? { token, guest: r.guest } : { token, user: r.user };
    return me;
  } catch {
    setSession(null);
    return null;
  }
}

export function getSocket(): Socket {
  if (socket) return socket;
  if (LOCAL) {
    // loopback connection to the in-page server (localReady() has resolved before any screen needs a socket)
    socket = new RtClient('local', token, () => localSrv!.socket('local'));
    return socket;
  }
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new RtClient(`${proto}//${location.host}/ws`, token);
  return socket;
}

export function myKey(): string {
  if (!me) return '';
  return me.user ? `u${me.user.id}` : me.guest!.key;
}
