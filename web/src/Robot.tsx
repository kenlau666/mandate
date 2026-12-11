import { memo } from "react";

import type { Style } from "./arena-api";

// The fighters, as pixel sprites: one per playbook style, painted in the
// corner's colour. Each map is a grid of letters:
//   K ink · C body (the colour given) · D dark visor · W white · Y gold
//   E eyes (coloured by mood) · P pink antenna · F flame (flickers) · . empty
// Moods colour the eyes; the CSS on the wrapper moves the body.

export type Mood = "idle" | "think" | "attack" | "hit" | "win" | "ko";

const INK = "#0A0618";

const SPRITES: Record<Style, string[]> = {
  momentum: [
    "......PP........",
    "......KK........",
    "..KKKKKKKKKKKK..",
    ".KCCCCCCCCCCCCK.",
    ".KCDDDDDDDDDDCK.",
    ".KCDEEDDDDEEDCK.",
    ".KCDDDDDDDDDDCK.",
    ".KCCCCWWWWCCCCK.",
    "..KKKKKKKKKKKK..",
    "WKKCCCCCYCCCCKKW",
    "WKCCCCCYYCCCCCKW",
    ".KCCCCYYYYCCCCK.",
    ".KCCCCCCYYCCCCK.",
    ".KCCCCCCYCCCCCK.",
    "..KKKKKKKKKKKK..",
    "...KWWK..KWWK...",
    "...KWWK..KWWK...",
    "..FFFFF..FFFFF..",
  ],
  dip: [
    "..WW..........WW..",
    ".WEEW........WEEW.",
    "..WW..........WW..",
    "...K..........K...",
    "....K........K....",
    "......KKKKKK......",
    "....KKCCCCCCKK....",
    "...KCCCKCCKCCCK...",
    "WW.KCCCKCCKCCCK.WW",
    "WWKCCCCKCCKCCCCKWW",
    "..KCCCCKCCKCCCCK..",
    "..KWWWWWWWWWWWWK..",
    "..KKKKKKKKKKKKKK..",
    "..K..K......K..K..",
  ],
  steady: [
    "......PP........",
    ".......K........",
    "....KKKKKK......",
    "...KCCCCCCK.....",
    "...KCDEEDCKKKKKK",
    "...KCCCCCCKWWWWK",
    "..KKKKKKKKKKKKKK",
    ".KCCCCCCCCCCCCK.",
    "KCCCCCCCCCCCCCCK",
    "KCCYCCCCCCCCYCCK",
    "KCCCCCCCCCCCCCCK",
    ".KKKKKKKKKKKKKK.",
    "KDWDWDWDWDWDWDWK",
    ".KKKKKKKKKKKKKK.",
  ],
  degen: [
    ".....Y.YY.Y.....",
    ".....YYYYYY.....",
    ".......KK.......",
    "......KCCK......",
    ".....KCCCCK.....",
    ".....KWWWWK.....",
    "....KWWDDWWK....",
    "....KWDEEDWK....",
    "....KWDEEDWK....",
    "....KWWDDWWK....",
    "....KWWWWWWK....",
    "....KCCCCCCK....",
    "...KKWWYWWWKK...",
    "..KCKWYYYWWKCK..",
    ".KCCKWWYWWWKCCK.",
    ".KCCKKKKKKKKCCK.",
    ".KKK..KFFK..KKK.",
    "......FYYF......",
    ".......FF.......",
  ],
};

const EYES: Record<Mood, string> = {
  idle: "#FFD23F",
  think: "#B266FF",
  attack: "#FF3B5C",
  hit: "#FFFFFF",
  win: "#7CFF6B",
  ko: "#3A2A6B",
};

const PALETTE = (color: string, mood: Mood): Record<string, string> => ({
  K: INK,
  C: color,
  D: "#1B1036",
  W: "#FFFFFF",
  Y: "#FFD23F",
  E: EYES[mood],
  P: "#FF7BD5",
  F: "#FF9F1C",
});

/** One path per colour, so a fighter is a handful of DOM nodes. */
function paths(rows: string[], pal: Record<string, string>) {
  const by: Record<string, string> = {};
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const c = row[x];
      if (c === ".") continue;
      by[c] = (by[c] ?? "") + `M${x} ${y}h1v1h-1z`;
    }
  });
  return Object.entries(by).map(([c, d]) => <path key={c} d={d} fill={pal[c]} className={c === "F" ? "flame" : c === "E" ? "eyes" : undefined} />);
}

export const Robot = memo(function Robot({ style: wanted, color, mood = "idle", flip = false, size = 180 }: { style: Style; color: string; mood?: Mood; flip?: boolean; size?: number }) {
  const style: Style = wanted in SPRITES ? wanted : "steady";
  const rows = SPRITES[style];
  const w = Math.max(...rows.map((r) => r.length));
  const h = rows.length;
  // Fit the sprite into a size × 1.1·size box (what the layouts were made for), centred at the bottom.
  const vbW = Math.max(w, h / 1.1) + 1;
  const vbH = vbW * 1.1;
  const ox = (vbW - w) / 2;
  const oy = vbH - h - 0.7;
  return (
    <svg
      className={`robot sprite mood-${mood}`}
      viewBox={`0 0 ${vbW} ${vbH}`}
      width={size}
      height={size * 1.1}
      shapeRendering="crispEdges"
      style={{ transform: flip ? "scaleX(-1)" : undefined, overflow: "visible" }}
      aria-hidden
    >
      <rect x={ox + 1} y={vbH - 0.7} width={w - 2} height={0.6} fill="rgba(10,6,24,.45)" />
      <g transform={`translate(${ox} ${oy})`}>{paths(rows, PALETTE(color, mood))}</g>
    </svg>
  );
});

/** Corner colours: red corner (A), blue corner (B). */
export const CORNER = { a: "#FF3B5C", b: "#2EC4FF" } as const;
