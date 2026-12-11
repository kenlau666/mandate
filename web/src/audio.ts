// The sound engine: one WebAudio context, a bus for effects and one for music,
// a compressor so everything is loud without clipping, and the browser's speech
// synthesis for the announcer. No audio files: every sound is made here.
//
// Browsers start audio only after a user gesture. Until then the status is
// "locked" and the page shows a "tap for sound" button; any click or key unlocks it.

import { useSyncExternalStore } from "react";

const SOUND_KEY = "brawl.sfx";
const MUSIC_KEY = "brawl.music";

export const sfxOn = () => localStorage.getItem(SOUND_KEY) !== "off";
export const musicOn = () => localStorage.getItem(MUSIC_KEY) !== "off";

let ctx: AudioContext | null = null;
let fxBus: GainNode | null = null;
let musicBus: GainNode | null = null;
let duck: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;
const pulses = new Map<number, PeriodicWave>();

const MUSIC_LEVEL = 0.45;

// ------------------------------------------------------------ status

export type AudioStatus = "off" | "locked" | "on";
const subs = new Set<() => void>();
const notify = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

export function audioStatus(): AudioStatus {
  if (!sfxOn()) return "off";
  return ctx?.state === "running" ? "on" : "locked";
}
export const useAudioStatus = () => useSyncExternalStore(subscribe, audioStatus);
export const onAudioStatus = subscribe;

export function setSfx(on: boolean) {
  localStorage.setItem(SOUND_KEY, on ? "on" : "off");
  if (!on) {
    window.speechSynthesis?.cancel();
    void ctx?.suspend().then(notify);
  } else unlock();
  notify();
}

export function setMusic(on: boolean) {
  localStorage.setItem(MUSIC_KEY, on ? "on" : "off");
  if (ctx && musicBus) musicBus.gain.setTargetAtTime(on ? MUSIC_LEVEL : 0, ctx.currentTime, 0.15);
  notify();
}

function build() {
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AC) return;
  try {
    ctx = new AC();
  } catch {
    ctx = null;
    return;
  }
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -16;
  comp.knee.value = 8;
  comp.ratio.value = 5;
  comp.attack.value = 0.003;
  comp.release.value = 0.2;
  const master = ctx.createGain();
  master.gain.value = 0.95;
  comp.connect(master).connect(ctx.destination);
  fxBus = ctx.createGain();
  fxBus.gain.value = 0.85;
  fxBus.connect(comp);
  duck = ctx.createGain();
  duck.connect(comp);
  musicBus = ctx.createGain();
  musicBus.gain.value = musicOn() ? MUSIC_LEVEL : 0;
  musicBus.connect(duck);
  const len = ctx.sampleRate * 2;
  noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  ctx.onstatechange = notify;
}

let unlockedAt = 0;

/** Called from a user gesture: creates or resumes the context. */
export function unlock() {
  if (!sfxOn()) return;
  if (ctx?.state === "running") return;
  unlockedAt = Date.now();
  if (!ctx) build();
  if (ctx && (ctx.state as string) !== "running") void ctx.resume().then(notify, () => undefined);
  notify();
}

/** True for the click whose own pointerdown just unlocked the sound (so a "tap for sound" click doesn't also toggle it). */
export const justUnlocked = () => Date.now() - unlockedAt < 800;

if (typeof window !== "undefined") {
  // Every gesture, not just the first: iOS and Safari can suspend the context again.
  for (const ev of ["pointerdown", "keydown", "touchend"]) window.addEventListener(ev, unlock, { capture: true, passive: true });
}

/** The running context, or null while locked or switched off (then sounds are skipped). */
export function live(): AudioContext | null {
  return sfxOn() && ctx && ctx.state === "running" ? ctx : null;
}

// ------------------------------------------------------------ primitives

type Bus = "fx" | "music";
const busNode = (b: Bus = "fx") => (b === "music" ? musicBus : fxBus)!;

/** A pulse wave with the given duty cycle: the classic chiptune timbre. */
function pulse(a: AudioContext, duty: number) {
  let w = pulses.get(duty);
  if (!w) {
    const n = 48;
    const real = new Float32Array(n);
    const imag = new Float32Array(n);
    for (let k = 1; k < n; k++) real[k] = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * duty);
    w = a.createPeriodicWave(real, imag);
    pulses.set(duty, w);
  }
  return w;
}

export interface ToneOpts {
  type?: OscillatorType | "pulse25" | "pulse12";
  /** Seconds from now. */
  at?: number;
  /** Absolute context time (the music sequencer uses this). */
  when?: number;
  slide?: number;
  vol?: number;
  attack?: number;
  bus?: Bus;
  vibrato?: number;
}

export function tone(freq: number, dur: number, o: ToneOpts = {}) {
  const a = live();
  if (!a) return;
  const t = o.when ?? a.currentTime + (o.at ?? 0);
  const osc = a.createOscillator();
  const g = a.createGain();
  if (o.type === "pulse25") osc.setPeriodicWave(pulse(a, 0.25));
  else if (o.type === "pulse12") osc.setPeriodicWave(pulse(a, 0.125));
  else osc.type = o.type ?? "square";
  osc.frequency.setValueAtTime(freq, t);
  if (o.slide) osc.frequency.exponentialRampToValueAtTime(o.slide, t + dur);
  if (o.vibrato) {
    const lfo = a.createOscillator();
    const lg = a.createGain();
    lfo.frequency.value = 7;
    lg.gain.value = freq * o.vibrato;
    lfo.connect(lg).connect(osc.frequency);
    lfo.start(t);
    lfo.stop(t + dur + 0.05);
  }
  const vol = o.vol ?? 0.5;
  const atk = o.attack ?? 0.005;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + atk);
  g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(dur, atk + 0.01));
  osc.connect(g).connect(busNode(o.bus));
  osc.start(t);
  osc.stop(t + dur + 0.05);
}

