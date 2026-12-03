import Phaser from 'phaser';
import { FIELD_LENGTH, FIELD_WIDTH, HASH_HIGH, HASH_LOW, GOALPOST_HALF_WIDTH } from '../../shared/constants';
import { ANIM, BALL_STATE, type TeamInfo } from '../../shared/protocol';
import { makeAthleteSheet, makeBall, makeCrowd, skinIndex, luminance, SPR_H, type FrameName } from './sprites';
import type { GameStore } from './store';

export const PX = 16; // pixels per yard
const SPRITE_SCALE = 1.5;
const STANDS = 9; // yards of crowd on each side
const SIDELINE = 4;

interface ASprite {
  body: Phaser.GameObjects.Sprite;
  shadow: Phaser.GameObjects.Ellipse;
  num: Phaser.GameObjects.Text;
  name: Phaser.GameObjects.Text | null;
  team: 0 | 1;
  skin: number;
  lastX: number;
  lastY: number;
}

export class FieldScene extends Phaser.Scene {
  store!: GameStore;
  private sprites = new Map<number, ASprite>();
  private ball!: Phaser.GameObjects.Image;
  private ballShadow!: Phaser.GameObjects.Image;
  private lines!: Phaser.GameObjects.Graphics;
  private overlay!: Phaser.GameObjects.Graphics;
  private endzoneTexts: Phaser.GameObjects.Text[] = [];
  private endzoneG!: Phaser.GameObjects.Graphics;
  private crowd: Phaser.GameObjects.Image[] = [];
  private marker!: Phaser.GameObjects.Triangle;
  private readLabels: Phaser.GameObjects.Text[] = [];
  private teamsKey = '';
  private dirsKey = '';
  private fieldVersion = -1;
  private camX = 60;
  private camY = FIELD_WIDTH / 2;
  private camZoom = 1.2;
  private animClock = 0;
  private meterG!: Phaser.GameObjects.Graphics;

  constructor() {
    super('field');
  }

  init(data: { store: GameStore }) {
    this.store = data.store;
  }

