/**
 * Browser / Node 22+ client for the realtime layer in server/rt.ts.
 * Socket.IO-like API: on/off/emit, 'connect' / 'disconnect' / 'connect_error' events,
 * automatic reconnection with backoff, buffering of emits while disconnected.
 */
type Handler = (...args: any[]) => void;

/** the subset of the WebSocket API RtClient uses (lets the in-browser edition plug in a loopback socket) */
export interface WsLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((e?: any) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e?: any) => void) | null;
  onerror: ((e?: any) => void) | null;
}

export class RtClient {
  connected = false;
  private ws: WsLike | null = null;
  private handlers = new Map<string, Set<Handler>>();
  private queue: string[] = [];
  private stopped = false;
  private backoff = 500;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private url: string, private token: string, private makeWs: (url: string) => WsLike = (u) => new WebSocket(u) as unknown as WsLike) {
    this.open();
  }

  private open() {
    if (this.stopped) return;
    const ws = this.makeWs(this.url);
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify(['auth', this.token]));
    ws.onmessage = (e) => {
      let msg: unknown;
      try {
        msg = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (!Array.isArray(msg)) return;
      const [ev, data] = msg as [string, unknown];
      if (ev === 'auth:ok') {
        this.connected = true;
        this.backoff = 500;
        const q = this.queue;
        this.queue = [];
        for (const f of q) ws.send(f);
        if (this.pingTimer) clearInterval(this.pingTimer);
        // keep-alive (also keeps the Cloudflare Durable Object's CPU budget fresh)
        this.pingTimer = setInterval(() => { if (ws.readyState === 1) ws.send('["ping"]'); }, 10_000);
        this.fire('connect');
        return;
      }
      if (ev === 'auth:error') {
        this.stopped = true;
        this.fire('connect_error', data);
        return;
      }
      this.fire(ev, data);
    };
    ws.onclose = () => {
      if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }
      const was = this.connected;
      this.connected = false;
      if (this.ws === ws) this.ws = null;
      if (was) this.fire('disconnect');
      if (!this.stopped) {
        setTimeout(() => this.open(), this.backoff);
        this.backoff = Math.min(this.backoff * 2, 5000);
      }
    };
    ws.onerror = () => { /* onclose follows */ };
  }

  private fire(ev: string, data?: unknown) {
    for (const fn of [...(this.handlers.get(ev) ?? [])]) {
      try {
        fn(data);
      } catch (e) {
        console.error(e);
      }
    }
  }

  on(ev: string, fn: Handler) {
    let set = this.handlers.get(ev);
    if (!set) this.handlers.set(ev, (set = new Set()));
    set.add(fn);
    return this;
  }
  off(ev: string, fn: Handler) {
    this.handlers.get(ev)?.delete(fn);
    return this;
  }
  emit(ev: string, data?: unknown) {
    const frame = JSON.stringify([ev, data ?? null]);
    if (this.connected && this.ws && this.ws.readyState === 1) this.ws.send(frame);
    else if (ev !== 'game:input' && this.queue.length < 50) this.queue.push(frame); // stale movement is never replayed
    return this;
  }
  disconnect() {
    this.stopped = true;
    this.connected = false;
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.ws?.close();
    this.ws = null;
  }
  close() {
    this.disconnect();
  }
}
