import type Phaser from 'phaser';

/** Programmatic 16-bit style athlete sprites. Palette letters:
 *  H helmet, M facemask, S skin, J jersey, N number/trim, P pants, K socks, B shoes, '.' transparent */
const UPPER = [
  '......HHHH......',
  '.....HHHHHH.....',
  '.....HHHHHSM....',
  '.....HHHHSSM....',
  '......HHHSS.....',
  '.....NJJJJN.....',
  '....JJJJJJJJ....',
  '....JJJNNJJJ....',
  '....SJJNNJJS....',
  '.....JJJJJJ.....',
  '.....PPPPPP.....',
  '.....PPPPPP.....',
];
const LEGS: Record<string, string[]> = {
  stand: ['.....PP..PP.....', '.....PP..PP.....', '.....KK..KK.....', '.....KK..KK.....', '.....BB..BBB....', '................'],
  run1: ['....PP....PP....', '...PP......PP...', '...KK......KK...', '..KK........KB..', '.BB.............', '................'],
  run2: ['.....PPPPP......', '......PPP.......', '......KK.K......', '.....KK..KK.....', '.....BB...BB....', '................'],
  kick: ['.....PP...PPP...', '.....PP.....KKB.', '.....KK.........', '.....KK.........', '.....BB.........', '................'],
};
type Overlay = [number, number, string][];
const ARMS: Record<string, Overlay> = {
  none: [],
  throw: [[4, 8, 'J'], [3, 5, 'J'], [3, 4, 'J'], [3, 3, 'S'], [3, 2, 'S']],
  block: [[11, 8, 'J'], [12, 7, 'J'], [13, 7, 'S'], [12, 6, 'J'], [13, 6, 'S']],
  catch: [[11, 8, 'J'], [11, 5, 'J'], [12, 4, 'J'], [12, 3, 'S'], [13, 3, 'S']],
  celebrate: [[4, 8, 'J'], [11, 8, 'J'], [4, 5, 'J'], [3, 4, 'J'], [3, 3, 'S'], [3, 2, 'S'], [11, 5, 'J'], [12, 4, 'J'], [12, 3, 'S'], [12, 2, 'S']],
};

export const FRAMES = ['stand', 'run1', 'run2', 'throw', 'block', 'catch', 'celebrate', 'kick'] as const;
export type FrameName = (typeof FRAMES)[number];
const FRAME_DEF: Record<FrameName, { legs: string; arms: string }> = {
  stand: { legs: 'stand', arms: 'none' },
  run1: { legs: 'run1', arms: 'none' },
  run2: { legs: 'run2', arms: 'none' },
  throw: { legs: 'stand', arms: 'throw' },
  block: { legs: 'run2', arms: 'block' },
  catch: { legs: 'run1', arms: 'catch' },
  celebrate: { legs: 'stand', arms: 'celebrate' },
  kick: { legs: 'kick', arms: 'none' },
};

export const SPR_W = 16;
export const SPR_H = 18;

export interface Uniform {
  helmet: string;
  jersey: string;
  trim: string;
  pants: string;
  socks: string;
  skin: string;
}

function shade(hex: string, f: number) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.max(0, Math.min(255, Math.round(((n >> 16) & 255) * f)));
  const g = Math.max(0, Math.min(255, Math.round(((n >> 8) & 255) * f)));
  const b = Math.max(0, Math.min(255, Math.round((n & 255) * f)));
  return `rgb(${r},${g},${b})`;
}

export function luminance(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}

/** Home team wears primary jerseys; away team wears its secondary (usually light) jerseys. */
export function uniformFor(team: 0 | 1, primary: string, secondary: string, skin: string): Uniform {
  if (team === 0) return { helmet: primary, jersey: primary, trim: secondary, pants: secondary, socks: primary, skin };
  return { helmet: primary, jersey: secondary, trim: primary, pants: luminance(secondary) > 0.5 ? secondary : primary, socks: primary, skin };
}

const SKINS = ['#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#ffdbac'];

