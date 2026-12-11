// Arcade sound effects, synthesised with WebAudio (no files). Off with one toggle.

const KEY = "brawl.sfx";
let ctx: AudioContext | null = null;
let master: GainNode | null = null;

export const sfxOn = () => localStorage.getItem(KEY) !== "off";
export const setSfx = (on: boolean) => localStorage.setItem(KEY, on ? "on" : "off");

function ac() {
  if (!sfxOn()) return null;
  if (!ctx) {
    try {
      ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
      master = ctx.createGain();
      master.gain.value = 0.22;
      master.connect(ctx.destination);
    } catch {
      return null;
    }
  }
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}
// Browsers start audio only after a gesture.
if (typeof window !== "undefined") window.addEventListener("pointerdown", () => ac(), { once: true });

function tone(freq: number, dur: number, opts: { type?: OscillatorType; at?: number; slide?: number; vol?: number } = {}) {
  const a = ac();
  if (!a || !master) return;
  const t = a.currentTime + (opts.at ?? 0);
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = opts.type ?? "square";
  o.frequency.setValueAtTime(freq, t);
  if (opts.slide) o.frequency.exponentialRampToValueAtTime(opts.slide, t + dur);
  g.gain.setValueAtTime(opts.vol ?? 0.6, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.02);
}

function noise(dur: number, at = 0, vol = 0.5) {
  const a = ac();
  if (!a || !master) return;
  const buf = a.createBuffer(1, a.sampleRate * dur, a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
  const s = a.createBufferSource();
  const g = a.createGain();
  g.gain.value = vol;
  s.buffer = buf;
  s.connect(g).connect(master);
  s.start(a.currentTime + at);
}

export const sfx = {
  click: () => tone(880, 0.05, { type: "square", vol: 0.3 }),
  zap: () => {
    tone(1400, 0.18, { type: "sawtooth", slide: 180, vol: 0.4 });
    noise(0.12, 0, 0.25);
  },
  coin: () => {
    tone(988, 0.08, { type: "square", vol: 0.35 });
    tone(1319, 0.28, { type: "square", at: 0.08, vol: 0.35 });
  },
  block: () => {
    tone(110, 0.25, { type: "sawtooth", vol: 0.5 });
    tone(116, 0.25, { type: "square", vol: 0.3 });
  },
  shout: () => {
    tone(523, 0.09, { type: "triangle" });
    tone(784, 0.16, { type: "triangle", at: 0.09 });
  },
  whoosh: () => noise(0.35, 0, 0.35),
  tick: () => tone(1760, 0.03, { type: "square", vol: 0.25 }),
  bell: () => {
    for (const at of [0, 0.35, 0.7]) {
      tone(1046, 1.2, { type: "sine", at, vol: 0.7 });
      tone(2093, 0.8, { type: "sine", at, vol: 0.25 });
      tone(3136, 0.5, { type: "sine", at, vol: 0.12 });
    }
  },
  fight: () => {
    noise(0.5, 0, 0.5);
    tone(196, 0.5, { type: "sawtooth", slide: 98, vol: 0.5 });
    tone(392, 0.3, { type: "square", at: 0.05, vol: 0.3 });
  },
  win: () => [523, 659, 784, 1046, 784, 1046].forEach((f, i) => tone(f, 0.22, { type: "square", at: i * 0.12, vol: 0.4 })),
  lose: () => [392, 370, 349, 262].forEach((f, i) => tone(f, 0.4, { type: "triangle", at: i * 0.3, vol: 0.5 })),
  challenger: () => [440, 0, 440, 0, 660].forEach((f, i) => f && tone(f, 0.12, { type: "square", at: i * 0.1, vol: 0.4 })),
};
