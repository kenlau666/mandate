// Background music: two original chiptune loops played by a small step
// sequencer on the WebAudio music bus. "menu" is the calm garage loop; "battle"
// drives the round, and intensity 2 (the last minute) speeds it up and adds hats.
// Pauses while the tab is hidden, the MUSIC toggle is off or audio is locked.

import { live, musicOn, noise, tone } from "./audio";

export type Track = "menu" | "battle";

const _ = null;
type Bar = (number | null)[];

/** MIDI note to Hz. */
const hz = (m: number) => 440 * 2 ** ((m - 69) / 12);

interface Song {
  bpm: number;
  chords: number[][]; // per bar, low to high
  bass: (bar: number, step: number) => number | null;
  lead: Bar[];
  leadType: "pulse25" | "pulse12" | "triangle" | "square";
  drums: (step: number, intensity: number) => { kick?: boolean; snare?: boolean; hat?: boolean; open?: boolean };
}

const SONGS: Record<Track, Song> = {
  // A minor, four bars: Am F G E. Pumping octave bass, a hooky pulse lead.
  battle: {
    bpm: 148,
    chords: [
      [57, 60, 64, 69],
      [53, 57, 60, 65],
      [55, 59, 62, 67],
      [52, 56, 59, 64],
    ],
    bass: (bar, step) => (step % 2 ? null : [33, 29, 31, 28][bar] + (step % 4 === 2 ? 12 : 0)),
    lead: [
      [69, _, 72, _, 76, _, 74, 72, 74, _, 72, _, 69, _, _, _],
      [65, _, 69, _, 72, _, 74, 72, _, _, 69, _, 65, _, 67, _],
      [67, _, 71, _, 74, _, 76, 74, _, 74, 76, _, 79, _, _, _],
      [76, _, 75, _, 76, _, 71, _, 68, _, 71, _, 76, _, 74, _],
    ],
    leadType: "pulse25",
    drums: (s, i) => ({
      kick: s % 8 === 0 || (i >= 2 && s % 8 === 6),
      snare: s % 8 === 4,
      hat: i >= 2 ? true : s % 2 === 0,
      open: s % 8 === 6 && i < 2,
    }),
  },
  // C major, laid back: C Am F G. Triangle melody, soft beat.
  menu: {
    bpm: 104,
    chords: [
      [60, 64, 67, 72],
      [57, 60, 64, 69],
      [53, 57, 60, 65],
      [55, 59, 62, 67],
    ],
    bass: (bar, step) => (step === 0 || step === 6 || step === 10 ? [36, 33, 29, 31][bar] : null),
    lead: [
      [76, _, _, _, 79, _, _, _, 77, _, 76, _, 74, _, _, _],
      [72, _, _, _, 76, _, _, _, 74, _, 72, _, 69, _, _, _],
      [69, _, 72, _, 77, _, _, _, 76, _, 74, _, 72, _, _, _],
      [71, _, _, _, 74, _, _, _, 79, _, 77, _, 74, _, _, _],
    ],
    leadType: "triangle",
    drums: (s) => ({ kick: s === 0 || s === 10, snare: s === 8, hat: s % 4 === 2 }),
  },
};

let track: Track | null = null;
let intensity = 1;
let step = 0;
let next = 0;
let timer: ReturnType<typeof setInterval> | null = null;

function play(song: Song, s: number, t: number, sixteenth: number) {
  const bar = Math.floor(s / 16) % 4;
  const st = s % 16;
  const loop = Math.floor(s / 64);
  const m = "music" as const;
  const b = song.bass(bar, st);
  if (b !== null) tone(hz(b), sixteenth * 1.8, { type: track === "battle" ? "pulse12" : "triangle", when: t, vol: track === "battle" ? 0.32 : 0.45, bus: m });
  // The arpeggio: chord tones in 16ths (battle) or 8ths (menu).
  const arpEvery = track === "battle" ? 1 : 2;
  if (st % arpEvery === 0 && (track === "menu" || intensity >= 1)) {
    const ch = song.chords[bar];
    const n = ch[(st / arpEvery) % ch.length] + (track === "battle" ? 12 : 0);
    tone(hz(n), sixteenth * 0.9, { type: "pulse12", when: t, vol: track === "battle" ? 0.08 : 0.07, bus: m });
  }
  // The lead sits out at intensity 0 (waiting) and every other loop on the menu.
  const leadOn = track === "battle" ? intensity >= 1 : loop % 2 === 1;
  const ln = song.lead[bar][st];
  if (leadOn && ln !== null) {
    const up = track === "battle" && intensity >= 2 ? 12 : 0;
    tone(hz(ln + up), sixteenth * 1.7, { type: song.leadType, when: t, vol: track === "battle" ? 0.16 : 0.22, bus: m, vibrato: 0.006 });
  }
  const d = song.drums(st, intensity);
  if (d.kick) tone(150, 0.14, { type: "sine", slide: 42, when: t, vol: 0.75, bus: m });
  if (d.snare && (track === "menu" || intensity >= 1)) {
    noise(0.13, { when: t, vol: 0.32, filter: "highpass", freq: 1500, bus: m });
    tone(190, 0.08, { type: "triangle", when: t, vol: 0.3, bus: m });
  }
  if (d.hat) noise(d.open ? 0.12 : 0.035, { when: t, vol: track === "battle" ? 0.12 : 0.07, filter: "highpass", freq: 7000, bus: m });
  if (track === "battle" && intensity >= 2 && st === 0 && bar === 0) noise(1.2, { when: t, vol: 0.18, filter: "highpass", freq: 4000, bus: m });
}

function pump() {
  const a = live();
  if (!a || !track || !musicOn() || document.hidden) {
    next = 0;
    return;
  }
  const song = SONGS[track];
  const sixteenth = 60 / (song.bpm * (track === "battle" && intensity >= 2 ? 1.1 : 1)) / 4;
  if (next < a.currentTime) next = a.currentTime + 0.06;
  while (next < a.currentTime + 0.2) {
    play(song, step, next, sixteenth);
    next += sixteenth;
    step = (step + 1) % 128;
  }
}

/** Set what's playing: a track and its intensity (0 waiting, 1 fighting, 2 last minute), or null for silence. */
export function music(t: Track | null, i = 1) {
  if (t !== track) {
    step = 0;
    next = 0;
  }
  track = t;
  intensity = i;
  if (!timer && typeof window !== "undefined") timer = setInterval(pump, 40);
}
