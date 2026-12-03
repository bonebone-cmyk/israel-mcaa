import type { AssignmentMsg, FieldAthlete, GameStateMsg, Snapshot } from '../../shared/protocol';

export type CameraMode = 'auto' | 'player' | 'wide' | 'full' | 'ball' | 'sideline';
export const CAMERA_LABELS: Record<CameraMode, string> = {
  auto: 'Auto', player: 'Player cam', wide: 'QB / wide cam', full: 'Coach (full field)', ball: 'Spectator (follow ball)', sideline: 'Sideline cam',
};

export type Snap = Snapshot & { k?: [number, number, number, number] };

/** State shared between the DOM HUD and the Phaser scene. */
export class GameStore {
  state: GameStateMsg | null = null;
  field = new Map<number, FieldAthlete>();
  snaps: { s: Snap; at: number }[] = [];
  myGid: number | null = null;
  myTeam: 0 | 1 | null = null;
  role: 'athlete' | 'coach' | 'spectator' = 'spectator';
  assign: AssignmentMsg | null = null;
  assignShownAt = 0;
  showAssign = false;
  camera: CameraMode = 'auto';
  targetSel = 1;
  crowdHype = 0;
  /** phone/tablet: camera shows fewer yards so players are bigger */
  mobile = false;
  /** true while I am the QB in the pocket and may aim a pass */
  canAim = false;
  /** current aim point in yards while dragging (null = not aiming) */
  aim: { x: number; y: number } | null = null;
  /** receivers who called for the ball: athlete id -> time (ms) */
  calls = new Map<number, number>();
  /** set by the game view: sends an aimed throw */
  onThrow: ((x: number, y: number) => void) | null = null;
  version = 0; // bumps when field list changes

  pushSnap(s: Snap) {
    this.snaps.push({ s, at: performance.now() });
    if (this.snaps.length > 40) this.snaps.shift();
  }

  /** Interpolated positions ~100ms in the past for smooth motion. */
  sample(delayMs = 100) {
    const n = this.snaps.length;
    if (!n) return null;
    const last = this.snaps[n - 1];
    const serverNow = last.s.t + (performance.now() - last.at);
    const rt = serverNow - delayMs;
    let a = this.snaps[0], b = last;
    for (let i = n - 1; i > 0; i--) {
      if (this.snaps[i - 1].s.t <= rt) { a = this.snaps[i - 1]; b = this.snaps[i]; break; }
    }
    const span = b.s.t - a.s.t;
    const f = span > 0 ? Math.max(0, Math.min(1, (rt - a.s.t) / span)) : 1;
    return { a: a.s, b: b.s, f, latest: last.s };
  }

  myAthleteOnField() {
    return this.myGid !== null && this.field.has(this.myGid);
  }
}
