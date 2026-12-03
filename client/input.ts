import { safeLocal, safeSession } from './storage';
/** Keyboard bindings (customizable, stored in localStorage), gamepad and touch input. */

export const ACTIONS = {
  up: 'Move up',
  down: 'Move down',
  left: 'Move left',
  right: 'Move right',
  sprint: 'Sprint',
  primary: 'Primary action (snap, call for ball, tackle, juke, kick meter)',
  secondary: 'Secondary action (dive, truck, handoff/pitch)',
  special: 'Special action (throw away, hit stick, spin)',
  adjust: 'Adjust / hold (QB keep, fair catch, protect ball)',
  t1: 'Target receiver 1 (unused: passing is aimed)',
  t2: 'Target receiver 2 (unused: passing is aimed)',
  t3: 'Target receiver 3 (unused: passing is aimed)',
  t4: 'Target receiver 4 (unused: passing is aimed)',
  t5: 'Target receiver 5 (unused: passing is aimed)',
  assign: 'Show my assignment (hold)',
  comms: 'Team chat / quick callouts',
  camera: 'Cycle camera',
  stats: 'Box score',
} as const;
export type Action = keyof typeof ACTIONS;

const DEFAULTS: Record<Action, string> = {
  up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD', sprint: 'ShiftLeft',
  primary: 'Space', secondary: 'KeyE', special: 'KeyQ', adjust: 'KeyR',
  t1: 'Digit1', t2: 'Digit2', t3: 'Digit3', t4: 'Digit4', t5: 'Digit5',
  assign: 'Tab', comms: 'KeyC', camera: 'KeyV', stats: 'KeyB',
};

const ALT: Partial<Record<Action, string>> = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', sprint: 'ShiftRight' };

export function loadBindings(): Record<Action, string> {
  try {
    return { ...DEFAULTS, ...JSON.parse(safeLocal.getItem('mcaa.bindings') ?? '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}
export function saveBindings(b: Record<Action, string>) {
  safeLocal.setItem('mcaa.bindings', JSON.stringify(b));
}
export function resetBindings() {
  safeLocal.removeItem('mcaa.bindings');
}
export function keyLabel(code: string) {
  const arrows: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };
  if (arrows[code]) return arrows[code];
  return code.replace(/^Key/, '').replace(/^Digit/, '').replace(/(Left|Right)$/, '') || code;
}

export type PressHandler = (a: Action) => void;

/** Live input state for the in-game controller. */
export class InputController {
  bindings = loadBindings();
  down = new Set<string>();
  touchVec: { x: number; y: number } | null = null;
  touchSprint = false;
  touchHold = false;
  enabled = true;
  private onPress: PressHandler;
  private onRelease: PressHandler;
  private gpPrev: boolean[] = [];

  constructor(onPress: PressHandler, onRelease: PressHandler) {
    this.onPress = onPress;
    this.onRelease = onRelease;
    window.addEventListener('keydown', this.kd);
    window.addEventListener('keyup', this.ku);
    window.addEventListener('blur', this.blur);
  }
  destroy() {
    window.removeEventListener('keydown', this.kd);
    window.removeEventListener('keyup', this.ku);
    window.removeEventListener('blur', this.blur);
  }
  private actionFor(code: string): Action | null {
    for (const [a, c] of Object.entries(this.bindings)) if (c === code) return a as Action;
    for (const [a, c] of Object.entries(ALT)) if (c === code) return a as Action;
    return null;
  }
  private kd = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const a = this.actionFor(e.code);
    if (!a) return;
    e.preventDefault();
    if (this.down.has(a)) return;
    this.down.add(a);
    if (this.enabled) this.onPress(a);
  };
  private ku = (e: KeyboardEvent) => {
    const a = this.actionFor(e.code);
    if (!a) return;
    this.down.delete(a);
    this.onRelease(a);
  };
  private blur = () => this.down.clear();

  /** Movement vector, sprint and hold flags from keyboard, gamepad or touch. */
  read(): { mx: number; my: number; sprint: boolean; hold: boolean } {
    let mx = 0, my = 0;
    if (this.down.has('left')) mx -= 1;
    if (this.down.has('right')) mx += 1;
    if (this.down.has('up')) my -= 1;
    if (this.down.has('down')) my += 1;
    let sprint = this.down.has('sprint');
    let hold = this.down.has('adjust');
    const gp = this.pollGamepad();
    if (gp) {
      if (Math.hypot(gp.x, gp.y) > 0.2) { mx = gp.x; my = gp.y; }
      sprint = sprint || gp.sprint;
      hold = hold || gp.hold;
    }
    if (this.touchVec && Math.hypot(this.touchVec.x, this.touchVec.y) > 0.15) { mx = this.touchVec.x; my = this.touchVec.y; }
    sprint = sprint || this.touchSprint;
    hold = hold || this.touchHold;
    const m = Math.hypot(mx, my);
    if (m > 1) { mx /= m; my /= m; }
    if (!this.enabled) return { mx: 0, my: 0, sprint: false, hold: false };
    return { mx, my, sprint, hold };
  }

  /** Standard gamepad mapping: A primary, B special, X secondary, Y adjust, RT/RB sprint, LB/D-pad targets. */
  private pollGamepad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const p = pads && [...pads].find((x) => x);
    if (!p) return null;
    const btn = (i: number) => !!p.buttons[i]?.pressed;
    const map: [number, Action][] = [[0, 'primary'], [2, 'secondary'], [1, 'special'], [3, 'adjust'], [12, 't1'], [15, 't2'], [13, 't3'], [14, 't4'], [4, 't5'], [8, 'stats'], [9, 'camera']];
    for (const [i, a] of map) {
      const now = btn(i);
      if (now && !this.gpPrev[i] && this.enabled) this.onPress(a);
      if (!now && this.gpPrev[i]) this.onRelease(a);
      this.gpPrev[i] = now;
    }
    return { x: p.axes[0] ?? 0, y: p.axes[1] ?? 0, sprint: btn(7) || btn(5), hold: btn(3) };
  }
}