export interface NoiseOpts {
  at?: number;
  when?: number;
  vol?: number;
  filter?: BiquadFilterType;
  freq?: number;
  to?: number;
  q?: number;
  attack?: number;
  bus?: Bus;
}

export function noise(dur: number, o: NoiseOpts = {}) {
  const a = live();
  if (!a || !noiseBuf) return;
  const t = o.when ?? a.currentTime + (o.at ?? 0);
  const s = a.createBufferSource();
  s.buffer = noiseBuf;
  s.loop = true;
  const g = a.createGain();
  const vol = o.vol ?? 0.4;
  const atk = o.attack ?? 0.002;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + atk);
  g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(dur, atk + 0.01));
  let node: AudioNode = s;
  if (o.filter) {
    const f = a.createBiquadFilter();
    f.type = o.filter;
    f.frequency.setValueAtTime(o.freq ?? 1000, t);
    if (o.to) f.frequency.exponentialRampToValueAtTime(o.to, t + dur);
    f.Q.value = o.q ?? 1;
    node = s.connect(f);
  }
  node.connect(g).connect(busNode(o.bus));
  s.start(t, Math.random() * 1.5);
  s.stop(t + dur + 0.05);
}

/**
 * A crowd: three band-passed noise layers at vowel-like formants, each
 * fluttered by its own slow wobble so it sounds like many voices, not hiss.
 * `vowel` shifts the formants: 0 is "ahh" (a cheer), 1 is "ooh".
 */
export function crowd(dur: number, o: { at?: number; vol?: number; rise?: number; vowel?: number; sweep?: boolean } = {}) {
  const a = live();
  if (!a || !noiseBuf) return;
  const t = a.currentTime + (o.at ?? 0);
  const vol = o.vol ?? 0.5;
  const rise = o.rise ?? 0.2;
  const v = o.vowel ?? 0;
  const formants: [number, number, number][] = [
    [700 - 350 * v, 4, 1],
    [1200 - 450 * v, 5, 0.6],
    [2600 - 400 * v, 6, 0.25],
  ];
  for (const [freq, q, lv] of formants) {
    const s = a.createBufferSource();
    s.buffer = noiseBuf;
    s.loop = true;
    const f = a.createBiquadFilter();
    f.type = "bandpass";
    f.Q.value = q;
    f.frequency.setValueAtTime(freq, t);
    if (o.sweep) {
      f.frequency.exponentialRampToValueAtTime(freq * 1.5, t + dur * 0.45);
      f.frequency.exponentialRampToValueAtTime(freq * 0.9, t + dur);
    }
    const env = a.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(vol * lv * 3, t + rise);
    env.gain.setValueAtTime(vol * lv * 3, t + Math.max(rise, dur * 0.55));
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const flutter = a.createGain();
    flutter.gain.value = 0.75;
    const lfo = a.createOscillator();
    const lg = a.createGain();
    lfo.frequency.value = 3 + Math.random() * 5;
    lg.gain.value = 0.25;
    lfo.connect(lg).connect(flutter.gain);
    s.connect(f).connect(flutter).connect(env).connect(fxBus!);
    s.start(t, Math.random() * 1.5);
    s.stop(t + dur + 0.05);
    lfo.start(t);
    lfo.stop(t + dur + 0.05);
  }
}

// ------------------------------------------------------------ the announcer's voice

let voice: SpeechSynthesisVoice | null | undefined;
const PREFERRED = ["Daniel", "Google UK English Male", "Microsoft Guy", "Microsoft David", "Alex", "Aaron", "Arthur", "Google US English"];

function pickVoice() {
  const all = window.speechSynthesis?.getVoices() ?? [];
  if (!all.length) return undefined;
  for (const name of PREFERRED) {
    const v = all.find((x) => x.name.startsWith(name));
    if (v) return v;
  }
  return all.find((x) => x.lang.startsWith("en")) ?? null;
}
if (typeof window !== "undefined" && window.speechSynthesis) {
  window.speechSynthesis.addEventListener?.("voiceschanged", () => (voice = pickVoice()));
}

/** The arena announcer says a line (synthesized speech), ducking the music under it. */
export function say(text: string, o: { pitch?: number; rate?: number; volume?: number; delay?: number } = {}) {
  if (!live() || !window.speechSynthesis) return;
  const go = () => {
    if (!live()) return;
    if (voice === undefined) voice = pickVoice();
    const u = new SpeechSynthesisUtterance(text);
    if (voice) u.voice = voice;
    u.lang = voice?.lang ?? "en-US";
    u.pitch = o.pitch ?? 0.55;
    u.rate = o.rate ?? 0.95;
    u.volume = o.volume ?? 1;
    const a = live();
    if (a && duck) duck.gain.setTargetAtTime(0.35, a.currentTime, 0.05);
    const up = () => {
      const c = live();
      if (c && duck) duck.gain.setTargetAtTime(1, c.currentTime, 0.3);
    };
    u.onend = up;
    u.onerror = up;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  };
  if (o.delay) setTimeout(go, o.delay);
  else go();
}
