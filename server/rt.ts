/**
 * Minimal realtime layer over plain WebSockets (rooms + named events), used instead of Socket.IO so the
 * same server code runs on Node (ws) and inside a Cloudflare Durable Object.
 *
 * Wire protocol: every frame is JSON `[event, data]`.
 *   client → server: first frame must be ["auth", token]; ["ping"] keep-alives are ignored.
 *   server → client: ["auth:ok", {}] or ["auth:error", message], then events.
 */

export interface RtConn {
  send(text: string): void;
  close(code?: number, reason?: string): void;
}

export type RtIdentity = Record<string, unknown>;
type Handler = (...args: any[]) => void;

const MAX_FRAME = 64 * 1024;
let counter = 0;
const newId = () => `s${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export class RtSocket {
  readonly id = newId();
  data: Record<string, any> = {};
  readonly rooms = new Set<string>();
  private handlers = new Map<string, Handler[]>();
  closed = false;

  constructor(private hub: RtHub, private conn: RtConn) {}

  on(ev: string, fn: Handler) {
    const list = this.handlers.get(ev) ?? [];
    list.push(fn);
    this.handlers.set(ev, list);
    return this;
  }
  emit(ev: string, data?: unknown) {
    this.sendRaw(JSON.stringify([ev, data ?? null]));
  }
  sendRaw(text: string) {
    if (this.closed) return;
    try {
      this.conn.send(text);
    } catch {
      /* connection already gone; close event will clean up */
    }
  }
  join(room: string) {
    this.hub.joinRoom(this, room);
  }
  leave(room: string) {
    this.hub.leaveRoom(this, room);
  }
  disconnect() {
    try {
      this.conn.close(1000, 'bye');
    } catch {
      /* ignore */
    }
    this.hub.handleClose(this);
  }
  dispatch(ev: string, data: unknown) {
    for (const fn of this.handlers.get(ev) ?? []) {
      try {
        fn(data === null ? undefined : data);
      } catch (e) {
        console.error(`[rt] handler error for ${ev}`, e);
      }
    }
  }
}

export class RtHub {
  readonly sockets = new Map<string, RtSocket>();
  private rooms = new Map<string, Set<RtSocket>>();
  /** resolves an auth token to identity data stored on socket.data (null = reject) */
  authenticate: (token: string) => RtIdentity | null = () => null;
  onConnection: (sock: RtSocket) => void = () => {};

  to(room: string) {
    return {
      emit: (ev: string, data?: unknown) => {
        const target = this.sockets.get(room);
        const members: Iterable<RtSocket> | undefined = target ? [target] : this.rooms.get(room);
        if (!members) return;
        const text = JSON.stringify([ev, data ?? null]);
        for (const s of members) s.sendRaw(text);
      },
    };
  }

  joinRoom(s: RtSocket, room: string) {
    let set = this.rooms.get(room);
    if (!set) this.rooms.set(room, (set = new Set()));
    set.add(s);
    s.rooms.add(room);
  }
  leaveRoom(s: RtSocket, room: string) {
    const set = this.rooms.get(room);
    if (set) {
      set.delete(s);
      if (!set.size) this.rooms.delete(room);
    }
    s.rooms.delete(room);
  }

  /** Wire up a freshly opened transport. Returns callbacks the transport must invoke. */
  accept(conn: RtConn) {
    const sock = new RtSocket(this, conn);
    let authed = false;
    const authTimer = setTimeout(() => { if (!authed) { try { conn.close(4001, 'auth timeout'); } catch { /* ignore */ } } }, 10_000);
    return {
      onMessage: (raw: string | ArrayBuffer) => {
        if (typeof raw !== 'string' || raw.length > MAX_FRAME) return;
        let msg: unknown;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        if (!Array.isArray(msg) || typeof msg[0] !== 'string') return;
        const [ev, data] = msg as [string, unknown];
        if (!authed) {
          if (ev !== 'auth') return;
          const ident = this.authenticate(String(data ?? ''));
          if (!ident) {
            sock.emit('auth:error', 'Session expired — please log in again.');
            clearTimeout(authTimer);
            try { conn.close(4003, 'unauthorized'); } catch { /* ignore */ }
            return;
          }
          authed = true;
          clearTimeout(authTimer);
          Object.assign(sock.data, ident);
          this.sockets.set(sock.id, sock);
          sock.emit('auth:ok', {});
          this.onConnection(sock);
          return;
        }
        if (ev === 'ping' || ev === 'auth') return;
        sock.dispatch(ev, data);
      },
      onClose: () => {
        clearTimeout(authTimer);
        this.handleClose(sock);
      },
    };
  }

  handleClose(sock: RtSocket) {
    if (sock.closed) return;
    sock.closed = true;
    for (const r of [...sock.rooms]) this.leaveRoom(sock, r);
    const was = this.sockets.delete(sock.id);
    if (was) sock.dispatch('disconnect', null);
  }
}