  create() {
    makeBall(this);
    this.cameras.main.setBackgroundColor('#1b1f24');
    this.drawStaticField();
    this.endzoneG = this.add.graphics().setDepth(1);
    this.lines = this.add.graphics().setDepth(2);
    this.overlay = this.add.graphics().setDepth(40);
    this.meterG = this.add.graphics().setDepth(60);
    this.ballShadow = this.add.image(0, 0, 'shadow').setScale(SPRITE_SCALE * 1.2).setDepth(5);
    this.ball = this.add.image(0, 0, 'ball').setScale(SPRITE_SCALE * 1.1).setDepth(50);
    this.marker = this.add.triangle(0, 0, 0, 0, 12, 0, 6, 9, 0xffd34e).setStrokeStyle(2, 0x000000).setDepth(70).setVisible(false);
    for (let i = 1; i <= 5; i++) {
      this.readLabels.push(this.add.text(0, 0, String(i), { fontFamily: 'monospace', fontSize: '13px', fontStyle: 'bold', color: '#000', backgroundColor: '#ffd34e', padding: { x: 3, y: 0 } }).setOrigin(0.5).setDepth(65).setVisible(false));
    }
    this.cameras.main.setRoundPixels(false);
    this.aimG = this.add.graphics().setDepth(80);
    this.callTxt = this.add.text(0, 0, '', {}).setVisible(false);
    // Retro Bowl-style aiming: press where you want the ball to go, drag to adjust, release to throw
    const toYards = (p: Phaser.Input.Pointer) => { const w = this.cameras.main.getWorldPoint(p.x, p.y); return { x: w.x / PX, y: w.y / PX }; };
    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => { if (this.store.canAim) this.store.aim = toYards(p); });
    this.input.on('pointermove', (p: Phaser.Input.Pointer) => { if (this.store.aim && p.isDown) this.store.aim = toYards(p); });
    const release = (p: Phaser.Input.Pointer) => {
      const aim = this.store.aim;
      this.store.aim = null;
      if (!aim || !this.store.canAim) return;
      const end = toYards(p);
      this.store.onThrow?.(end.x, end.y);
    };
    this.input.on('pointerup', release);
    this.input.on('pointerupoutside', release);
  }
  private aimG!: Phaser.GameObjects.Graphics;
  private callTxt!: Phaser.GameObjects.Text;
  private callBubbles = new Map<number, Phaser.GameObjects.Text>();

  /** aim reticle, flight path and throw-range ring for the QB; "!" bubbles for receivers calling for the ball */
  private drawAim(pos: Map<number, { x: number; y: number }>) {
    const g = this.aimG.clear();
    const st = this.store;
    const me = st.myGid !== null ? pos.get(st.myGid) : undefined;
    if (!st.canAim) st.aim = null;
    if (st.canAim && me) {
      const range = st.field.get(st.myGid!)?.range ?? 50;
      g.lineStyle(2, 0xffffff, 0.25).strokeCircle(me.x * PX, me.y * PX, range * PX);
      const a = st.aim;
      if (a) {
        const dx = a.x - me.x, dy = a.y - me.y, d = Math.hypot(dx, dy);
        const reach = Math.min(1, range / Math.max(d, 0.01));
        const ex = me.x + dx * reach, ey = me.y + dy * reach;
        const over = d > range;
        // arcing flight path (dots), higher for longer throws
        const h = 0.6 + Math.min(d, range) * 0.09;
        g.fillStyle(over ? 0xff6b6b : 0xffffff, 0.9);
        for (let i = 1; i < 18; i++) {
          const f = i / 18;
          const x = me.x + (ex - me.x) * f, y = me.y + (ey - me.y) * f - h * 4 * f * (1 - f) * 0.55;
          g.fillCircle(x * PX, y * PX, 2.2);
        }
        // landing reticle (the throw can still scatter around it with accuracy)
        const col = over ? 0xff6b6b : 0xffd34e;
        g.lineStyle(3, col, 1).strokeCircle(a.x * PX, a.y * PX, 12).lineBetween(a.x * PX - 18, a.y * PX, a.x * PX + 18, a.y * PX).lineBetween(a.x * PX, a.y * PX - 18, a.x * PX, a.y * PX + 18);
      }
    }
    const now = performance.now();
    for (const [id, t] of st.calls) {
      let b = this.callBubbles.get(id);
      const p = pos.get(id);
      if (now - t > 1800 || !p) { b?.destroy(); this.callBubbles.delete(id); st.calls.delete(id); continue; }
      if (!b) { b = this.add.text(0, 0, 'OPEN!', { fontFamily: 'monospace', fontSize: '13px', fontStyle: 'bold', color: '#000', backgroundColor: '#7CFC00', padding: { x: 4, y: 1 } }).setOrigin(0.5).setDepth(66); this.callBubbles.set(id, b); }
      b.setPosition(p.x * PX, p.y * PX - SPR_H * SPRITE_SCALE * 1.3 - Math.sin(now / 120) * 2);
    }
  }

  // ---------------------------------------------------------------- static field
  private drawStaticField() {
    const g = this.add.graphics().setDepth(0);
    const W = FIELD_LENGTH * PX;
    const H = FIELD_WIDTH * PX;
    // surroundings
    g.fillStyle(0x2c6e33).fillRect(-SIDELINE * PX - 40, -SIDELINE * PX, W + SIDELINE * 2 * PX + 80, H + SIDELINE * 2 * PX);
    // turf stripes every 5 yards
    for (let x = 10; x < 110; x += 5) {
      g.fillStyle(((x - 10) / 5) % 2 ? 0x2f8a3a : 0x349640).fillRect(x * PX, 0, 5 * PX, H);
    }
    // sideline border
    g.lineStyle(PX * 0.35, 0xffffff).strokeRect(0, 0, W, H);
    // yard lines
    for (let x = 15; x <= 105; x += 5) {
      g.lineStyle(x % 10 === 0 ? 3 : 2, 0xffffff, x === 60 ? 1 : 0.85).lineBetween(x * PX, 0, x * PX, H);
    }
    g.lineStyle(4, 0xffffff).lineBetween(10 * PX, 0, 10 * PX, H).lineBetween(110 * PX, 0, 110 * PX, H);
    // hash marks & sideline ticks
    for (let x = 11; x < 110; x++) {
      if (x % 5 === 0) continue;
      for (const y of [HASH_LOW, HASH_HIGH]) g.lineStyle(2, 0xffffff, 0.8).lineBetween(x * PX, y * PX - 5, x * PX, y * PX + 5);
      g.lineStyle(2, 0xffffff, 0.8).lineBetween(x * PX, 2, x * PX, 12).lineBetween(x * PX, H - 12, x * PX, H - 2);
    }
    // 2-point line
    g.lineStyle(2, 0xffffff).lineBetween(13 * PX, (FIELD_WIDTH / 2 - 0.5) * PX, 13 * PX, (FIELD_WIDTH / 2 + 0.5) * PX).lineBetween(107 * PX, (FIELD_WIDTH / 2 - 0.5) * PX, 107 * PX, (FIELD_WIDTH / 2 + 0.5) * PX);
    // yard numbers
    for (let yl = 10; yl <= 90; yl += 10) {
      const label = String(yl <= 50 ? yl : 100 - yl);
      const x = (10 + yl) * PX;
      // numbers face their own sideline: far side reads upside down from the TV view, near side upright
      this.add.text(x, 12 * PX, label, { fontFamily: 'monospace', fontSize: `${PX * 2.2}px`, fontStyle: 'bold', color: '#ffffff' }).setOrigin(0.5).setAlpha(0.85).setRotation(Math.PI).setDepth(1);
      this.add.text(x, (FIELD_WIDTH - 12) * PX, label, { fontFamily: 'monospace', fontSize: `${PX * 2.2}px`, fontStyle: 'bold', color: '#ffffff' }).setOrigin(0.5).setAlpha(0.85).setDepth(1);
    }
    // goal posts (top-down: crossbar line + uprights)
    for (const gx of [0, FIELD_LENGTH]) {
      const cx = gx * PX;
      const cy = (FIELD_WIDTH / 2) * PX;
      g.lineStyle(4, 0xffe14d).lineBetween(cx, cy - GOALPOST_HALF_WIDTH * PX, cx, cy + GOALPOST_HALF_WIDTH * PX);
      g.fillStyle(0xffe14d).fillCircle(cx, cy - GOALPOST_HALF_WIDTH * PX, 4).fillCircle(cx, cy + GOALPOST_HALF_WIDTH * PX, 4);
    }
  }

  private drawTeamDressing(teams: [TeamInfo, TeamInfo]) {
    const W = FIELD_LENGTH * PX;
    // crowd
    for (const c of this.crowd) c.destroy();
    this.crowd = [];
    const colors = [teams[0].primary, teams[0].secondary, teams[1].primary, teams[0].primary];
    makeCrowd(this, 'crowdTop', Math.round((W + 160) / 2), Math.round((STANDS * PX) / 2), colors, 7);
    makeCrowd(this, 'crowdBot', Math.round((W + 160) / 2), Math.round((STANDS * PX) / 2), [teams[0].primary, teams[1].primary, teams[1].secondary, teams[0].secondary], 13);
    const top = this.add.image(-80, -(SIDELINE + STANDS) * PX, 'crowdTop0').setOrigin(0, 0).setScale(2).setDepth(0);
    const bot = this.add.image(-80, (FIELD_WIDTH + SIDELINE) * PX, 'crowdBot0').setOrigin(0, 0).setScale(2).setDepth(0).setFlipY(true);
    this.crowd.push(top, bot);
    // benches / team areas on the sideline
    const g = this.add.graphics().setDepth(0);
    const c0 = Phaser.Display.Color.HexStringToColor(teams[0].primary).color;
    const c1 = Phaser.Display.Color.HexStringToColor(teams[1].primary).color;
    g.fillStyle(c0, 0.9).fillRect(35 * PX, (FIELD_WIDTH + 1.3) * PX, 50 * PX, 1.6 * PX);
    g.fillStyle(c1, 0.9).fillRect(35 * PX, -2.9 * PX, 50 * PX, 1.6 * PX);
    this.add.text(60 * PX, (FIELD_WIDTH + 2.1) * PX, teams[0].name.toUpperCase(), { fontFamily: 'monospace', fontSize: '14px', fontStyle: 'bold', color: luminance(teams[0].primary) > 0.55 ? '#000' : '#fff' }).setOrigin(0.5).setDepth(0);
    this.add.text(60 * PX, -2.1 * PX, teams[1].name.toUpperCase(), { fontFamily: 'monospace', fontSize: '14px', fontStyle: 'bold', color: luminance(teams[1].primary) > 0.55 ? '#000' : '#fff' }).setOrigin(0.5).setDepth(0);
    // midfield logo (home team)
    const cx = 60 * PX, cy = (FIELD_WIDTH / 2) * PX;
    const home = teams[0];
    if (home.logo) {
      const key = `logo_${home.abbr}_${home.logo.length}`;
      const place = () => this.add.image(cx, cy, key).setDisplaySize(9 * PX, 9 * PX).setAlpha(0.9).setDepth(1);
      if (this.textures.exists(key)) place();
      else { this.textures.once(`addtexture-${key}`, place); this.textures.addBase64(key, home.logo); }
    } else {
      const lg = this.add.graphics().setDepth(1);
      lg.fillStyle(c0, 0.85).fillCircle(cx, cy, 4.3 * PX);
      lg.lineStyle(4, Phaser.Display.Color.HexStringToColor(home.secondary).color).strokeCircle(cx, cy, 4.3 * PX);
      this.add.text(cx, cy, home.abbr, { fontFamily: 'monospace', fontSize: `${PX * 2.4}px`, fontStyle: 'bold', color: home.secondary, stroke: '#000', strokeThickness: 4 }).setOrigin(0.5).setDepth(1);
    }
    makeAthleteSheet(this, 'team0', 0, teams[0].primary, teams[0].secondary);
    makeAthleteSheet(this, 'team1', 1, teams[1].primary, teams[1].secondary);
    for (const s of this.sprites.values()) s.body.setTexture(`team${s.team}`, `${s.skin}_stand`);
  }

  private drawEndzones(teams: [TeamInfo, TeamInfo], dirs: [number, number]) {
    const g = this.endzoneG.clear();
    for (const t of this.endzoneTexts) t.destroy();
    this.endzoneTexts = [];
    const H = FIELD_WIDTH * PX;
    for (const t of [0, 1] as const) {
      // a team defends the end zone behind it: dirs +1 => left end zone (x 0..10)
      const left = dirs[t] > 0;
      const x0 = left ? 0 : 110 * PX;
      const col = Phaser.Display.Color.HexStringToColor(teams[t].primary).color;
      g.fillStyle(col, 1).fillRect(x0 + 2, 2, 10 * PX - 4, H - 4);
      g.lineStyle(3, 0xffffff).strokeRect(x0, 0, 10 * PX, H);
      const txt = this.add.text(x0 + 5 * PX, H / 2, teams[t].name.toUpperCase(), {
        fontFamily: 'monospace', fontSize: `${PX * 2.6}px`, fontStyle: 'bold', color: teams[t].secondary, stroke: '#000', strokeThickness: 6,
      }).setOrigin(0.5).setRotation(left ? -Math.PI / 2 : Math.PI / 2).setDepth(1);
      const maxLen = H - 2 * PX;
      if (txt.width > maxLen) txt.setScale(maxLen / txt.width);
      this.endzoneTexts.push(txt);
    }
  }

  // ---------------------------------------------------------------- athletes
  private syncField() {
    const st = this.store;
    for (const [id, s] of this.sprites) {
      if (!st.field.has(id)) {
        s.body.destroy(); s.shadow.destroy(); s.num.destroy(); s.name?.destroy();
        this.sprites.delete(id);
      }
    }
    for (const fa of st.field.values()) {
      let s = this.sprites.get(fa.id);
      if (s && s.team !== fa.team) { s.body.destroy(); s.shadow.destroy(); s.num.destroy(); s.name?.destroy(); s = undefined; this.sprites.delete(fa.id); }
      if (!s) {
        const body = this.add.sprite(0, 0, `team${fa.team}`, `${fa.skin ?? skinIndex(fa.id)}_stand`).setScale(SPRITE_SCALE).setOrigin(0.5, 0.85).setDepth(10);
        const shadow = this.add.ellipse(0, 0, 18, 7, 0x000000, 0.3).setDepth(4);
        const num = this.add.text(0, 0, '', { fontFamily: 'monospace', fontSize: '11px', fontStyle: 'bold', color: '#fff', stroke: '#000', strokeThickness: 3 }).setOrigin(0.5, 0).setDepth(30);
        s = { body, shadow, num, name: null, team: fa.team, skin: fa.skin ?? skinIndex(fa.id), lastX: NaN, lastY: NaN };
        this.sprites.set(fa.id, s);
      }
      s.skin = fa.skin ?? skinIndex(fa.id);
      const mine = fa.id === st.myGid;
      s.num.setText(`${fa.number}${fa.captain ? ` ${fa.captain}` : ''}`).setColor(mine ? '#ffd34e' : fa.human ? '#ffffff' : '#d0d0d0');
      if (fa.human) {
        if (!s.name) s.name = this.add.text(0, 0, '', { fontFamily: 'monospace', fontSize: '10px', color: '#fff', stroke: '#000', strokeThickness: 3 }).setOrigin(0.5, 1).setDepth(31);
        s.name.setText(fa.name);
      } else if (s.name) { s.name.destroy(); s.name = null; }
      s.lastX = NaN;
    }
  }

  private frameFor(anim: number, moving: boolean, t: number): { f: FrameName; rot: number } {
    switch (anim) {
      case ANIM.throw: return { f: 'throw', rot: 0 };
      case ANIM.dive: return { f: 'catch', rot: 70 };
      case ANIM.down: return { f: 'stand', rot: 90 };
      case ANIM.block: return { f: 'block', rot: 0 };
      case ANIM.catch: return { f: 'catch', rot: 0 };
      case ANIM.celebrate: return { f: Math.floor(t * 4) % 2 ? 'celebrate' : 'stand', rot: 0 };
      case ANIM.kick: return { f: 'kick', rot: 0 };
      case ANIM.juke: return { f: 'run2', rot: -12 };
      case ANIM.spin: return { f: Math.floor(t * 12) % 2 ? 'run1' : 'run2', rot: (t * 900) % 360 };
      case ANIM.run: return { f: moving ? (Math.floor(t * 9) % 2 ? 'run1' : 'run2') : 'stand', rot: 0 };
      default: return { f: moving ? (Math.floor(t * 9) % 2 ? 'run1' : 'run2') : 'stand', rot: 0 };
    }
  }

  // ---------------------------------------------------------------- frame update
  update(_time: number, deltaMs: number) {
    const st = this.store;
    const dt = deltaMs / 1000;
    this.animClock += dt;
    const s = st.state;
    if (s) {
      const tk = s.teams.map((t) => t.name + t.primary + t.secondary + (t.logo?.length ?? 0)).join('|');
      if (tk !== this.teamsKey) { this.teamsKey = tk; this.drawTeamDressing(s.teams); this.dirsKey = ''; this.fieldVersion = -1; }
      const dk = s.dirs.join(',');
      if (dk !== this.dirsKey) { this.dirsKey = dk; this.drawEndzones(s.teams, s.dirs); }
    }
    if (!this.textures.exists('team0')) return;
    if (st.version !== this.fieldVersion) { this.fieldVersion = st.version; this.syncField(); }

    // crowd animation
    st.crowdHype = Math.max(0, st.crowdHype - dt);
    const crowdFrame = st.crowdHype > 0 ? Math.floor(this.animClock * 8) % 2 : Math.floor(this.animClock * 1.3) % 2;
    if (this.crowd.length === 2) { this.crowd[0].setTexture(`crowdTop${crowdFrame}`); this.crowd[1].setTexture(`crowdBot${crowdFrame}`); }

    const smp = st.sample();
    const pos = new Map<number, { x: number; y: number; anim: number; facing: number }>();
    if (smp) {
      const amap = new Map(smp.a.p.map((p) => [p[0], p]));
      for (const pb of smp.b.p) {
        const pa = amap.get(pb[0]);
        let x = pb[1] / 10, y = pb[2] / 10;
        if (pa && Math.hypot(pa[1] - pb[1], pa[2] - pb[2]) < 50) { x = (pa[1] + (pb[1] - pa[1]) * smp.f) / 10; y = (pa[2] + (pb[2] - pa[2]) * smp.f) / 10; }
        pos.set(pb[0], { x, y, anim: pb[3], facing: pb[4] });
      }
    }
    for (const [id, sp] of this.sprites) {
      const p = pos.get(id);
      if (!p) { sp.body.setVisible(false); sp.shadow.setVisible(false); sp.num.setVisible(false); sp.name?.setVisible(false); continue; }
      const moving = !Number.isNaN(sp.lastX) && Math.hypot(p.x - sp.lastX, p.y - sp.lastY) > 0.01;
      sp.lastX = p.x; sp.lastY = p.y;
      const { f, rot } = this.frameFor(p.anim, moving, this.animClock + id * 0.13);
      const px = p.x * PX, py = p.y * PX;
      sp.body.setVisible(true).setPosition(px, py).setFrame(`${sp.skin}_${f}`).setFlipX(p.facing < 0).setAngle(p.facing < 0 ? -rot : rot).setDepth(10 + p.y * 0.1);
      sp.shadow.setVisible(true).setPosition(px, py + 1);
      sp.num.setVisible(true).setPosition(px, py + 3);
      sp.name?.setVisible(true).setPosition(px, py - SPR_H * SPRITE_SCALE * 0.9);
    }

    // ball
    if (smp) {
      const ba = smp.a.b, bb = smp.b.b;
      const f = Math.hypot(ba[0] - bb[0], ba[1] - bb[1]) < 80 ? smp.f : 1;
      let bx = (ba[0] + (bb[0] - ba[0]) * f) / 10, by = (ba[1] + (bb[1] - ba[1]) * f) / 10;
      const bz = (ba[2] + (bb[2] - ba[2]) * f) / 10;
      const state = bb[3];
      const carrier = bb[4];
      const cp = carrier >= 0 ? pos.get(carrier) : undefined;
      if (state === BALL_STATE.held && cp) { bx = cp.x + 0.25 * cp.facing; by = cp.y - 0.4; }
      const visible = smp.b.p.length > 0 || state !== BALL_STATE.dead;
      this.ball.setVisible(visible).setPosition(bx * PX, (by - bz * 0.55) * PX).setDepth(state === BALL_STATE.held ? 10 + by * 0.1 + 0.05 : 50);
      if (state === BALL_STATE.air || state === BALL_STATE.kick) this.ball.setRotation(this.animClock * 14);
      else if (state === BALL_STATE.loose) this.ball.setRotation(this.animClock * 6);
      else this.ball.setRotation(0);
      this.ballShadow.setVisible(visible && state !== BALL_STATE.held).setPosition(bx * PX, by * PX + 2).setScale(SPRITE_SCALE * Math.max(0.5, 1.2 - bz * 0.05));
      this.updateCamera(dt, pos, { x: bx, y: by });
    } else this.updateCamera(dt, pos, { x: s?.losX ?? 60, y: FIELD_WIDTH / 2 });

    this.drawLines();
    this.drawOverlay(pos);
    this.drawAim(pos);
    this.drawMeter(smp?.latest.k, pos);
  }

  private drawLines() {
    const g = this.lines.clear();
    const s = this.store.state;
    if (!s || s.phase === 'final' || s.phase === 'halftime' || s.situation === 'kickoff' || s.situation === 'free_kick') return;
    const H = FIELD_WIDTH * PX;
    g.lineStyle(4, 0x2f6bff, 0.95).lineBetween(s.losX * PX, 0, s.losX * PX, H);
    if (s.situation !== 'pat' && s.distance > 0) g.lineStyle(4, 0xffe600, 0.95).lineBetween(s.firstDownX * PX, 0, s.firstDownX * PX, H);
  }

  private drawOverlay(pos: Map<number, { x: number; y: number }>) {
    const g = this.overlay.clear();
    const st = this.store;
    const s = st.state;
    // controlled-athlete indicator
    const me = st.myGid !== null ? pos.get(st.myGid) : undefined;
    if (me) {
      const bob = Math.sin(this.animClock * 6) * 3;
      this.marker.setVisible(true).setPosition(me.x * PX, me.y * PX - SPR_H * SPRITE_SCALE * 1.25 + bob);
      g.lineStyle(2, 0xffd34e, 0.9).strokeEllipse(me.x * PX, me.y * PX + 1, 26, 11);
    } else this.marker.setVisible(false);

    // (receiver read numbers were removed: passes are aimed at a spot on the field)
    for (const l of this.readLabels) l.setVisible(false);

    // assignment overlay: auto-shown briefly before the snap, or while Tab is held. Coaches see every assignment.
    const a = st.assign;
    if (!a || !s || (s.phase !== 'presnap' && s.phase !== 'live')) return;
    const auto = s.phase === 'presnap' && performance.now() - st.assignShownAt < 3500;
    if (!st.showAssign && !auto) return;
    const list = st.role === 'coach' ? a.assignments : a.assignments.filter((x) => x.athleteId === st.myGid);
    for (const asg of list) {
      const p = pos.get(asg.athleteId);
      if (!p) continue;
      const col = asg.athleteId === st.myGid ? 0xffd34e : 0xffffff;
      if (asg.path && asg.path.length > 1) {
        g.lineStyle(3, col, 0.85);
        g.beginPath();
        g.moveTo(asg.path[0][0] * PX, asg.path[0][1] * PX);
        for (const [x, y] of asg.path.slice(1)) g.lineTo(x * PX, y * PX);
        g.strokePath();
        const [lx, ly] = asg.path[asg.path.length - 1];
        g.fillStyle(col, 0.9).fillCircle(lx * PX, ly * PX, 4);
      }
      if (asg.kind === 'man' && asg.targetId !== undefined) {
        const tp = pos.get(asg.targetId);
        if (tp) g.lineStyle(2, 0xff6666, 0.8).lineBetween(p.x * PX, p.y * PX, tp.x * PX, tp.y * PX);
      }
      if (asg.kind === 'zone' && asg.zone) {
        g.fillStyle(0x58a6ff, 0.18).fillEllipse(asg.zone[0] * PX, asg.zone[1] * PX, 9 * PX, 7 * PX);
        g.lineStyle(2, 0x58a6ff, 0.7).strokeEllipse(asg.zone[0] * PX, asg.zone[1] * PX, 9 * PX, 7 * PX);
        g.lineStyle(1, 0x58a6ff, 0.6).lineBetween(p.x * PX, p.y * PX, asg.zone[0] * PX, asg.zone[1] * PX);
      }
      if (asg.kind === 'rush' || asg.kind === 'blitz') {
        const d = s.dirs[a.team];
        g.lineStyle(3, 0xff4444, 0.8).lineBetween(p.x * PX, p.y * PX, (p.x + d * 4) * PX, p.y * PX);
      }
    }
  }

  private drawMeter(k: [number, number, number, number] | undefined, pos: Map<number, { x: number; y: number }>) {
    const g = this.meterG.clear();
    if (!k) return;
    const p = pos.get(k[0]);
    if (!p) return;
    const x = p.x * PX - 40, y = p.y * PX + 26;
    g.fillStyle(0x000000, 0.8).fillRect(x - 3, y - 3, 86, 22);
    g.fillStyle(0x333333).fillRect(x, y, 80, 7);
    const power = Math.max(0, Math.min(1, k[2]));
    g.fillStyle(power > 0.9 ? 0xff3b30 : 0x3fb950).fillRect(x, y, 80 * power, 7);
    g.fillStyle(0x333333).fillRect(x, y + 10, 80, 6);
    g.fillStyle(0xffffff).fillRect(x + 38, y + 9, 4, 8);
    if (k[1] === 2) {
      const acc = Math.max(-1, Math.min(1, k[3]));
      g.fillStyle(0xffd34e).fillRect(x + 40 + acc * 38 - 2, y + 9, 4, 8);
    }
  }

  private updateCamera(dt: number, pos: Map<number, { x: number; y: number }>, ball: { x: number; y: number }) {
    const st = this.store;
    const cam = this.cameras.main;
    const vw = cam.width, vh = cam.height;
    const fullZoom = Math.min(vw / ((FIELD_LENGTH + 4) * PX), vh / ((FIELD_WIDTH + 10) * PX));
    // on phones show ~30% fewer yards so athletes are larger and easier to follow
    const yardsZoom = (yards: number) => vw / (yards * (st.mobile ? 0.7 : 1) * PX);
    let mode = st.camera;
    const me = st.myGid !== null ? pos.get(st.myGid) : undefined;
    const field = st.myGid !== null ? st.field.get(st.myGid) : undefined;
    if (mode === 'auto') {
      if (st.role === 'coach') mode = 'full';
      else if (st.role === 'spectator') mode = 'ball';
      else if (pos.size === 0) mode = 'ball';
      else if (!me) mode = 'sideline';
      else if (field?.slot === 'QB' || field?.pos === 'QB') mode = 'wide';
      else mode = 'player';
    }
    let tx = ball.x, ty = ball.y, tz = yardsZoom(48);
    switch (mode) {
      case 'player':
        if (me) { tx = me.x * 0.75 + ball.x * 0.25; ty = me.y * 0.8 + ball.y * 0.2; }
        tz = yardsZoom(38);
        break;
      case 'wide':
        if (me) { tx = me.x * 0.5 + ball.x * 0.5; ty = me.y * 0.5 + ball.y * 0.5; }
        tz = yardsZoom(58);
        break;
      case 'full':
        tx = FIELD_LENGTH / 2; ty = FIELD_WIDTH / 2; tz = fullZoom;
        break;
      case 'ball':
        tz = yardsZoom(50);
        break;
      case 'sideline':
        ty = FIELD_WIDTH * 0.78; tz = yardsZoom(60);
        break;
    }
    tz = Math.max(tz, fullZoom * 0.95);
    // frame-rate independent exponential smoothing (no jitter on uneven mobile frame times)
    const k = 1 - Math.exp(-dt * 5);
    this.camX += (tx - this.camX) * k;
    this.camY += (ty - this.camY) * k;
    this.camZoom += (tz - this.camZoom) * (1 - Math.exp(-dt * 3));
    cam.setZoom(this.camZoom);
    cam.centerOn(this.camX * PX, this.camY * PX);
  }
}
