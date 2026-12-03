import Phaser from 'phaser';
import { getSocket } from '../net';
import { h, clear, toast, fmtClock, ordinal } from '../dom';
import { FieldScene } from '../game/scene';
import { GameStore, CAMERA_LABELS, type CameraMode, type Snap } from '../game/store';
import { InputController, keyLabel, type Action } from '../input';
import { play, isMuted, setMuted } from '../audio';
import { renderSummary } from './summary';
import { COACH_PRESETS, QUICK_CALLOUTS, OFFENSE_GAMEPLANS, DEFENSE_GAMEPLANS, FOURTH_DOWN_PHILOSOPHIES, type Gameplan } from '../../shared/constants';
import type { AssignmentMsg, ChatMsg, FieldAthlete, GameStateMsg, LobbyView, PlayMenuMsg, PlayOption } from '../../shared/protocol';

const CAMERA_ORDER: CameraMode[] = ['auto', 'player', 'wide', 'full', 'ball', 'sideline'];

/** In-game view: Phaser field + DOM HUD. Sends only inputs; the server decides everything. */
export class GameView {
  private sock = getSocket();
  private store = new GameStore();
  private phaser: Phaser.Game;
  private input: InputController;
  private el: Record<string, HTMLElement> = {};
  private view: LobbyView;
  private you: any = null;
  private menu: PlayMenuMsg | null = null;
  private menuFilter = 'all';
  private caller: { team: number; name: string; type: string; waiting: boolean } | null = null;
  private gameplan: Gameplan | null = null;
  private sendTimer: number;
  private hudTimer: number;
  private lastSent = '';
  private lastSentAt = 0;
  private finalShown = false;
  private gameplanEndsAt = 0;
  private delayed = 0;
  private chatOpen = false;
  private handlers: Record<string, (...a: any[]) => void>;
  private coachRoster: any[] = [];
  private muted = new Set<string>();

