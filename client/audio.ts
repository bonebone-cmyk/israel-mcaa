import { safeLocal, safeSession } from './storage';
/** Retro sound effects synthesized with WebAudio (no audio files needed). */
let ctx: AudioContext | null = null;
let muted = safeLocal.getItem('mcaa.muted') === '1';
let volume = Number(safeLocal.getItem('mcaa.volume') ?? '0.5');

export function isMuted() { return muted; }
export function setMuted(m: boolean) { muted = m; safeLocal.setItem('mcaa.muted', m ? '1' : '0'); }
export function setVolume(v: number) { volume = v; safeLocal.setItem('mcaa.volume', String(v)); }

function ac() {
  if (!ctx) ctx = new AudioContext();
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

function noise(c: AudioContext, dur: number) {
  const b = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const s = c.createBufferSource();
  s.buffer = b;
  return s;
}

function env(c: AudioContext, peak: number, a: number, d: number, at = c.currentTime) {
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * volume), at + a);
  g.gain.exponentialRampToValueAtTime(0.0001, at + a + d);
  g.connect(c.destination);
  return g;
}

function tone(type: OscillatorType, f0: number, f1: number, dur: number, peak = 0.3, delay = 0) {
  const c = ac();
  const t = c.currentTime + delay;
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
  o.connect(env(c, peak, 0.01, dur, t));
  o.start(t);
  o.stop(t + dur + 0.05);
}

function thump(freq: number, dur: number, peak: number, filterHz = 800) {
  const c = ac();
  const n = noise(c, dur);
  const f = c.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.value = filterHz;
  n.connect(f).connect(env(c, peak, 0.005, dur));
  n.start();
  tone('sine', freq, freq * 0.5, dur, peak * 0.8);
}

export function play(name: string) {
  if (muted) return;
  try {
    switch (name) {
      case 'whistle': {
        const c = ac();
        const o = c.createOscillator();
        const lfo = c.createOscillator();
        const lg = c.createGain();
        o.type = 'sine'; o.frequency.value = 2900;
        lfo.frequency.value = 38; lg.gain.value = 120;
        lfo.connect(lg).connect(o.frequency);
        o.connect(env(c, 0.18, 0.02, 0.45));
        o.start(); lfo.start(); o.stop(c.currentTime + 0.5); lfo.stop(c.currentTime + 0.5);
        break;
      }
      case 'hut': tone('square', 220, 170, 0.12, 0.15); break;
      case 'huddle': tone('triangle', 330, 330, 0.06, 0.12); tone('triangle', 440, 440, 0.06, 0.12, 0.08); break;
      case 'throw': tone('triangle', 500, 900, 0.18, 0.1); break;
      case 'catch': tone('square', 700, 1100, 0.07, 0.12); break;
      case 'handoff': thump(160, 0.08, 0.25, 1500); break;
      case 'pads': thump(110, 0.16, 0.5, 900); break;
      case 'kick': thump(90, 0.2, 0.6, 1200); break;
      case 'fumble': tone('square', 600, 150, 0.35, 0.15); break;
      case 'miss': tone('sawtooth', 300, 120, 0.4, 0.12); break;
      case 'horn': {
        for (const f of [196, 247, 294]) tone('sawtooth', f, f, 0.9, 0.08);
        break;
      }
      case 'crowd_big': {
        const c = ac();
        const n = noise(c, 2.2);
        const f = c.createBiquadFilter();
        f.type = 'bandpass'; f.frequency.value = 900; f.Q.value = 0.6;
        n.connect(f).connect(env(c, 0.35, 0.4, 1.8));
        n.start();
        break;
      }
      case 'message': tone('sine', 880, 1320, 0.12, 0.15); tone('sine', 1320, 1320, 0.1, 0.12, 0.13); break;
      case 'click': tone('square', 1000, 1000, 0.03, 0.06); break;
    }
  } catch { /* audio unavailable */ }
}