/** Draws every frame for a uniform into one spritesheet texture (frames laid out horizontally, plus skin variants vertically). */
export function makeAthleteSheet(scene: Phaser.Scene, key: string, team: 0 | 1, primary: string, secondary: string) {
  if (scene.textures.exists(key)) scene.textures.remove(key);
  const cols = FRAMES.length;
  const tex = scene.textures.createCanvas(key, SPR_W * cols, SPR_H * SKINS.length)!;
  const ctx = tex.getContext();
  SKINS.forEach((skin, row) => {
    const u = uniformFor(team, primary, secondary, skin);
    const pal: Record<string, string> = { H: u.helmet, M: '#9e9e9e', S: u.skin, J: u.jersey, N: u.trim, P: u.pants, K: u.socks, B: '#111111' };
    FRAMES.forEach((f, col) => {
      const def = FRAME_DEF[f];
      const grid = [...UPPER, ...LEGS[def.legs]].map((r) => r.split(''));
      for (const [x, y, c] of ARMS[def.arms]) if (grid[y]) grid[y][x] = c;
      const ox = col * SPR_W;
      const oy = row * SPR_H;
      // dark outline pass
      ctx.fillStyle = 'rgba(0,0,0,0.85)';
      for (let y = 0; y < grid.length; y++) for (let x = 0; x < SPR_W; x++) {
        if (grid[y][x] !== '.') continue;
        const n = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => grid[y + dy]?.[x + dx] && grid[y + dy][x + dx] !== '.');
        if (n) ctx.fillRect(ox + x, oy + y, 1, 1);
      }
      for (let y = 0; y < grid.length; y++) for (let x = 0; x < SPR_W; x++) {
        const c = grid[y][x];
        if (c === '.') continue;
        ctx.fillStyle = pal[c];
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
      // helmet highlight + jersey shading for a bit of depth
      ctx.fillStyle = shade(u.helmet, 1.35);
      ctx.fillRect(ox + 7, oy + 1, 2, 1);
      ctx.fillStyle = shade(u.jersey, 0.75);
      ctx.fillRect(ox + 5, oy + 9, 6, 1);
    });
  });
  // individual frames: name `${skin}_${frame}`
  SKINS.forEach((_, row) => FRAMES.forEach((f, col) => tex.add(`${row}_${f}`, 0, col * SPR_W, row * SPR_H, SPR_W, SPR_H)));
  tex.refresh();
}

export function skinIndex(id: number) {
  return (id * 7 + 3) % SKINS.length;
}

/** Football with laces. */
export function makeBall(scene: Phaser.Scene) {
  if (scene.textures.exists('ball')) return;
  const t = scene.textures.createCanvas('ball', 8, 5)!;
  const c = t.getContext();
  const px = (x: number, y: number, col: string) => { c.fillStyle = col; c.fillRect(x, y, 1, 1); };
  const shape = ['..XXXX..', '.XXXXXX.', 'XXLLLLXX', '.XXXXXX.', '..XXXX..'];
  shape.forEach((r, y) => r.split('').forEach((ch, x) => { if (ch === 'X') px(x, y, '#7b3f12'); if (ch === 'L') px(x, y, '#ffffff'); }));
  px(2, 1, '#a0592a'); px(3, 1, '#a0592a');
  t.refresh();
  const s = scene.textures.createCanvas('shadow', 8, 4)!;
  const sc = s.getContext();
  sc.fillStyle = 'rgba(0,0,0,0.35)';
  sc.fillRect(1, 1, 6, 2);
  sc.fillRect(2, 0, 4, 4);
  s.refresh();
}

/** Crowd strip with two animation frames. */
export function makeCrowd(scene: Phaser.Scene, key: string, widthPx: number, heightPx: number, colors: string[], seed: number) {
  for (const f of [0, 1]) {
    const k = `${key}${f}`;
    if (scene.textures.exists(k)) scene.textures.remove(k);
    const t = scene.textures.createCanvas(k, widthPx, heightPx)!;
    const c = t.getContext();
    c.fillStyle = '#3a3f47';
    c.fillRect(0, 0, widthPx, heightPx);
    // bleacher rows
    for (let y = 0; y < heightPx; y += 6) { c.fillStyle = y % 12 ? '#4a505a' : '#343941'; c.fillRect(0, y + 5, widthPx, 1); }
    let s = seed;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let y = 1; y < heightPx - 4; y += 6) {
      for (let x = 1; x < widthPx - 3; x += 4) {
        if (rnd() < 0.1) continue;
        const shirt = rnd() < 0.7 ? colors[Math.floor(rnd() * colors.length)] : ['#dddddd', '#222222', '#c62828', '#1565c0', '#f9a825'][Math.floor(rnd() * 5)];
        const bob = f === 1 && rnd() < 0.5 ? -1 : 0;
        c.fillStyle = SKINS[Math.floor(rnd() * SKINS.length)];
        c.fillRect(x + 1, y + bob, 2, 2);
        c.fillStyle = shirt;
        c.fillRect(x, y + 2 + bob, 4, 3);
        if (f === 1 && bob && rnd() < 0.5) { c.fillStyle = shirt; c.fillRect(x, y - 1 + bob, 1, 2); c.fillRect(x + 3, y - 1 + bob, 1, 2); }
      }
    }
    t.refresh();
  }
}
