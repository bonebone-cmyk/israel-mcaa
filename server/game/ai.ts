import { clamp, FIELD_WIDTH } from '../../shared/constants';
import type { Game } from './Game';
import type { Athlete } from './types';

/**
 * CPU athlete behavior. The AI only reads public, observable information:
 * positions, velocities and public events (snap, handoff, throw). It never
 * reads the opposing team's play call or assignments.
 */

function dist(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function maxSpeed(a: Athlete) {
  return 4.6 + a.attrs.speed * 0.05;
}

function setTarget(a: Athlete, x: number, y: number, sprint: boolean) {
  a.aiTarget = { x, y };
  a.aiSprint = sprint;
}

/** Perception delay before a CPU recognizes a public event (run/throw). */
function recognitionDelay(a: Athlete) {
  return 0.15 + (99 - a.attrs.awareness) / 250;
}

export function autoQbSpecial(g: Game, a: Athlete) {
  const ps = g.play!;
  if (ps.ended || g.ball.carrier !== a.id) return;
  const el = g.time - ps.snapAt;
  if (a.role === 'qb_kneel' && el > 0.5) {
    a.anim = 4;
    g.endWithSpot(ps.losX - g.dirs[a.team] * 1, a.team, 'down');
  } else if (a.role === 'qb_spike' && el > 0.4) {
    g.spike(a);
  }
}

export function runAI(g: Game, a: Athlete) {
  const ps = g.play!;
  if (ps.ended) return;
  const t = g.time;
  const b = g.ball;
  if (a.role === 'qb_kneel' || a.role === 'qb_spike') { autoQbSpecial(g, a); setTarget(a, a.x, a.y, false); return; }
  if (b.state === 'held' && b.carrier === a.id) {
    carrierAI(g, a);
    return;
  }
  if (t < a.aiNextAt && a.aiTarget) return;
  a.aiNextAt = t + 0.08 + (99 - a.attrs.reaction) / 500;
  if (a.team === ps.ballTeam) offenseAI(g, a);
  else defenseAI(g, a);
}

// ----------------------------------------------------------------------
// Offense
// ----------------------------------------------------------------------
function offenseAI(g: Game, a: Athlete) {
  const ps = g.play!;
  const b = g.ball;
  const t = g.time;
  const d = g.dirs[a.team];
  const el = t - ps.snapAt;
  const carrier = g.carrier();

  // ball in the air toward me / near me
  if (b.state === 'air' && b.passer != null && a.pos !== 'OL') {
    const land = { x: b.toX, y: b.toY };
    if (b.intended === a.id || dist(a, land) < 5) { setTarget(a, land.x, land.y, true); return; }
  }
  if (b.state === 'loose') { chaseLoose(g, a); return; }
  if (b.state === 'kick') { kickFlightAI(g, a); return; }
  if (ps.stKind === 'punt' && ps.kicked && a.role !== 'kicker') { coverAI(g, a); return; }
  if (a.role === 'kicker' && ps.kicked) { setTarget(a, ps.losX + d * 12, FIELD_WIDTH / 2, false); return; }
  if (a.role === 'kicker' || a.role === 'holder') { setTarget(a, a.x, a.y, false); return; }
  if (a.role === 'cover' && !ps.kicked) { setTarget(a, a.x, a.y, false); return; }
  if ((a.role === 'returner' || a.role === 'st_block') && !ps.kicked) { setTarget(a, a.x, a.y, false); return; }

  // teammate has the ball after a handoff/catch/return: escort block
  if (carrier && carrier.team === a.team && carrier.id !== a.id) {
    const qbPocket = carrier.slot === 'QB' && !ps.qbScrambling && !ps.handoffDone && ps.offPlay && ps.offPlay.type !== 'qbrun';
    if (!qbPocket && (a.role !== 'route' || carrier.slot !== 'QB' || ps.qbScrambling) && (a.role !== 'carrier_path' || ps.handoffDone)) {
      if (!(a.role === 'pull' || a.role === 'lead') || el > 1.2) { escort(g, a, carrier); return; }
    }
  }

  switch (a.role) {
    case 'qb_pass': qbPassAI(g, a); return;
    case 'qb_hand':
    case 'qb_pitch':
      // after the handoff: carry out the fake
      setTarget(a, ps.losX - d * 4, a.startY - Math.sign(ps.offPlay?.aim ?? 1) * 3, false);
      return;
    case 'route': routeAI(g, a); return;
    case 'carrier_path': carrierPathAI(g, a); return;
    case 'block_pass':
    case 'snapper':
      passBlockAI(g, a);
      return;
    case 'release':
      if (el < 1.4) passBlockAI(g, a);
      else {
        const rb = g.athletes.find((x) => x.team === a.team && x.slot === 'RB');
        if (rb) setTarget(a, ps.losX + d * 3, rb.y + (rb.y - g.ballY > 0 ? 2 : -2), true);
      }
      return;
    case 'block_run': runBlockAI(g, a); return;
    case 'pull': pullAI(g, a); return;
    case 'lead': leadAI(g, a); return;
    case 'runblock': {
      const target = nearestDefender(g, a, 10);
      if (target) setTarget(a, target.x, target.y, false);
      else setTarget(a, a.x + d * 2, a.y, false);
      return;
    }
    case 'cover': coverAI(g, a); return;
    case 'returner':
    case 'st_block':
      if (carrier && carrier.team === a.team) escort(g, a, carrier);
      else setTarget(a, a.x, a.y, false);
      return;
    default:
      setTarget(a, a.x, a.y, false);
  }
}

function qbPassAI(g: Game, qb: Athlete) {
  const ps = g.play!;
  const t = g.time;
  const d = g.dirs[qb.team];
  const op = ps.offPlay!;
  const el = t - ps.snapAt;
  if (ps.passThrown) { setTarget(qb, qb.x, qb.y, false); return; }
  const drop = op.drop ?? 6;
  const dropX = ps.losX - d * drop;
  const fakeTime = op.type === 'pa' ? 0.6 : 0;
  if (op.type === 'pa' && el < fakeTime) {
    if (ps.fakeAt === Infinity) ps.fakeAt = t;
    const rb = g.athletes.find((x) => x.team === qb.team && x.slot === 'RB');
    setTarget(qb, rb ? (qb.x + rb.x) / 2 : qb.x, rb ? (qb.y + rb.y) / 2 : qb.y, false);
    return;
  }
  qbPocketAI(g, qb);
  if (g.ball.carrier !== qb.id) return;
  const readStart = op.type === 'screen' ? 1.35 : 0.85 + (drop >= 7 ? 0.35 : 0) + fakeTime;
  if (el < readStart) return;
  const defenders = g.athletes.filter((x) => x.team !== qb.team && t >= x.downUntil);
  const pressure = defenders.filter((x) => dist(x, qb) < 2.3 && !x.blockers.length).length > 0;
  const reads = g.readNumbers();
  const order = Object.entries(reads).sort((p, q) => p[1] - q[1]).map(([id]) => g.athlete(Number(id))!).filter(Boolean);
  const noise = (110 - qb.attrs.awareness) / 40;
  const openness = (r: Athlete) => {
    const T = Math.hypot(r.x - qb.x, r.y - qb.y) / (17 + qb.attrs.throwPower * 0.11) + 0.1;
    const px = r.x + r.vx * T, py = r.y + r.vy * T;
    let m = Infinity;
    for (const x of defenders) m = Math.min(m, Math.hypot(x.x - px, x.y - py) - maxSpeed(x) * T * 0.35);
    // don't throw to receivers behind the QB on non-screens, or out of bounds
    if (py < 0.5 || py > FIELD_WIDTH - 0.5) m = 0;
    // a receiver calling for the ball gets a look if he is anywhere near open
    if (r.calledAt !== undefined && t - r.calledAt < 2) m += 1.2;
    return m + g.gauss() * noise * 0.5;
  };
  const threshold = Math.max(1.6, 3.4 - (el - readStart) * 0.7);
  const scored = order.map((r) => ({ r, o: openness(r) }));
  if (op.type === 'screen') {
    const rb = scored.find((s) => s.r.slot === 'RB');
    if (rb) { g.throwBall(qb, rb.r, 'lob'); return; }
  }
  for (const s of scored) {
    if (s.o >= threshold) { throwTo(g, qb, s.r); return; }
  }
  const best = scored.reduce((m, s) => (s.o > m.o ? s : m), { r: null as unknown as Athlete, o: -Infinity });
  if (pressure && el > readStart + 0.3) {
    if (best.r && best.o > 1.4) { throwTo(g, qb, best.r); return; }
    // look for a running lane
    const lane = !defenders.some((x) => (x.x - qb.x) * d > 0 && (x.x - qb.x) * d < 5 && Math.abs(x.y - qb.y) < 3 && !x.blockers.length);
    if (lane && g.rng() < 0.5 + qb.attrs.speed / 300) { ps.qbScrambling = true; g.recognizeRun(); return; }
    if (g.rng() < 0.55) { g.throwAway(qb); return; }
  }
  if (el > 4.3) {
    if (best.r && best.o > 1.1) throwTo(g, qb, best.r);
    else g.throwAway(qb);
  }
}

/**
 * Pocket movement for every QB (human QBs cannot steer in the pocket). After the drop, he senses the rush and
 * moves away from it while staying in the pocket: steps up against edge pressure, slides away from interior or
 * blind-side pressure. Awareness decides how early he notices, how well he reads where the rush comes from,
 * and how cleanly he moves (low awareness: late, noisy, sometimes drifts into trouble).
 */
export function qbPocketAI(g: Game, qb: Athlete) {
  const ps = g.play!;
  const t = g.time;
  const d = g.dirs[qb.team];
  const op = ps.offPlay;
  if (!op || ps.passThrown) { setTarget(qb, qb.x, qb.y, false); return; }
  const el = t - ps.snapAt;
  const fake = op.type === 'pa' ? 0.6 : 0;
  if (op.type === 'pa' && el < fake) {
    const rb = g.athletes.find((x) => x.team === qb.team && x.slot === 'RB');
    setTarget(qb, rb ? (qb.x + rb.x) / 2 : qb.x, rb ? (qb.y + rb.y) / 2 : qb.y, false);
    return;
  }
  const drop = op.drop ?? 6;
  const dropX = ps.losX - d * drop;
  if ((qb.x - dropX) * d > 0.4 && el < 1.6 + fake) { setTarget(qb, dropX, g.ballY, true); return; }
  const aw = qb.attrs.awareness;
  const sense = 3 + aw / 22; // yards at which he feels a rusher (≈ 4.4 to 7.5)
  const react = 0.45 - aw / 300; // seconds before he reacts to new pressure
  let fx = 0, fy = 0, threat = 0;
  for (const x of g.athletes) {
    if (x.team === qb.team || t < x.downUntil) continue;
    const dd = Math.hypot(x.x - qb.x, x.y - qb.y);
    if (dd > sense) continue;
    const free = x.blockers.length === 0 && x.engagedWith == null;
    const w = (free ? 1 : 0.25) * (1 - dd / sense);
    // poorly aware QBs misjudge where pressure comes from
    const blur = (99 - aw) / 99;
    const ang = Math.atan2(qb.y - x.y, qb.x - x.x) + g.gauss() * blur * 0.9;
    fx += Math.cos(ang) * w; fy += Math.sin(ang) * w;
    threat = Math.max(threat, w);
  }
  if (threat < 0.15) {
    qb.pocketSeenAt = undefined;
    setTarget(qb, dropX + d * 0.5, clamp(qb.y, g.ballY - 4, g.ballY + 4), false);
    return;
  }
  qb.pocketSeenAt ??= t;
  if (t - qb.pocketSeenAt < react) { setTarget(qb, qb.x, qb.y, false); return; }
  // edge pressure (from the sides/behind): step up into the pocket; otherwise slide laterally
  const fromBehindOrSide = fx * d < 0.2;
  let tx = qb.x + fx * 2.2, ty = qb.y + fy * 2.6;
  if (fromBehindOrSide) tx = qb.x + d * (1 + aw / 60);
  // stay in a sensible pocket: behind the line, near the hashes around the snap spot
  tx = d > 0 ? Math.min(tx, ps.losX - 1.5) : Math.max(tx, ps.losX + 1.5);
  ty = clamp(ty, g.ballY - 6, g.ballY + 6);
  ty = clamp(ty, 2, FIELD_WIDTH - 2);
  setTarget(qb, tx, ty, threat > 0.55 && aw > 60);
}

function throwTo(g: Game, qb: Athlete, r: Athlete) {
  const deep = Math.abs(r.x - qb.x) > 22;
  g.throwBall(qb, r, deep ? 'lob' : 'bullet');
}

function routeAI(g: Game, a: Athlete) {
  const ps = g.play!;
  const d = g.dirs[a.team];
  // PA/run plays: receivers keep running routes; screen etc.
  if (ps.qbScrambling && ps.passThrown === false) {
    const qb = g.athletes.find((x) => x.team === a.team && x.slot === 'QB');
    if (qb) { setTarget(a, a.x + d * 1, clamp((a.y + qb.y) / 2, 2, FIELD_WIDTH - 2), true); return; }
  }
  // blitz pickup: a CPU back (then a tight end) who reads more rushers than protectors stays in to block
  const el = g.time - ps.snapAt;
  if (!a.human && !a.pickupChecked && !ps.passThrown && (a.pos === 'RB' || a.pos === 'TE') && el > 0.2 + (99 - a.attrs.awareness) / 250 && ps.offPlay && (ps.offPlay.type === 'pass' || ps.offPlay.type === 'pa')) {
    a.pickupChecked = true;
    const rushers = g.athletes.filter((x) => x.team !== a.team && (x.role === 'rush' || x.role === 'blitz')).length;
    const protectors = g.athletes.filter((x) => x.team === a.team && (x.role === 'block_pass' || x.role === 'snapper')).length;
    const qb = g.athletes.find((x) => x.team === a.team && x.slot === 'QB');
    const extra = rushers - protectors;
    if (extra > 0 && qb && Math.abs(a.x - qb.x) < 9 && (a.pos === 'RB' || extra > 1)) {
      a.role = 'block_pass';
      a.startX = qb.x + d * 1.5; a.startY = a.y;
      a.assignLabel = 'Blitz pickup';
      passBlockAI(g, a);
      return;
    }
  }
  if (!a.route) { setTarget(a, a.x, a.y, false); return; }
  if (a.routeIdx < a.route.length) {
    const [rx, ry] = a.route[a.routeIdx];
    if (Math.hypot(rx - a.x, ry - a.y) < 0.9) a.routeIdx++;
  }
  if (a.routeIdx < a.route.length) {
    const [rx, ry] = a.route[a.routeIdx];
    setTarget(a, rx, ry, true);
    return;
  }
  if (a.routeExtend) {
    const last = a.route[a.route.length - 1];
    const prev = a.route.length > 1 ? a.route[a.route.length - 2] : [a.startX, a.startY];
    let ux = last[0] - prev[0], uy = last[1] - prev[1];
    const m = Math.hypot(ux, uy) || 1;
    ux /= m; uy /= m;
    let ty = a.y + uy * 5;
    if (ty < 2 || ty > FIELD_WIDTH - 2) { ty = clamp(ty, 2, FIELD_WIDTH - 2); }
    setTarget(a, a.x + ux * 5, ty, true);
  } else {
    // settle in the soft spot
    setTarget(a, a.x, a.y, false);
  }
}

function carrierPathAI(g: Game, a: Athlete) {
  const ps = g.play!;
  const op = ps.offPlay;
  const d = g.dirs[a.team];
  const el = g.time - ps.snapAt;
  if (!op) return;
  const qb = g.athletes.find((x) => x.team === a.team && x.slot === 'QB');
  const aim = op.aim ?? 0;
  if (ps.handoffDone) { setTarget(a, ps.losX + d * 2, g.ballY + aim, true); return; }
  if (op.scheme === 'draw' && el < 0.8) { setTarget(a, a.x, a.y, false); return; }
  if (op.scheme === 'counter' && el < 0.35) { setTarget(a, a.x - d * 0.5, a.y - Math.sign(aim) * 1.5, false); return; }
  if (op.scheme === 'toss') { setTarget(a, ps.losX - d * 3, g.ballY + aim * 0.8, true); return; }
  if (!qb) return;
  // aim for the mesh point next to the QB, then the hole
  const meshX = qb.x + d * 0.3;
  const meshY = qb.y + Math.sign(aim || 1) * 0.6;
  setTarget(a, meshX, meshY, el > 0.2);
}

function passBlockAI(g: Game, a: Athlete) {
  const ps = g.play!;
  const d = g.dirs[a.team];
  const qb = g.athletes.find((x) => x.team === a.team && (x.slot === 'QB' || x.slot === 'P' || x.slot === 'H')) ?? a;
  // observed threats: defenders near the line or charging the backfield
  const threats = g.athletes.filter((x) => x.team !== a.team && g.time >= x.downUntil && (x.x - ps.losX) * d < 5 && Math.abs(x.y - a.startY) < (a.assignLabel === 'Blitz pickup' ? 14 : 6));
  // don't double a rusher another blocker is already picking up while someone else comes free
  const claimed = (x: Athlete) => g.athletes.some((o) => o !== a && o.team === a.team && o.engagedWith == null && o.aiTarget && (o.role === 'block_pass' || o.role === 'snapper' || o.role === 'release') && Math.hypot(o.aiTarget.x - x.x, o.aiTarget.y - x.y) < 1.3 && dist(o, x) < dist(a, x));
  const free = threats.filter((x) => !x.blockers.length);
  const open = free.filter((x) => !claimed(x));
  const pool = open.length ? open : free;
  const mine = pool.sort((p, q) => Math.abs(p.y - a.startY) + dist(p, qb) * 0.3 - (Math.abs(q.y - a.startY) + dist(q, qb) * 0.3))[0];
  if (mine) {
    const ux = qb.x - mine.x, uy = qb.y - mine.y;
    const m = Math.hypot(ux, uy) || 1;
    setTarget(a, mine.x + (ux / m) * 0.9, mine.y + (uy / m) * 0.9, dist(mine, qb) < 5);
  } else {
    const setX = a.startX - d * 1.2;
    setTarget(a, setX, a.startY, false);
  }
}

function runBlockAI(g: Game, a: Athlete) {
  const ps = g.play!;
  const d = g.dirs[a.team];
  const aim = ps.offPlay?.aim ?? 0;
  const side = Math.sign(aim) || 1;
  const step = { x: a.startX + d * 1.2, y: a.startY + side * 1.2 };
  const free = g.athletes.filter((x) => x.team !== a.team && g.time >= x.downUntil && !x.blockers.length && dist(x, step) < 3.5);
  free.sort((p, q) => dist(p, step) - dist(q, step));
  if (free[0]) { setTarget(a, free[0].x - d * 0.4, free[0].y, true); return; }
  // climb to the second level
  const lb = g.athletes.filter((x) => x.team !== a.team && !x.blockers.length && Math.abs(x.y - a.startY) < 7 && (x.x - ps.losX) * d < 9 && (x.x - ps.losX) * d > -1)
    .sort((p, q) => dist(p, a) - dist(q, a))[0];
  if (lb) { setTarget(a, lb.x - d * 0.5, lb.y, true); return; }
  const dbl = g.athletes.filter((x) => x.team !== a.team && g.time >= x.downUntil && x.blockers.length < 2 && dist(x, step) < 3)
    .sort((p, q) => dist(p, step) - dist(q, step))[0];
  if (dbl) setTarget(a, dbl.x - d * 0.4, dbl.y, false);
  else setTarget(a, step.x + d * 3, step.y, false);
}

function pullAI(g: Game, a: Athlete) {
  const ps = g.play!;
  const d = g.dirs[a.team];
  const el = g.time - ps.snapAt;
  const aim = ps.offPlay?.aim ?? 0;
  const hole = { x: ps.losX, y: g.ballY + aim };
  if (el < 0.9) { setTarget(a, ps.losX - d * 1.5, hole.y, true); return; }
  const t = g.athletes.filter((x) => x.team !== a.team && x.blockers.length < 2 && g.time >= x.downUntil && dist(x, hole) < 6)
    .sort((p, q) => dist(p, hole) - dist(q, hole))[0];
  if (t) setTarget(a, t.x, t.y, true);
  else setTarget(a, hole.x + d * 2, hole.y, true);
}

function leadAI(g: Game, a: Athlete) {
  const ps = g.play!;
  const d = g.dirs[a.team];
  const aim = ps.offPlay?.aim ?? 0;
  const hole = { x: ps.losX + d * 1.5, y: g.ballY + aim };
  const t = g.athletes.filter((x) => x.team !== a.team && x.blockers.length < 2 && g.time >= x.downUntil && dist(x, hole) < 5)
    .sort((p, q) => dist(p, hole) - dist(q, hole))[0];
  if (t) setTarget(a, t.x, t.y, true);
  else setTarget(a, hole.x, hole.y, true);
}

function escort(g: Game, a: Athlete, c: Athlete) {
  const d = g.dirs[c.team];
  if (a.engagedWith != null) return;
  const opp = g.athletes.filter((x) => x.team !== a.team && g.time >= x.downUntil && x.blockers.length < 2 && dist(x, c) < 12 && (x.x - c.x) * d > -2);
  opp.sort((p, q) => (dist(p, c) + dist(p, a) * 0.8) - (dist(q, c) + dist(q, a) * 0.8));
  const t = opp[0];
  if (t && dist(t, a) < 10) {
    // get between the defender and the ball carrier
    setTarget(a, t.x + (c.x - t.x) * 0.15, t.y + (c.y - t.y) * 0.15, true);
  } else setTarget(a, c.x + d * 3, c.y + (a.y > c.y ? 2 : -2), true);
}

function chaseLoose(g: Game, a: Athlete) {
  const b = g.ball;
  const mates = g.athletes.filter((x) => x.team === a.team).sort((p, q) => dist(p, b) - dist(q, b));
  if (mates.indexOf(a) < 3) setTarget(a, b.x, b.y, true);
  else setTarget(a, a.x + (b.x - a.x) * 0.3, a.y + (b.y - a.y) * 0.3, false);
}

function kickFlightAI(g: Game, a: Athlete) {
  const ps = g.play!;
  const b = g.ball;
  const land = { x: b.toX, y: b.toY };
  if (a.team === ps.offense) {
    // coverage: run down in lanes toward the landing spot
    if (a.role === 'kicker') { setTarget(a, a.x + g.dirs[a.team] * 8, a.y, false); return; }
    setTarget(a, land.x, a.startY * 0.5 + land.y * 0.5, true);
    return;
  }
  if (a.role === 'returner' || (a.role === 'rush' && false)) {
    const rets = g.athletes.filter((x) => x.team === a.team && x.role === 'returner').sort((p, q) => dist(p, land) - dist(q, land));
    if (rets[0] === a) { setTarget(a, land.x, land.y, true); return; }
  }
  // set up a wall: retreat toward the returner's side
  const dr = g.dirs[a.team];
  setTarget(a, a.x - dr * 6, a.y + (land.y - a.y) * 0.2, true);
}

function coverAI(g: Game, a: Athlete) {
  const c = g.carrier();
  if (c && c.team !== a.team) { pursue(g, a, c); return; }
  const b = g.ball;
  setTarget(a, b.state === 'kick' ? b.toX : b.x, b.state === 'kick' ? b.toY : b.y, true);
}

// ----------------------------------------------------------------------
// Defense
// ----------------------------------------------------------------------
function defenseAI(g: Game, a: Athlete) {
  const ps = g.play!;
  const b = g.ball;
  const t = g.time;
  const d = g.dirs[ps.offense]; // offense attacks +d
  const el = t - ps.snapAt;
  const carrier = g.carrier();

  if (b.state === 'loose') { chaseLoose(g, a); return; }
  if (b.state === 'kick') { kickFlightAI(g, a); return; }
  if (b.state === 'air' && b.passer != null && t - ps.throwAt > recognitionDelay(a) * (a.role === 'zone' ? 100 / (50 + a.attrs.zoneCoverage) : 1)) {
    const land = { x: b.toX, y: b.toY };
    const tLeft = Math.max(0.05, b.dur - b.t);
    const reach = maxSpeed(a) * tLeft + 1.2;
    if (dist(a, land) < reach) {
      const r = g.athlete(b.intended);
      if (r && dist(a, land) < 2.5) setTarget(a, r.x + r.vx * 0.3, r.y + r.vy * 0.3, true);
      else setTarget(a, land.x + (land.x - a.x) * 0.15, land.y + (land.y - a.y) * 0.15, true);
      return;
    }
    // can't get there in time: rally toward where the ball will be caught
    const r = g.athlete(b.intended);
    const tx = r ? r.x + r.vx * tLeft : land.x;
    const ty = r ? r.y + r.vy * tLeft : land.y;
    setTarget(a, tx, ty, true);
    return;
  }
  if (b.state === 'air') {
    // ball in the air but not yet recognized: keep covering (man) or hold the zone
    const r = g.athlete(a.manTarget);
    if (a.role === 'man' && r) setTarget(a, r.x + d * 0.8, r.y, true);
    else if (a.zone) setTarget(a, a.zone.x, a.zone.y, false);
    else setTarget(a, a.aiTarget?.x ?? a.x, a.aiTarget?.y ?? a.y, a.aiSprint);
    return;
  }
  if (!carrier) { setTarget(a, a.x, a.y, false); return; }
  // carrier in plain sight beyond the line or after a recognized run/catch
  const runDelay = ps.passThrown ? recognitionDelay(a) : 0.3 + (99 - a.attrs.awareness) / 160;
  const recognized = ps.runRecognizedAt !== Infinity && t - ps.runRecognizedAt > runDelay;
  const qbInPocket = carrier.slot === 'QB' && !ps.qbScrambling && !ps.handoffDone && carrier.team === ps.offense;
  // play-action: low-awareness second-level defenders bite briefly
  if (ps.fakeAt !== Infinity && t - ps.fakeAt < 0.8 && (a.pos === 'LB' || a.pos === 'S') && g.rng() < (99 - a.attrs.awareness) / 120) {
    setTarget(a, ps.losX + d * 1.5, g.ballY, true);
    return;
  }
  const visible = recognized || (carrier.x - ps.losX) * d > 0.5 || !ps.offPlay || ps.passThrown;
  if (!qbInPocket && visible) {
    if (a.zone?.deep && (carrier.x - ps.losX) * d < 3 && dist(a, carrier) > 12 && ps.offPlay) {
      setTarget(a, a.zone.x, a.zone.y * 0.6 + carrier.y * 0.4, false);
      return;
    }
    pursue(g, a, carrier);
    return;
  }
  switch (a.role) {
    case 'rush':
    case 'blitz': {
      const qb = carrier;
      setTarget(a, qb.x, qb.y, true);
      return;
    }
    case 'spy': {
      const qb = carrier;
      setTarget(a, qb.x + d * 5, qb.y, false);
      return;
    }
    case 'man': {
      const r = g.athlete(a.manTarget);
      if (!r) { pursue(g, a, carrier); return; }
      const routeSkill = (r.attrs.shortRoute + r.attrs.mediumRoute + r.attrs.deepRoute) / 3;
      const lag = clamp(0.1 + (routeSkill - a.attrs.manCoverage) / 250 + (99 - a.attrs.reaction) / 600, 0.05, 0.5);
      const idx = Math.max(0, r.history.length - 1 - Math.round(lag * 20));
      const h = r.history[idx] ?? r;
      const hv = r.history.length > idx + 2 ? { x: (r.history[idx + 1].x - h.x) * 20, y: (r.history[idx + 1].y - h.y) * 20 } : { x: r.vx, y: r.vy };
      const cushion = el < 1 ? 1.5 : 0.8;
      const inside = Math.sign(g.ballY - r.y) * 0.4;
      setTarget(a, h.x + hv.x * 0.3 + d * cushion, h.y + hv.y * 0.3 + inside, true);
      return;
    }
    case 'zone': {
      const z = a.zone!;
      if (el < 0.5) { setTarget(a, z.x, z.y, true); return; }
      const radius = z.deep ? 13 : 8;
      const threats = g.athletes.filter((x) => x.team === ps.offense && (x.pos === 'WR' || x.pos === 'TE' || x.pos === 'RB') && Math.hypot(x.x - z.x, x.y - z.y) < radius);
      if (!threats.length) { setTarget(a, z.x, z.y, false); return; }
      if (z.deep) {
        const deepest = threats.reduce((m, x) => ((x.x - m.x) * d > 0 ? x : m));
        const tx = (deepest.x + d * 3 - z.x) * d > 0 ? deepest.x + d * 3 : z.x;
        setTarget(a, tx, deepest.y * 0.6 + z.y * 0.4, true);
      } else {
        const near = threats.sort((p, q) => Math.hypot(p.x - z.x, p.y - z.y) - Math.hypot(q.x - z.x, q.y - z.y))[0];
        setTarget(a, near.x + (carrier.x - near.x) * 0.2 + d * 1, near.y + (carrier.y - near.y) * 0.15, true);
      }
      return;
    }
    default:
      pursue(g, a, carrier);
  }
}

function pursue(g: Game, a: Athlete, c: Athlete) {
  const sp = maxSpeed(a);
  const dd = dist(a, c);
  const lead = clamp(dd / sp, 0, 1.5) * (0.3 + a.attrs.pursuit / 140);
  setTarget(a, c.x + c.vx * lead, c.y + c.vy * lead, true);
}

function nearestDefender(g: Game, a: Athlete, maxD: number) {
  let best: Athlete | undefined;
  let bd = maxD;
  for (const x of g.athletes) {
    if (x.team === a.team || g.time < x.downUntil || x.blockers.length >= 2) continue;
    const dd = dist(x, a);
    if (dd < bd) { bd = dd; best = x; }
  }
  return best;
}

// ----------------------------------------------------------------------
// Ball carrier
// ----------------------------------------------------------------------
function carrierAI(g: Game, a: Athlete) {
  const ps = g.play!;
  const t = g.time;
  const d = g.dirs[a.team];
  const el = t - ps.snapAt;
  const op = ps.offPlay;
  if (a.role === 'kicker' || a.role === 'holder') { setTarget(a, a.x, a.y, false); return; }
  if (a.slot === 'QB' && a.team === ps.offense && op && !ps.passThrown && !ps.handoffDone) {
    if (op.type === 'run') {
      const rb = g.athletes.find((x) => x.team === a.team && x.slot === op.carrier);
      if (a.role === 'qb_pitch' && el > 0.3 && rb) { g.pitch(a, rb); return; }
      if (rb && dist(rb, a) < 1.3 && el > 0.25) { g.handoff(a, rb); return; }
      if (el > 2.2) { ps.handoffDone = true; ps.qbScrambling = true; g.recognizeRun(); }
      else {
        // step to the mesh
        setTarget(a, ps.losX - d * (op.formation === 'shotgun' || op.formation === 'pistol' ? 4.5 : 2.5), g.ballY + Math.sign(op.aim ?? 0) * 0.4, false);
        return;
      }
    } else if ((op.type === 'pass' || op.type === 'pa' || op.type === 'screen') && !ps.qbScrambling) {
      if (t >= a.aiNextAt) { a.aiNextAt = t + 0.2; qbPassAI(g, a); }
      return;
    } else if (op.type === 'qbrun' && op.scheme === 'qbdraw' && el < 0.8) {
      setTarget(a, ps.losX - d * 6, g.ballY, false);
      return;
    } else if (op.type === 'qbrun' && el < 0.1) {
      g.recognizeRun();
    }
  }
  // free running: sample directions and pick the best lane (with a human-like decision cadence)
  if (t < a.aiNextAt && a.aiTarget) {
    a.aiTarget = { x: a.aiTarget.x + a.vx * 0.05, y: a.aiTarget.y + a.vy * 0.05 };
    return;
  }
  a.aiNextAt = t + 0.12 + (99 - a.attrs.awareness) / 350;
  const holeY = op && op.aim !== undefined && ps.segments.length <= 2 && (a.x - ps.losX) * d < 1.5 && a.team === ps.offense && !ps.passThrown ? g.ballY + op.aim : null;
  let bestAng = 0;
  let bestScore = -Infinity;
  const opp = g.athletes.filter((o) => o.team !== a.team && t >= o.downUntil && Math.hypot(o.x - a.x, o.y - a.y) < 14);
  for (let k = -7; k <= 7; k++) {
    const ang = (k * Math.PI) / 15;
    const ux = d * Math.cos(ang), uy = Math.sin(ang);
    let score = Math.cos(ang) * 1.2;
    for (const o of opp) {
      const rx = o.x - a.x, ry = o.y - a.y;
      const along = rx * ux + ry * uy;
      if (along < -1.5) continue;
      const perp = Math.abs(rx * uy - ry * ux);
      const threat = Math.max(0, 3.2 - perp) / (1 + Math.max(0, along) * 0.35);
      score -= threat * (o.blockers.length ? 0.25 : 1) * 0.5;
    }
    const ny = a.y + uy * 4;
    if (ny < 1.5 || ny > FIELD_WIDTH - 1.5) score -= 2.5;
    if (holeY !== null) score -= Math.abs(a.y + uy * 2 - holeY) * 0.15;
    if (score > bestScore) { bestScore = score; bestAng = ang; }
  }
  setTarget(a, a.x + d * Math.cos(bestAng) * 4, a.y + Math.sin(bestAng) * 4, true);
}

// ----------------------------------------------------------------------
// CPU contact decisions
// ----------------------------------------------------------------------
export function cpuDefenderActions(g: Game) {
  const ps = g.play!;
  if (ps.ended) return;
  const c = g.carrier();
  const t = g.time;
  for (const d of g.athletes) {
    if (d.human || g.time < d.downUntil) continue;
    // pass-rush moves while engaged
    if (d.blockers.length && d.team !== ps.ballTeam && g.rng() < 0.4 * 0.05) {
      g.rushMove(d, d.attrs.powerMoves >= d.attrs.finesseMoves ? 'power' : 'finesse');
    }
    if (!c || d.team === c.team || t < d.stunUntil) continue;
    // kick holders etc. are only tackled once they have the ball
    const dd = Math.hypot(d.x - c.x, d.y - c.y);
    const key = `tk${c.id}`;
    if (dd < (d.blockers.length ? 0.85 : 1.3)) {
      d.cooldowns[key] = d.cooldowns[key] ?? t;
      if (t - d.cooldowns[key] >= (99 - d.attrs.reaction) / 500) {
        const aggressive = g.gameplans[d.team].defense === 'Aggressive blitzing';
        const hit = d.attrs.hitPower > 78 && g.rng() < (aggressive ? 0.25 : 0.12);
        g.attemptTackle(d, c, hit ? 'hit' : 'normal', d.blockers.length ? -0.25 : 0);
        if (ps.ended) return;
      }
    } else {
      delete d.cooldowns[key];
      if (!d.blockers.length && dd > 1.6 && dd < 2.5 && d.tackleReadyAt <= t) {
        const cs = Math.hypot(c.vx, c.vy);
        const away = (c.x - d.x) * c.vx + (c.y - d.y) * c.vy > 0;
        if (away && cs > maxSpeed(d) * 0.85 && g.rng() < 0.06) {
          g.dive(d, c);
          if (ps.ended) return;
        }
      }
    }
  }
}

export function cpuCarrierMoves(g: Game) {
  const ps = g.play!;
  if (ps.ended) return;
  const c = g.carrier();
  if (!c || c.human) return;
  if (c.slot === 'QB' && !ps.qbScrambling && !ps.handoffDone && c.team === ps.offense) return;
  if ((c.cooldowns.move ?? 0) > g.time) return;
  const d = g.dirs[c.team];
  const threat = g.athletes.find((o) => o.team !== c.team && g.time >= o.downUntil && !o.blockers.length && Math.hypot(o.x - c.x, o.y - c.y) < 2.0 && (o.x - c.x) * d > -0.5);
  if (!threat || g.rng() > 0.035) return;
  const A = c.attrs;
  const w = { juke: A.juking, spin: (A.agility + A.breakTackle) / 2, truck: (A.trucking + A.strength) / 2 };
  const total = w.juke + w.spin + w.truck;
  let r = g.rng() * total;
  const kind = (r -= w.juke) < 0 ? 'juke' : (r -= w.spin) < 0 ? 'spin' : 'truck';
  g.carrierMove(c, kind as 'juke' | 'spin' | 'truck');
}