  constructor(private root: HTMLElement, view: LobbyView, private onExit: () => void) {
    this.view = view;
    this.buildDom();
    this.phaser = new Phaser.Game({
      type: Phaser.AUTO,
      parent: this.el.canvas,
      backgroundColor: '#1b1f24',
      pixelArt: true,
      antialias: false,
      scale: { mode: Phaser.Scale.RESIZE, width: window.innerWidth, height: window.innerHeight },
      audio: { noAudio: true },
      banner: false,
    });
    this.phaser.scene.add('field', FieldScene, true, { store: this.store });
    this.input = new InputController((a) => this.onPress(a), (a) => this.onRelease(a));
    this.handlers = {
      'game:state': (s: GameStateMsg) => this.onState(s),
      'game:field': (list: FieldAthlete[]) => {
        this.store.field = new Map(list.map((f) => [f.id, f]));
        this.store.version++;
        if (!list.length) this.store.assign = null;
        this.updateHud();
      },
      'game:snap': (s: Snap) => this.store.pushSnap(s),
      'game:callball': (m: { id: number }) => { this.store.calls.set(m.id, performance.now()); if (m.id !== this.store.myGid) this.sfxCall(); },
      'game:assign': (m: AssignmentMsg) => { this.store.assign = m; this.store.assignShownAt = performance.now(); this.store.targetSel = 1; this.updateHud(); },
      'game:menu': (m: PlayMenuMsg | null) => { this.menu = m; this.menuFilter = 'all'; this.renderMenu(); if (m) play('click'); },
      'game:caller': (c: any) => { this.caller = c; this.updateHud(); },
      'game:event': (e: { text: string; kind: string }) => this.addFeed(e.text, e.kind),
      'game:sound': (name: string) => { play(name); if (name === 'crowd_big') this.store.crowdHype = 3; },
      'game:final': (s: any) => this.showFinal(s),
      'game:delayed': (sec: number) => { this.delayed = sec; this.updateHud(); },
      'coach:msg': (m: { from: string; text: string }) => this.showCaptainMsg(m),
      'coach:sent': (m: { to: string; text: string }) => toast(`Sent to captain ${m.to}: "${m.text}"`),
      'coach:roster': (r: any[]) => { this.coachRoster = r; this.renderCoach(); },
      'team:gameplan': (o: { team: number; gameplan: Gameplan }) => { if (o.team === this.you?.team) { this.gameplan = o.gameplan; this.renderCoach(); this.renderGameplanStage(); } },
      'game:stats': (d: any) => this.showStats(d),
      'chat:muted': (list: string[]) => { this.muted = new Set(list); },
      disconnect: () => { this.el.conn.style.display = 'block'; },
      connect: () => { this.el.conn.style.display = 'none'; },
    };
    for (const [ev, fn] of Object.entries(this.handlers)) this.sock.on(ev, fn);
    this.store.onThrow = (x, y) => this.sock.emit('game:press', { a: 'throw', x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
    this.sendTimer = window.setInterval(() => this.sendInput(), 50);
    this.aimTimer = window.setInterval(() => this.refreshAim(), 50);
    this.hudTimer = window.setInterval(() => this.updateHud(), 250);
  }

  destroy() {
    for (const [ev, fn] of Object.entries(this.handlers)) this.sock.off(ev, fn);
    clearInterval(this.sendTimer);
    clearInterval(this.hudTimer); clearInterval(this.aimTimer); this.store.onThrow = null;
    this.input.destroy();
    this.phaser.destroy(true);
    clear(this.root);
  }

  // ------------------------------------------------------------------ DOM
  private buildDom() {
    const E = this.el;
    E.canvas = h('div', { id: 'game-canvas' });
    E.scorebug = h('div', { class: 'hud scorebug' });
    E.feed = h('div', { class: 'hud feed' });
    E.hint = h('div', { class: 'hud ctrl-hint' });
    E.banner = h('div', { class: 'hud banner', style: 'display:none' });
    E.callpanel = h('div', { class: 'hud callpanel', style: 'display:none' });
    E.side = h('div', { class: 'hud sidepanel', style: 'display:none' });
    E.chatLog = h('div', { class: 'log' });
    const chatInput = h('input', { placeholder: 'Team chat (Enter)… Esc to close', maxlength: 200 }) as HTMLInputElement;
    chatInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && chatInput.value.trim()) { this.sock.emit('chat:send', { channel: 'team', text: chatInput.value }); chatInput.value = ''; }
      if (e.key === 'Escape') { chatInput.blur(); this.toggleChat(false); }
    });
    E.chatInput = chatInput;
    E.chat = h('div', { class: 'hud chatbox', style: 'display:none' }, h('div', { class: 'dim' }, 'Team chat & quick callouts (click a name to mute)'), E.chatLog, chatInput,
      h('div', { class: 'callouts' }, ...QUICK_CALLOUTS.map((c, i) => h('button', { onclick: () => this.sock.emit('chat:callout', i) }, c))));
    E.capmsg = h('div', { class: 'hud captain-msg', style: 'display:none' });
    E.conn = h('div', { class: 'hud banner', style: 'display:none;top:40%;border-color:#f85149' }, 'Connection lost — reconnecting… (the CPU controls your athlete until the next dead ball after you return)');
    const camBtn = h('button', { class: 'small', onclick: () => this.cycleCamera() }, 'Camera');
    E.camBtn = camBtn;
    const muteBtn = h('button', { class: 'small', onclick: () => { setMuted(!isMuted()); muteBtn.textContent = isMuted() ? '🔇' : '🔊'; } }, isMuted() ? '🔇' : '🔊');
    E.topright = h('div', { class: 'hud topright' }, camBtn, muteBtn,
      h('button', { class: 'small', onclick: () => this.sock.emit('game:stats') }, 'Box score'),
      h('button', { class: 'small', onclick: () => this.toggleChat() }, 'Chat'),
      E.endBtn = h('button', { class: 'small', style: 'display:none', onclick: () => { if (confirm('End this game now? The result will reflect only what has been played.')) this.sock.emit('lobby:end'); } }, 'End game'),
      h('button', { class: 'small bad', onclick: () => this.leave() }, 'Leave'));
    E.topleft = h('div', { class: 'hud topleft' });
    E.overlay = h('div', { class: 'overlay', style: 'display:none' });
    const rootEl = h('div', { id: 'game-root' }, E.canvas, E.scorebug, E.feed, E.hint, E.banner, E.callpanel, E.side, E.chat, E.capmsg, E.conn, E.topright, E.topleft, E.overlay);
    if ('ontouchstart' in window || navigator.maxTouchPoints > 0) { rootEl.classList.add('is-touch'); this.store.mobile = Math.min(innerWidth, innerHeight) < 600; rootEl.append(this.buildTouch()); }
    this.root.append(rootEl);
  }

  private touchEls: { btns: Record<string, HTMLButtonElement>; targets: HTMLElement; pad: HTMLElement } | null = null;

  /** Mobile controls: floating joystick (left half), context-labelled action buttons, sprint, QB target row. */
  private buildTouch() {
    const knob = h('div', { class: 'knob' });
    const ring = h('div', { class: 'ring' }, knob);
    const zone = h('div', { class: 'stick-zone' }, ring);
    let sid: number | null = null, cx = 0, cy = 0;
    const R = 65;
    const place = (x: number, y: number) => { ring.style.left = `${x - R}px`; ring.style.top = `${y - R}px`; };
    const move = (e: PointerEvent) => {
      let dx = (e.clientX - cx) / R, dy = (e.clientY - cy) / R;
      const m = Math.hypot(dx, dy);
      if (m > 1) { dx /= m; dy /= m; }
      this.input.touchVec = { x: dx, y: dy };
      knob.style.transform = `translate(${dx * R}px, ${dy * R}px)`;
    };
    zone.addEventListener('pointerdown', (e) => {
      if (sid !== null) return;
      e.preventDefault();
      sid = e.pointerId; zone.setPointerCapture(e.pointerId);
      const r = zone.getBoundingClientRect();
      cx = e.clientX; cy = e.clientY;
      place(cx - r.left, cy - r.top);
      ring.classList.add('on');
      move(e);
    });
    zone.addEventListener('pointermove', (e) => { if (e.pointerId === sid) move(e); });
    const end = (e: PointerEvent) => {
      if (e.pointerId !== sid) return;
      sid = null; this.input.touchVec = null; knob.style.transform = ''; ring.classList.remove('on');
    };
    zone.addEventListener('pointerup', end);
    zone.addEventListener('pointercancel', end);

    const btn = (cls: string, a: Action | 'sprint') => {
      const b = h('button', { class: `tb ${cls}` }) as HTMLButtonElement;
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        b.classList.add('down');
        if (navigator.vibrate) try { navigator.vibrate(12); } catch { /* not allowed */ }
        if (a === 'sprint') { this.input.touchSprint = true; return; }
        if (a === 'adjust') this.input.touchHold = true;
        this.onPress(a);
      });
      const up = () => {
        b.classList.remove('down');
        if (a === 'sprint') { this.input.touchSprint = false; return; }
        if (a === 'adjust') this.input.touchHold = false;
        this.onRelease(a);
      };
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
      b.addEventListener('contextmenu', (e) => e.preventDefault());
      return b;
    };
    const btns = { primary: btn('p', 'primary'), secondary: btn('s', 'secondary'), special: btn('x', 'special'), adjust: btn('a', 'adjust'), sprint: btn('run', 'sprint') };
    btns.sprint.textContent = 'SPRINT';
    const targets = h('div', { class: 'targets' }, ...[1, 2, 3, 4, 5].map((n) => {
      const t = h('button', { class: 'tgt' }, String(n)) as HTMLButtonElement;
      t.addEventListener('pointerdown', (e) => { e.preventDefault(); this.onPress(`t${n}` as Action); });
      return t;
    }));
    const pad = h('div', { class: 'tpad' }, btns.adjust, btns.special, btns.secondary, btns.sprint, btns.primary);
    const mini = h('div', { class: 'tmini' },
      ...([['MY JOB', 'assign'], ['CAM', 'camera'], ['STATS', 'stats']] as [string, Action][]).map(([l, a]) => {
        const b = h('button', null, l);
        b.addEventListener('pointerdown', (e) => { e.preventDefault(); this.onPress(a); });
        b.addEventListener('pointerup', () => this.onRelease(a));
        return b;
      }),
      (() => {
        // full screen hides the browser bars on phones (where the browser allows it)
        const b = h('button', null, '⛶ FULL');
        b.addEventListener('click', () => {
          const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
          try {
            if (document.fullscreenElement) void document.exitFullscreen();
            else if (el.requestFullscreen) el.requestFullscreen().then(() => (screen.orientation as any)?.lock?.('landscape').catch(() => {})).catch(() => {});
            else el.webkitRequestFullscreen?.();
          } catch { /* not allowed here */ }
        });
        return b;
      })());
    this.touchEls = { btns, targets, pad };
    this.setTouch({ primary: '', secondary: '', special: '', adjust: '', targets: false });
    return h('div', { class: 'touch' }, zone, targets, pad, mini,
      h('div', { class: 'rotate-hint' }, 'Turn your phone sideways for the best view'));
  }

  /** Relabels the touch buttons for the current situation; empty label hides a button. */
  private setTouch(c: { primary: string; secondary: string; special: string; adjust: string; targets: boolean }) {
    const t = this.touchEls;
    if (!t) return;
    for (const k of ['primary', 'secondary', 'special', 'adjust'] as const) {
      const b = t.btns[k];
      if (b.textContent !== c[k]) b.textContent = c[k];
      b.style.visibility = c[k] ? 'visible' : 'hidden';
    }
    t.targets.style.display = c.targets ? 'flex' : 'none';
    if (c.targets) [...t.targets.children].forEach((el, i) => el.classList.toggle('sel', i + 1 === this.store.targetSel));
  }


  // ------------------------------------------------------------------ socket views
  onView(v: LobbyView, gameplanEndsAt: number) {
    this.view = v;
    if (gameplanEndsAt) this.gameplanEndsAt = gameplanEndsAt;
    if (v.phase === 'ingame' && !this.store.state && (v.electionEndsAt ?? 0) > Date.now()) this.gameplanEndsAt = v.electionEndsAt!;
    this.renderGameplanStage();
  }

  onYou(y: any) {
    this.you = y;
    this.store.myGid = y.gid;
    this.store.myTeam = y.team;
    this.store.role = y.role;
    this.store.version++;
    this.el.endBtn.style.display = y.isHost ? 'inline-block' : 'none';
    if (y.role === 'coach') { this.sock.emit('coach:roster'); this.el.side.style.display = 'block'; this.renderCoach(); }
    this.renderGameplanStage();
    this.updateHud();
  }

  onChat(m: ChatMsg & { fromKey?: string; callout?: boolean }) {
    if (m.fromKey && this.muted.has(m.fromKey)) return;
    const name = h('b', { style: 'cursor:pointer', title: 'Click to mute/unmute', onclick: () => m.fromKey && this.sock.emit('chat:mute', { key: m.fromKey, muted: !this.muted.has(m.fromKey) }) }, `${m.from}: `);
    const line = h('div', { class: `ch-${m.channel}` }, m.channel === 'system' ? `» ${m.text}` : h('span', null, name, m.callout ? h('i', null, m.text) : m.text));
    this.el.chatLog.append(line);
    while (this.el.chatLog.childElementCount > 80) this.el.chatLog.firstElementChild?.remove();
    this.el.chatLog.scrollTop = this.el.chatLog.scrollHeight;
    if (m.callout || m.channel === 'team') this.addFeed(`${m.from}: ${m.text}`, 'chat');
  }

  private onState(s: GameStateMsg) {
    const prev = this.store.state;
    this.store.state = s;
    if (!prev) this.renderGameplanStage();
    this.renderScorebug(s);
    this.updateHud();
  }

  // ------------------------------------------------------------------ input
  private onPress(a: Action) {
    const st = this.store.state;
    if (a === 'comms') { this.toggleChat(true); return; }
    if (a === 'camera') { this.cycleCamera(); return; }
    if (a === 'stats') { this.sock.emit('game:stats'); return; }
    if (a === 'assign') { this.store.showAssign = true; return; }
    if (this.you?.role !== 'athlete' || !st) return;
    if (a.startsWith('t')) {
      const n = Number(a.slice(1));
      this.store.targetSel = n;
      this.sock.emit('game:press', { a: 'target', n });
      return;
    }
    if (a === 'primary' && this.isReceiverRoute()) { this.sock.emit('game:press', { a: 'call' }); return; }
    if (a === 'primary' || a === 'secondary' || a === 'special' || a === 'adjust') this.sock.emit('game:press', { a });
  }

  private aimTimer = 0;
  private sfxCall() { /* short cue when a teammate calls for the ball */ }

  /** offense skill player running a route while the QB still has the ball: Space / button = call for the ball */
  private isReceiverRoute() {
    const st = this.store.state;
    const f = this.myField();
    if (!st || st.phase !== 'live' || !f || this.you?.role !== 'athlete') return false;
    const b = this.store.snaps[this.store.snaps.length - 1]?.s.b;
    if (!b || b[3] !== 0) return false;
    const carrier = this.store.field.get(b[4]);
    return !!carrier && carrier.slot === 'QB' && carrier.team === f.team && f.id !== carrier.id && f.pos !== 'OL' && this.store.assign?.assignments.find((x) => x.athleteId === f.id)?.kind === 'route';
  }

  /** I'm the QB holding the ball behind the line on a pass play: the field becomes the aiming surface */
  private refreshAim() {
    const st = this.store.state;
    const f = this.myField();
    let can = false;
    if (st && st.phase === 'live' && f && f.slot === 'QB' && this.you?.role === 'athlete') {
      const b = this.store.snaps[this.store.snaps.length - 1]?.s.b;
      const mine = this.store.assign?.assignments.find((x) => x.athleteId === f.id);
      const dir = st.dirs[f.team];
      if (b && b[3] === 0 && b[4] === f.id && mine?.kind === 'pass' && (b[0] / 10 - st.losX) * dir < 0) can = true;
    }
    if (can !== this.store.canAim) {
      this.store.canAim = can;
      this.el.canvas.classList.toggle('aiming', can);
      document.getElementById('game-root')?.classList.toggle('qb-aiming', can);
      this.updateHud();
    }
  }
  private onRelease(a: Action) {
    if (a === 'assign') this.store.showAssign = false;
  }

  private sendInput() {
    if (this.you?.role !== 'athlete') return;
    const st = this.store.state;
    if (!st || (st.phase !== 'presnap' && st.phase !== 'live')) return;
    const r = this.input.read();
    const arr = [Math.round(r.mx * 100) / 100, Math.round(r.my * 100) / 100, r.sprint ? 1 : 0, r.hold ? 1 : 0];
    const key = arr.join(',');
    const now = performance.now();
    if (key === this.lastSent && now - this.lastSentAt < 300) return;
    this.lastSent = key;
    this.lastSentAt = now;
    this.sock.emit('game:input', arr);
  }

  private cycleCamera() {
    const i = CAMERA_ORDER.indexOf(this.store.camera);
    this.store.camera = CAMERA_ORDER[(i + 1) % CAMERA_ORDER.length];
    this.el.camBtn.textContent = CAMERA_LABELS[this.store.camera];
  }

  private toggleChat(open?: boolean) {
    this.chatOpen = open ?? !this.chatOpen;
    this.el.chat.style.display = this.chatOpen ? 'block' : 'none';
    this.input.enabled = !this.chatOpen || document.activeElement !== this.el.chatInput;
    if (this.chatOpen) setTimeout(() => (this.el.chatInput as HTMLInputElement).focus(), 0);
    this.el.chatInput.onfocus = () => (this.input.enabled = false);
    this.el.chatInput.onblur = () => (this.input.enabled = true);
  }

  private leave() {
    const live = this.store.state && this.store.state.phase !== 'final';
    if (live && this.you?.role !== 'spectator' && !confirm('Leave the game? The CPU will control your athlete. You can rejoin from the lobby list.')) return;
    this.sock.emit('lobby:leave');
    this.onExit();
  }

  // ------------------------------------------------------------------ HUD
  private renderScorebug(s: GameStateMsg) {
    const tm = (t: 0 | 1) => {
      const T = s.teams[t];
      const tos = Array.from({ length: 3 }, (_, i) => h('i', { class: i < s.timeouts[t] ? '' : 'used' }));
      return h('div', { class: 'tm', style: `background:${T.primary};color:${T.secondary}` },
        h('span', { class: `poss ${s.possession === t && s.phase !== 'final' ? 'on' : ''}` }),
        h('div', null, h('div', { class: 'ab' }, T.abbr), h('div', { class: 'to' }, ...tos)),
        h('span', { class: 'sc' }, String(s.score[t])));
    };
    const q = s.phase === 'final' ? 'FINAL' : s.phase === 'halftime' ? 'HALFTIME' : s.quarter > 4 ? 'OT' : `${ordinal(s.quarter)} QTR`;
    let dd = '';
    if (s.situation === 'kickoff' || s.situation === 'free_kick') dd = 'KICKOFF';
    else if (s.situation === 'pat') dd = 'PAT / 2-PT';
    else dd = `${ordinal(s.down)} & ${s.distance === 0 ? 'GOAL' : Math.max(1, Math.round(s.distance))}`;
    const showPc = s.phase === 'play_select' || s.phase === 'presnap';
    clear(this.el.scorebug).append(tm(0),
      h('div', { class: 'mid' }, h('div', { class: 'q' }, q), h('div', { class: 'clk' }, s.quarter > 4 ? '--:--' : fmtClock(s.clock))),
      tm(1),
      h('div', { class: 'dd' }, h('div', null, dd), h('div', { class: 'pc' }, s.situation === 'normal' || s.situation === 'ot' ? `Ball on ${s.ballOnLabel}` : ''),
        showPc ? h('div', { class: `pc ${s.playClock <= 5 ? 'low' : ''}` }, `${s.phase === 'play_select' ? 'Play call' : 'Play clock'} :${String(s.playClock).padStart(2, '0')}`) : null));
  }

  private addFeed(text: string, kind: string) {
    const d = h('div', { class: kind }, text);
    this.el.feed.prepend(d);
    while (this.el.feed.childElementCount > 7) this.el.feed.lastElementChild?.remove();
    setTimeout(() => d.remove(), 12000);
  }

  private myField(): FieldAthlete | undefined {
    return this.store.myGid !== null ? this.store.field.get(this.store.myGid) : undefined;
  }

  private updateHud() {
    const st = this.store.state;
    const role = this.you?.role;
    // banner
    const b = this.el.banner;
    let banner: (Node | string)[] | null = null;
    if (this.delayed && role === 'spectator') banner = [`Spectator broadcast is delayed ${this.delayed}s.`];
    if (st && st.phase === 'play_select' && this.caller && this.caller.team === this.you?.team && this.caller.waiting && !this.menu) {
      banner = [h('div', { class: 'big' }, 'Play call'), `${this.caller.name} is choosing the play…`];
    } else if (st && st.phase === 'play_select' && role === 'athlete' && !this.menu) {
      banner = [h('div', { class: 'big' }, 'Huddle'), 'Waiting for play calls…'];
    }
    if (st && (st.phase === 'presnap' || st.phase === 'live') && role === 'athlete' && this.you?.gid !== null && !this.store.myAthleteOnField()) {
      banner = [h('div', { class: 'big' }, 'Sideline'), 'Your unit is not on the field for this play.'];
    }
    if (st && st.phase === 'presnap' && this.store.assign && this.myField() && performance.now() - this.store.assignShownAt < 3500) {
      const mine = this.store.assign.assignments.find((a) => a.athleteId === this.store.myGid);
      banner = [h('div', { class: 'big' }, this.store.assign.playName), mine ? `Your job: ${mine.label || mine.kind}` : ''];
    }
    if (st?.phase === 'halftime') banner = [h('div', { class: 'big' }, 'Halftime'), st.lastResult];
    if (st?.phase === 'coin_toss') banner = [h('div', { class: 'big' }, 'Coin toss'), st.lastResult];
    if (banner) { b.style.display = 'block'; clear(b).append(...banner); } else b.style.display = 'none';

    // contextual controls
    const k = (a: Action) => h('kbd', null, keyLabel(this.input.bindings[a]));
    const hint: (Node | string)[] = [];
    const f = this.myField();
    const snapB = st ? this.store.snaps[this.store.snaps.length - 1]?.s.b : undefined;
    const carrier = snapB && snapB[3] === 0 ? snapB[4] : -1;
    if (role === 'coach') hint.push('Coach: call plays when the menu opens · side panel for gameplan, subs & captain messages · ', k('camera'), 'camera');
    else if (role === 'spectator') hint.push('Spectating · ', k('camera'), 'camera · ', k('stats'), 'box score');
    else if (st && f) {
      const offense = this.store.assign?.side === 'offense' || (this.store.assign?.side === 'special' && st.possession === f.team);
      if (st.phase === 'presnap') {
        if (f.slot === 'QB' && offense) hint.push(k('primary'), 'Snap · ');
        if (this.store.assign?.side === 'special' && this.store.assign.assignments.find((a) => a.athleteId === f.id)?.kind === 'kick') hint.push(k('primary'), 'Start kick · ');
        hint.push('Hold ', k('assign'), 'to see your assignment');
      } else if (st.phase === 'live') {
        const kick = this.store.snaps[this.store.snaps.length - 1]?.s.k;
        if (kick && kick[0] === f.id) hint.push(k('primary'), kick[1] === 1 ? 'Set power' : 'Set accuracy');
        else if (this.store.canAim) hint.push('Click/tap the field where you want the ball (drag to fine-tune, release to throw) · your QB moves in the pocket on his own · ', k('special'), 'throw away');
        else if (carrier === f.id && f.slot === 'QB' && this.store.assign?.assignments.find((a) => a.athleteId === f.id)?.kind === 'carry' && snapB && (snapB[0] / 10 - st.losX) * st.dirs[f.team] < 0) hint.push(k('secondary'), 'hand off / pitch · ', k('adjust'), 'keep it');
        else if (carrier === f.id) hint.push(k('primary'), 'juke · ', k('special'), 'spin · ', k('secondary'), 'truck · hold ', k('adjust'), 'protect ball · ', k('sprint'), 'sprint');
        else if (offense && (f.pos === 'OL' || f.pos === 'TE') && !this.isReceiverRoute()) hint.push(k('primary'), 'punch · ', k('secondary'), 'anchor · ', k('special'), 'pancake');
        else if (this.isReceiverRoute()) hint.push(k('primary'), 'call for the ball · ', k('sprint'), 'sprint · catches are automatic');
        else if (offense) hint.push(k('sprint'), 'sprint · catches are automatic');
        else hint.push(k('primary'), 'tackle/swat · ', k('secondary'), 'dive/INT · ', k('special'), 'hit stick · blocked: ', k('primary'), k('secondary'), 'rush moves');
        if (snapB && snapB[3] === 4) hint.push(' · ', k('adjust'), 'fair catch');
      } else hint.push(k('comms'), 'chat · ', k('camera'), 'camera · ', k('stats'), 'box score');
    } else hint.push(k('comms'), 'chat · ', k('camera'), 'camera · ', k('stats'), 'box score');
    clear(this.el.hint).append(...hint.flat());
    if (this.touchEls) {
      const T = { primary: '', secondary: '', special: '', adjust: '', targets: false };
      if (role === 'athlete' && st && f) {
        const offense = this.store.assign?.side === 'offense' || (this.store.assign?.side === 'special' && st.possession === f.team);
        const kicker = this.store.assign?.side === 'special' && this.store.assign.assignments.find((a) => a.athleteId === f.id)?.kind === 'kick';
        if (st.phase === 'presnap') {
          if (f.slot === 'QB' && offense) T.primary = 'SNAP';
          if (kicker) T.primary = 'KICK';
        } else if (st.phase === 'live') {
          const kick = this.store.snaps[this.store.snaps.length - 1]?.s.k;
          if (kick && kick[0] === f.id) T.primary = kick[1] === 1 ? 'POWER' : 'AIM';
          else if (this.store.canAim) Object.assign(T, { special: 'THROW AWAY' });
          else if (carrier === f.id && f.slot === 'QB' && this.store.assign?.assignments.find((a) => a.athleteId === f.id)?.kind === 'carry' && snapB && (snapB[0] / 10 - st.losX) * st.dirs[f.team] < 0) Object.assign(T, { secondary: 'HAND OFF', adjust: 'KEEP' });
          else if (carrier === f.id) Object.assign(T, { primary: 'JUKE', secondary: 'TRUCK', special: 'SPIN', adjust: 'PROTECT' });
          else if (this.isReceiverRoute()) Object.assign(T, { primary: 'CALL FOR BALL' });
          else if (offense && (f.pos === 'OL' || f.pos === 'TE')) Object.assign(T, { primary: 'PUNCH', secondary: 'ANCHOR', special: 'PANCAKE' });
          else Object.assign(T, { primary: 'TACKLE / SWAT', secondary: 'DIVE / PICK', special: 'HIT STICK' });
          if (snapB && snapB[3] === 4) T.adjust = 'FAIR CATCH';
        }
      }
      this.setTouch(T);
    }

    // top-left: my identity
    const capt = this.you?.captain ? ` · ${this.you.captain === 'C' ? 'Captain' : 'Alt. captain'}` : '';
    const roleTxt = role === 'coach' ? `Coach — ${this.view.teams[this.you.team].abbr}` : role === 'athlete' ? `${f ? `#${f.number} ${f.name} (${f.pos})` : 'Athlete'}${capt}` : 'Spectator';
    clear(this.el.topleft).append(h('span', { class: 'tag c', style: 'font-size:12px;padding:4px 8px' }, roleTxt), st ? h('span', { class: 'tag', style: 'font-size:11px;padding:4px 8px' }, `Calls: ${st.playCallers[0]} | ${st.playCallers[1]}`) : '');
  }

  // ------------------------------------------------------------------ play calling
  private renderMenu() {
    const p = this.el.callpanel;
    const m = this.menu;
    if (!m) { p.style.display = 'none'; return; }
    p.style.display = 'block';
    const formations = [...new Set(m.options.map((o) => o.formation))];
    const countdown = h('span', { class: 'tag c' });
    const tick = () => {
      if (this.menu !== m) return;
      countdown.textContent = `${Math.max(0, Math.ceil((m.deadline - Date.now()) / 1000))}s — CPU picks if time expires`;
      setTimeout(tick, 250);
    };
    tick();
    const filters = h('div', { class: 'tabs' }, ...['all', 'run', 'pass', 'special', ...formations].map((f) => h('button', { class: `small ${this.menuFilter === f ? 'sel' : ''}`, onclick: () => { this.menuFilter = f; this.renderMenu(); } }, f === 'all' ? 'All' : f)));
    const shown = m.options.filter((o) => this.menuFilter === 'all' || o.kind === this.menuFilter || o.formation === this.menuFilter);
    clear(p).append(
      h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, m.side === 'offense' ? (m.isPat ? 'Extra point / 2-point try' : 'Call the offense') : m.side === 'defense' ? 'Call the defense' : m.side === 'kickoff' ? 'Kickoff' : 'Return'), countdown,
        h('span', { class: 'grow' }), m.canTimeout ? h('button', { class: 'small', onclick: () => this.sock.emit('game:timeout') }, 'Timeout') : null,
        m.suggested ? h('button', { class: 'small good', onclick: () => this.sock.emit('game:call', m.suggested) }, 'Use suggestion') : null),
      m.side === 'offense' || m.side === 'defense' ? filters : '',
      h('div', { class: 'plays' }, ...shown.map((o) => this.playCard(o, m))),
      h('div', { class: 'diagram-legend', style: 'margin-top:6px' }, 'Your opponent cannot see your call. Green outline = the CPU coordinator\'s suggestion for this situation.'),
    );
  }

  private playCard(o: PlayOption, m: PlayMenuMsg) {
    const c = h('canvas', { width: 150, height: 70 }) as HTMLCanvasElement;
    if (o.diagram) drawDiagram(c, o, m.side === 'defense');
    return h('div', { class: `play ${o.id === m.suggested ? 'sug' : ''}`, title: o.desc ?? '', onclick: () => this.sock.emit('game:call', o.id) },
      h('div', { class: 'nm' }, o.name), h('div', { class: 'fm' }, `${o.formation} · ${o.kind}`), o.diagram ? c : null, o.desc ? h('div', { class: 'fm' }, o.desc) : null);
  }

  // ------------------------------------------------------------------ coach tools
  private renderCoach() {
    if (this.you?.role !== 'coach') return;
    const p = this.el.side;
    p.style.display = 'block';
    const gp = this.gameplan ?? this.view.gameplans[this.you.team];
    const sel = (opts: readonly string[], cur: string, key: string) => {
      const s = h('select', { onchange: () => this.sock.emit('team:gameplan', { team: this.you.team, gameplan: { [key]: s.value } }) }, ...opts.map((o) => h('option', { value: o, selected: o === cur }, o)));
      return s;
    };
    const custom = h('input', { placeholder: 'Short custom message (80 chars)', maxlength: 80 }) as HTMLInputElement;
    custom.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { this.sock.emit('chat:coach', { text: custom.value }); custom.value = ''; } });
    clear(p).append(
      h('h3', null, 'Gameplan (applies at dead balls)'),
      h('label', null, 'Offense'), sel(OFFENSE_GAMEPLANS, gp.offense, 'offense'),
      h('label', null, 'Defense'), sel(DEFENSE_GAMEPLANS, gp.defense, 'defense'),
      h('label', null, '4th down'), sel(FOURTH_DOWN_PHILOSOPHIES, gp.fourthDown, 'fourthDown'),
      h('h3', { style: 'margin-top:10px' }, 'Message your captain (private)'),
      h('div', { class: 'col' }, ...COACH_PRESETS.map((t, i) => h('button', { class: 'small', onclick: () => this.sock.emit('chat:coach', { preset: i }) }, t))), custom,
      h('h3', { style: 'margin-top:10px' }, 'Substitutions & depth (next play)'),
      this.coachRoster.length ? h('div', null, ...this.coachRoster.map((r, i) => h('div', { class: 'member' },
        h('span', { class: 'nm' }, `${r.name} `, h('span', { class: 'tag' }, r.pos + (r.secondary ? '/' + r.secondary : '')), r.connected ? null : h('span', { class: 'tag off' }, r.human ? 'away' : 'CPU-run')),
        h('button', { class: 'small', disabled: i === 0, onclick: () => { const g = this.coachRoster.map((x) => x.gid); [g[i - 1], g[i]] = [g[i], g[i - 1]]; this.sock.emit('game:depth', g); } }, '▲'),
        h('button', { class: `small ${r.benched ? 'good' : 'bad'}`, onclick: () => this.sock.emit('game:sub', { gid: r.gid, benched: !r.benched }) }, r.benched ? 'Put in' : 'Bench')))) : h('div', { class: 'dim' }, 'No human athletes on your roster — every position is a standardized CPU athlete.'),
      h('div', { class: 'dim', style: 'margin-top:6px' }, 'Coaches cannot pause the game or move athletes.'),
    );
  }

  private showCaptainMsg(m: { from: string; text: string }) {
    play('message');
    const e = this.el.capmsg;
    clear(e).append(h('div', { style: 'font-size:11px;color:#d2a8ff' }, `COACH ${m.from.toUpperCase()} (private to captain)`), m.text);
    e.style.display = 'block';
    clearTimeout((e as any)._t);
    (e as any)._t = setTimeout(() => (e.style.display = 'none'), 7000);
  }

  // ------------------------------------------------------------------ gameplan stage, stats, final
  private renderGameplanStage() {
    const o = this.el.overlay;
    if (this.finalShown) return;
    const inStage = !this.store.state && this.view.phase === 'ingame';
    if (!inStage) { if (o.dataset.kind === 'gameplan') { o.style.display = 'none'; o.dataset.kind = ''; } return; }
    o.style.display = 'flex';
    o.dataset.kind = 'gameplan';
    const team = this.you?.team;
    const caps = (t: number) => this.view.members.filter((m) => m.team === t && m.captain).map((m) => `${m.captain === 'C' ? 'Captain' : 'Alternate'}: ${m.name}`).join(' · ') || 'CPU leadership (no human athletes)';
    const hasCoach = team !== null && team !== undefined && this.view.members.some((m) => m.team === team && m.role === 'coach');
    const authority = this.you && team !== null && team !== undefined && (this.you.role === 'coach' || (!hasCoach && (this.you.captain === 'C' || this.you.captain === 'A')));
    const gp = this.gameplan ?? (team !== null && team !== undefined ? this.view.gameplans[team] : this.view.gameplans[0]);
    const sel = (opts: readonly string[], cur: string, key: string) => {
      const s = h('select', { onchange: () => this.sock.emit('team:gameplan', { team, gameplan: { [key]: s.value } }) }, ...opts.map((x) => h('option', { value: x, selected: x === cur }, x)));
      return s;
    };
    const left = Math.max(0, Math.ceil((this.gameplanEndsAt - Date.now()) / 1000));
    clear(o).append(h('div', { class: 'panel col' },
      h('h1', null, 'Gameplan selection'), h('div', { class: 'tag c' }, `Kickoff in ${left}s`),
      h('div', { class: 'grid2' }, ...[0, 1].map((t) => h('div', null, h('div', { class: 'team-head', style: `background:${this.view.teams[t].primary};color:${this.view.teams[t].secondary}` }, this.view.teams[t].name), h('div', { style: 'margin-top:4px' }, caps(t))))),
      authority ? h('div', { class: 'col' }, h('h3', null, 'Your team gameplan'), h('label', null, 'Offense'), sel(OFFENSE_GAMEPLANS, gp.offense, 'offense'), h('label', null, 'Defense'), sel(DEFENSE_GAMEPLANS, gp.defense, 'defense'), h('label', null, '4th down'), sel(FOURTH_DOWN_PHILOSOPHIES, gp.fourthDown, 'fourthDown'),
        h('div', { class: 'dim' }, 'Gameplans guide CPU play calling and CPU teammates only — never ratings.')) : h('div', { class: 'dim' }, hasCoach ? 'Your coach is choosing the gameplan.' : 'Your captain is choosing the gameplan.'),
      h('div', { class: 'dim' }, 'Controls: WASD move · Shift sprint · QB: click/tap the field to throw (your QB moves in the pocket on his own) · receivers: Space calls for the ball · Space/E/Q/R moves · Tab assignment · C chat · V camera.')));
    if (left > 0) setTimeout(() => this.renderGameplanStage(), 1000);
  }

  private showStats(d: { lines: any[]; team: any[] }) {
    if (this.finalShown) return;
    const o = this.el.overlay;
    const T = this.view.teams;
    const s = this.store.state;
    const row = (l: any) => {
      const x = l.s;
      const parts: string[] = [];
      if (x.passAtt) parts.push(`${x.passCmp}/${x.passAtt} ${x.passYds}y ${x.passTD}TD ${x.passInt}INT`);
      if (x.rushAtt) parts.push(`${x.rushAtt}-${x.rushYds} rush ${x.rushTD}TD`);
      if (x.rec || x.targets) parts.push(`${x.rec}/${x.targets} rec ${x.recYds}y ${x.recTD}TD`);
      if (x.tackles) parts.push(`${x.tackles} tkl`);
      if (x.sacks) parts.push(`${+x.sacks.toFixed(1)} sk`);
      if (x.ints) parts.push(`${x.ints} INT`);
      if (x.pbu) parts.push(`${x.pbu} PBU`);
      if (x.fga || x.xpa) parts.push(`FG ${x.fgm}/${x.fga} XP ${x.xpm}/${x.xpa}`);
      if (x.pancakes) parts.push(`${x.pancakes} pancakes`);
      return h('tr', null, h('td', null, `${l.name} `, h('span', { class: 'tag' }, T[l.team].abbr), l.cpu ? h('span', { class: 'tag' }, 'CPU total') : null), h('td', null, parts.join(' · ') || '—'));
    };
    o.dataset.kind = 'stats';
    o.style.display = 'flex';
    clear(o).append(h('div', { class: 'panel col' },
      h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, 'Box score'), h('span', { class: 'grow' }), h('button', { onclick: () => { o.style.display = 'none'; o.dataset.kind = ''; } }, 'Close')),
      s ? h('div', null, `${T[0].abbr} ${s.score[0]} — ${s.score[1]} ${T[1].abbr}`) : null,
      h('table', { class: 'box' }, h('tr', null, h('th', null, ''), h('th', null, T[0].abbr), h('th', null, T[1].abbr)),
        ...([['Total yards', 'totalYds'], ['Passing', 'passYds'], ['Rushing', 'rushYds'], ['First downs', 'firstDowns'], ['Turnovers', 'turnovers'], ['Plays', 'plays']] as [string, string][]).map(([n, k]) => h('tr', null, h('td', null, n), h('td', null, String(d.team[0][k])), h('td', null, String(d.team[1][k])))),
        h('tr', null, h('td', null, '3rd down'), h('td', null, `${d.team[0].thirdConv}/${d.team[0].thirdAtt}`), h('td', null, `${d.team[1].thirdConv}/${d.team[1].thirdAtt}`)),
        h('tr', null, h('td', null, 'Time of possession'), h('td', null, fmtClock(d.team[0].top)), h('td', null, fmtClock(d.team[1].top)))),
      h('table', null, ...d.lines.filter((l) => !l.cpu).map(row), ...d.lines.filter((l) => l.cpu).map(row))));
  }

  private showFinal(s: any) {
    this.finalShown = true;
    this.el.callpanel.style.display = 'none';
    const o = this.el.overlay;
    o.dataset.kind = 'final';
    o.style.display = 'flex';
    clear(o).append(h('div', { class: 'panel col' }, h('div', { class: 'row' }, h('h1', { style: 'margin:0' }, 'Final'), h('span', { class: 'grow' }),
      h('button', { class: 'primary', onclick: () => { this.sock.emit('lobby:leave'); this.onExit(); } }, 'Back to menu')), renderSummary(s)));
  }
}

