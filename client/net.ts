import { RtClient } from '../shared/rtclient';

type Socket = RtClient;

export interface Me {
  token: string;
  user?: { id: number; username: string; displayName: string; role: 'member' | 'admin'; canCreatePlayers: boolean; teamId: number | null; coachTeamId: number | null; suspended: boolean; discordId: string | null };
  guest?: { key: string; name: string };
}

let token = localStorage.getItem('mcaa.token') ?? '';
export let me: Me | null = null;
export let socket: Socket | null = null;

export function setSession(m: Me | null) {
  me = m;
  token = m?.token ?? '';
  if (m) localStorage.setItem('mcaa.token', m.token);
  else localStorage.removeItem('mcaa.token');
  if (socket) { socket.disconnect(); socket = null; }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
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
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new RtClient(`${proto}//${location.host}/ws`, token);
  return socket;
}

export function myKey(): string {
  if (!me) return '';
  return me.user ? `u${me.user.id}` : me.guest!.key;
}
