// Arcade sound effects, synthesised with WebAudio (no files). The engine,
// the SOUND toggle and the gesture unlock live in audio.ts.

import { crowd, noise, say, tone } from "./audio";

export { audioStatus, justUnlocked, musicOn, setMusic, setSfx, sfxOn, unlock, useAudioStatus } from "./audio";

const coinPing = (at = 0, vol = 0.32) => {
  tone(988, 0.08, { type: "pulse25", at, vol });
  tone(1319, 0.32, { type: "pulse25", at: at + 0.07, vol });
};

/** Voice lines are throttled so a busy round doesn't talk over itself. */
let lastLine = 0;
const line = (text: string, gapMs = 4000, o?: Parameters<typeof say>[1]) => {
  if (Date.now() - lastLine < gapMs) return;
  lastLine = Date.now();
  say(text, o);
};

export const sfx = {
  click: () => tone(880, 0.05, { type: "pulse25", vol: 0.25 }),
  tick: () => tone(1760, 0.05, { type: "square", vol: 0.35 }),
  coin: () => coinPing(),

  /** A countdown beep: 3, 2, 1 low, then the high "go". */
  beep: (go = false) => tone(go ? 1568 : 784, go ? 0.5 : 0.18, { type: "square", vol: 0.45 }),

  // ---- orders
  /** A buy order goes out: a rising laser with a punch. */
  buy: () => {
    tone(220, 0.22, { type: "sawtooth", slide: 1320, vol: 0.38 });
    tone(110, 0.12, { type: "square", slide: 55, vol: 0.5 });
    noise(0.12, { vol: 0.3, filter: "highpass", freq: 2000 });
    crowd(0.9, { vol: 0.16, rise: 0.08 });
  },
  /** A sell order goes out: a falling laser with a punch. */
  sell: () => {
    tone(1500, 0.25, { type: "sawtooth", slide: 160, vol: 0.38 });
    tone(110, 0.12, { type: "square", slide: 55, vol: 0.5 });
    noise(0.12, { vol: 0.3, filter: "highpass", freq: 2000 });
    crowd(0.9, { vol: 0.16, rise: 0.08 });
  },
  cancel: () => {
    tone(660, 0.08, { type: "pulse25", vol: 0.3 });
    tone(440, 0.14, { type: "pulse25", at: 0.08, vol: 0.3 });
  },
  zap: () => {
    tone(1400, 0.18, { type: "sawtooth", slide: 180, vol: 0.4 });
    noise(0.12, { vol: 0.25 });
  },
  /** An order filled: the till rings and the crowd cheers. */
  fill: () => {
    noise(0.05, { vol: 0.4, filter: "bandpass", freq: 3000, q: 2 });
    for (const [f, at] of [
      [2093, 0.04],
      [2637, 0.04],
      [3136, 0.06],
    ])
      tone(f, 0.7, { type: "sine", at, vol: 0.22 });
    coinPing(0.12, 0.3);
    coinPing(0.3, 0.22);
    crowd(1.6, { vol: 0.35, rise: 0.12 });
  },
  /** Refunded or blocked: a thud and an "ohh" from the crowd. */
  block: () => {
    tone(110, 0.25, { type: "sawtooth", vol: 0.5 });
    tone(116, 0.25, { type: "square", vol: 0.3 });
    crowd(1.2, { vol: 0.22, vowel: 1, sweep: true, rise: 0.15, at: 0.05 });
  },
  shout: () => {
    tone(523, 0.09, { type: "triangle", vol: 0.5 });
    tone(784, 0.16, { type: "triangle", at: 0.09, vol: 0.5 });
    crowd(0.8, { vol: 0.14, rise: 0.06 });
  },
  whoosh: () => noise(0.45, { vol: 0.45, filter: "bandpass", freq: 300, to: 4000, q: 0.8, attack: 0.15 }),
  /** A bot is thinking: a quiet computer burble. */
  think: () => {
    for (let i = 0; i < 7; i++) tone(600 + Math.floor(Math.random() * 8) * 110, 0.05, { type: "pulse12", at: i * 0.07, vol: 0.12 });
  },
  merge: () => [660, 880, 1100].forEach((f, i) => tone(f, 0.09, { type: "pulse25", at: i * 0.05, vol: 0.22 })),

  /** The lead changes hands: a riser and the crowd goes "ooh". */
  leadChange: (name?: string) => {
    noise(0.6, { vol: 0.3, filter: "bandpass", freq: 400, to: 3500, q: 1.2, attack: 0.4 });
    crowd(1.6, { vol: 0.34, vowel: 1, sweep: true, rise: 0.25 });
    if (name) line(`${name} takes the lead!`, 12_000, { delay: 350 });
  },

  // ---- the round
  bell: () => {
    for (const at of [0, 0.35, 0.7]) {
      tone(1046, 1.2, { type: "sine", at, vol: 0.6 });
      tone(2093, 0.8, { type: "sine", at, vol: 0.25 });
      tone(3136, 0.5, { type: "sine", at, vol: 0.12 });
    }
  },
  fight: () => {
    noise(0.5, { vol: 0.5, filter: "lowpass", freq: 3000, to: 300 });
    tone(196, 0.5, { type: "sawtooth", slide: 98, vol: 0.5 });
    tone(392, 0.3, { type: "square", at: 0.05, vol: 0.3 });
  },
  /** "Round one… Fight!": beeps, the voice, and the crowd going up. */
  roundStart: () => {
    tone(784, 0.18, { type: "square", vol: 0.45 });
    tone(784, 0.18, { type: "square", at: 0.5, vol: 0.45 });
    say("Round one", { rate: 0.9 });
    setTimeout(() => {
      sfx.beep(true);
      sfx.fight();
      crowd(2.4, { vol: 0.5, rise: 0.15 });
      say("Fight!", { rate: 1, pitch: 0.6 });
    }, 1100);
  },
  lastCall: () => {
    sfx.whoosh();
    tone(880, 0.15, { type: "square", vol: 0.35 });
    tone(880, 0.15, { type: "square", at: 0.2, vol: 0.35 });
    line("Last call! No more orders.", 0);
  },
  grace: () => {
    sfx.bell();
    crowd(2.8, { vol: 0.5, rise: 0.2 });
    line("Ding ding ding!", 0, { rate: 1.05 });
  },
  /** The settle lands: a boom, the bell and a roar. */
  ko: (tie = false) => {
    tone(80, 0.9, { type: "sine", slide: 30, vol: 0.9 });
    noise(0.9, { vol: 0.6, filter: "lowpass", freq: 2500, to: 120 });
    tone(1600, 0.9, { type: "sawtooth", slide: 120, vol: 0.25, at: 0.05 });
    setTimeout(() => sfx.bell(), 300);
    crowd(3.2, { vol: 0.6, rise: 0.15, at: 0.2 });
    line(tie ? "Draw!" : "K. O.!", 0, { rate: 0.85, pitch: 0.45, delay: 250 });
  },
  win: () => [523, 659, 784, 1046, 784, 1046].forEach((f, i) => tone(f, 0.22, { type: "pulse25", at: i * 0.12, vol: 0.4 })),
  lose: () => [392, 370, 349, 262].forEach((f, i) => tone(f, 0.4, { type: "triangle", at: i * 0.3, vol: 0.5 })),
  /** Payday: a cascade of coins, a fanfare and the crowd. */
  payday: (text?: string) => {
    for (let i = 0; i < 14; i++) coinPing(i * 0.09 + Math.random() * 0.03, 0.18 + Math.random() * 0.08);
    [523, 659, 784, 1046, 0, 784, 1046, 1318].forEach((f, i) => f && tone(f, i === 7 ? 0.8 : 0.2, { type: "pulse25", at: 0.3 + i * 0.13, vol: 0.38, vibrato: i === 7 ? 0.02 : 0 }));
    crowd(3.5, { vol: 0.55, rise: 0.3 });
    if (text) line(text, 0, { delay: 1400 });
  },

  /**
   * "Here comes a new challenger!": an alarm siren, a hit, and the announcer
   * says it. Our own sting and a synthesized voice, not a clip from any game.
   */
  challenger: () => {
    for (let i = 0; i < 6; i++) tone(i % 2 ? 660 : 880, 0.16, { type: "sawtooth", at: i * 0.17, vol: 0.28 });
    tone(110, 0.6, { type: "square", at: 1.05, slide: 55, vol: 0.5 });
    noise(0.5, { at: 1.05, vol: 0.45, filter: "lowpass", freq: 4000, to: 200 });
    crowd(2.2, { vol: 0.4, rise: 0.25, at: 1.0 });
    say("Here comes a new challenger!", { rate: 0.92, pitch: 0.5, delay: 1050 });
  },
};