/** Small top-down play diagram: offense attacks upward; defense lines up above the LOS. */
function drawDiagram(c: HTMLCanvasElement, o: PlayOption, defense: boolean) {
  const g = c.getContext('2d')!;
  const W = c.width, H = c.height;
  g.fillStyle = '#1e5a2a';
  g.fillRect(0, 0, W, H);
  const los = defense ? H - 14 : 42;
  g.strokeStyle = '#6fa8ff';
  g.lineWidth = 1;
  g.beginPath(); g.moveTo(0, los + 0.5); g.lineTo(W, los + 0.5); g.stroke();
  const sx = (y: number) => W / 2 + y * 3.4;
  const sy = (x: number) => (defense ? los - 3 - x * 2.4 : los + 3 - x * 2.4);
  const d = o.diagram!;
  g.lineWidth = 1.5;
  for (const path of d.paths) {
    g.strokeStyle = defense ? '#ffd34e' : '#ffffff';
    g.beginPath();
    path.forEach(([x, y], i) => (i ? g.lineTo(sx(y), sy(x)) : g.moveTo(sx(y), sy(x))));
    g.stroke();
  }
  for (const [x, y, pos] of d.spots) {
    g.fillStyle = defense ? '#e5534b' : pos === 'QB' ? '#ffd34e' : pos === 'OL' ? '#9aa4b1' : '#ffffff';
    if (defense) { g.font = 'bold 8px monospace'; g.fillText('X', sx(y) - 2.5, sy(x) + 3); }
    else { g.beginPath(); g.arc(sx(y), sy(x), 2.4, 0, Math.PI * 2); g.fill(); }
  }
}
