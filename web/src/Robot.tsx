import type { Style } from "./arena-api";

// The fighters: one robot per playbook style, painted in its corner's colour.
// Moods change the eyes (and the CSS on the wrapper moves the body).

export type Mood = "idle" | "think" | "attack" | "hit" | "win" | "ko";

const INK = "#0a0518";

function Eyes({ mood, cx1, cx2, cy, r = 9 }: { mood: Mood; cx1: number; cx2: number; cy: number; r?: number }) {
  if (mood === "ko")
    return (
      <g stroke={INK} strokeWidth={5} strokeLinecap="round">
        {[cx1, cx2].map((x) => (
          <g key={x}>
            <line x1={x - r} y1={cy - r} x2={x + r} y2={cy + r} />
            <line x1={x + r} y1={cy - r} x2={x - r} y2={cy + r} />
          </g>
        ))}
      </g>
    );
  if (mood === "win")
    return (
      <g fill="#FFD23F" stroke={INK} strokeWidth={3}>
        {[cx1, cx2].map((x) => (
          <path key={x} d={star(x, cy, r + 3, (r + 3) / 2.4)} />
        ))}
      </g>
    );
  if (mood === "attack")
    return (
      <g>
        {[cx1, cx2].map((x, i) => (
          <g key={x}>
            <circle cx={x} cy={cy} r={r} fill="#fff" stroke={INK} strokeWidth={3} />
            <circle cx={x + (i ? -2 : 2)} cy={cy + 1} r={r / 2.2} fill="#FF2E63" />
            <line x1={x - r - 3} y1={cy - r - (i ? -2 : 6)} x2={x + r + 3} y2={cy - r - (i ? 6 : -2)} stroke={INK} strokeWidth={5} strokeLinecap="round" />
          </g>
        ))}
      </g>
    );
  const look = mood === "think" ? -4 : 0;
  return (
    <g>
      {[cx1, cx2].map((x) => (
        <g key={x}>
          <circle cx={x} cy={cy} r={r} fill="#fff" stroke={INK} strokeWidth={3} />
          <circle className="pupil" cx={x + (mood === "think" ? 3 : 0)} cy={cy + look} r={r / 2.1} fill={INK} />
          <circle cx={x + 2} cy={cy - 3 + look} r={r / 6} fill="#fff" />
        </g>
      ))}
      {mood === "hit" && <path d={`M${cx1 - 14} ${cy - r - 10} l10 6 M${cx2 + 14} ${cy - r - 10} l-10 6`} stroke={INK} strokeWidth={4} strokeLinecap="round" />}
    </g>
  );
}

function star(cx: number, cy: number, R: number, r: number) {
  let d = "";
  for (let i = 0; i < 10; i++) {
    const a = (Math.PI / 5) * i - Math.PI / 2;
    const rr = i % 2 ? r : R;
    d += `${i ? "L" : "M"}${(cx + rr * Math.cos(a)).toFixed(1)} ${(cy + rr * Math.sin(a)).toFixed(1)}`;
  }
  return `${d}Z`;
}

function Mouth({ mood, cx, cy, w = 26 }: { mood: Mood; cx: number; cy: number; w?: number }) {
  if (mood === "win" || mood === "attack") return <path d={`M${cx - w / 2} ${cy} Q${cx} ${cy + 16} ${cx + w / 2} ${cy}Z`} fill={INK} />;
  if (mood === "ko" || mood === "hit") return <path d={`M${cx - w / 2} ${cy + 8} Q${cx} ${cy - 6} ${cx + w / 2} ${cy + 8}`} stroke={INK} strokeWidth={4} fill="none" strokeLinecap="round" />;
  if (mood === "think") return <circle cx={cx + 6} cy={cy + 3} r={4} fill={INK} />;
  return (
    <g>
      <rect x={cx - w / 2} y={cy - 4} width={w} height={10} rx={3} fill={INK} />
      {[0, 1, 2].map((i) => (
        <rect key={i} x={cx - w / 2 + 3 + i * (w / 3)} y={cy - 4} width={w / 3 - 6} height={5} fill="#fff" />
      ))}
    </g>
  );
}

export function Robot({ style: wanted, color, mood = "idle", flip = false, size = 180 }: { style: Style; color: string; mood?: Mood; flip?: boolean; size?: number }) {
  const style: Style = (["momentum", "dip", "steady", "degen"] as const).includes(wanted) ? wanted : "steady";
  const s = { stroke: INK, strokeWidth: 4, strokeLinejoin: "round" as const };
  const dark = `color-mix(in srgb, ${color} 55%, ${INK})`;
  const light = `color-mix(in srgb, ${color} 55%, #fff)`;
  return (
    <svg className={`robot mood-${mood}`} viewBox="0 0 200 220" width={size} height={size * 1.1} style={{ transform: flip ? "scaleX(-1)" : undefined, overflow: "visible" }} aria-hidden>
      <ellipse cx={100} cy={212} rx={62} ry={8} fill="rgba(0,0,0,.45)" />
      {style === "momentum" && (
        <g>
          {/* Racer: swept antenna, booster, lightning stripe */}
          <path d="M150 120 l30 -8 l-6 22 z" fill="#FFD23F" {...s} className="flame" />
          <path d="M60 52 L44 14 L72 44" fill={light} {...s} />
          <rect x={58} y={110} width={84} height={70} rx={18} fill={color} {...s} />
          <path d="M92 118 l14 0 l-10 22 l14 0 l-24 30 l6 -22 l-12 0z" fill="#FFD23F" {...s} strokeWidth={3} />
          <path d="M44 60 Q100 30 160 60 L166 106 Q100 122 36 106Z" fill={color} {...s} />
          <path d="M52 70 Q100 52 152 70 L154 96 Q100 108 48 96Z" fill={INK} />
          <Eyes mood={mood} cx1={80} cx2={122} cy={82} r={10} />
          <rect x={30} y={124} width={26} height={16} rx={8} fill={dark} {...s} className="arm-l" />
          <rect x={144} y={124} width={26} height={16} rx={8} fill={dark} {...s} className="arm-r" />
          <rect x={70} y={178} width={20} height={26} rx={6} fill={dark} {...s} />
          <rect x={110} y={178} width={20} height={26} rx={6} fill={dark} {...s} />
          <Mouth mood={mood} cx={101} cy={100} w={22} />
        </g>
      )}
      {style === "dip" && (
        <g>
          {/* Clawbot: wide shell, pincers, eye stalks */}
          <line x1={76} y1={70} x2={70} y2={40} {...s} />
          <line x1={124} y1={70} x2={130} y2={40} {...s} />
          <Eyes mood={mood} cx1={70} cx2={130} cy={36} r={13} />
          <path d="M28 150 Q100 40 172 150 Q100 176 28 150Z" fill={color} {...s} />
          <path d="M50 140 Q100 80 150 140" fill="none" stroke={light} strokeWidth={8} strokeLinecap="round" />
          <g className="arm-l">
            <path d="M34 140 L8 110" {...s} strokeWidth={8} />
            <path d="M8 110 l-10 -26 q22 -4 26 16 l-8 4 q-2 -8 -10 -8z" fill={dark} {...s} />
          </g>
          <g className="arm-r">
            <path d="M166 140 L192 110" {...s} strokeWidth={8} />
            <path d="M192 110 l10 -26 q-22 -4 -26 16 l8 4 q2 -8 10 -8z" fill={dark} {...s} />
          </g>
          {[52, 78, 122, 148].map((x) => (
            <path key={x} d={`M${x} 158 l-6 40`} {...s} strokeWidth={6} />
          ))}
          <Mouth mood={mood} cx={100} cy={132} w={34} />
        </g>
      )}
      {style === "steady" && (
        <g>
          {/* Tank: armoured box, treads, shield */}
          <rect x={40} y={176} width={120} height={30} rx={15} fill={dark} {...s} />
          {[56, 78, 100, 122, 144].map((x) => (
            <circle key={x} cx={x} cy={191} r={7} fill={light} {...s} strokeWidth={3} />
          ))}
          <rect x={48} y={96} width={104} height={84} rx={10} fill={color} {...s} />
          <rect x={60} y={34} width={80} height={66} rx={8} fill={color} {...s} />
          <rect x={68} y={46} width={64} height={30} rx={6} fill={INK} />
          <Eyes mood={mood} cx1={86} cx2={114} cy={61} r={9} />
          <line x1={100} y1={34} x2={100} y2={14} {...s} />
          <circle cx={100} cy={12} r={6} fill="#FF2E63" {...s} strokeWidth={3} className="beacon" />
          <path className="arm-l" d="M12 104 h34 v52 q-17 14 -34 0z" fill={light} {...s} />
          <rect className="arm-r" x={152} y={110} width={30} height={18} rx={9} fill={dark} {...s} />
          <rect x={70} y={120} width={60} height={12} rx={3} fill={dark} />
          <rect x={70} y={140} width={60} height={12} rx={3} fill={dark} />
          <Mouth mood={mood} cx={100} cy={88} w={30} />
        </g>
      )}
      {style === "degen" && (
        <g>
          {/* Rocket: nose cone, fins, flames, crown */}
          <path className="flame" d="M80 190 Q100 238 120 190 Q100 206 80 190Z" fill="#FFD23F" {...s} strokeWidth={3} />
          <path className="flame" d="M88 190 Q100 222 112 190Z" fill="#FF2E63" />
          <path d="M56 150 L28 196 L72 180Z" fill={dark} {...s} />
          <path d="M144 150 L172 196 L128 180Z" fill={dark} {...s} />
          <path d="M100 18 Q158 70 146 160 Q140 190 100 192 Q60 190 54 160 Q42 70 100 18Z" fill={color} {...s} />
          <path d="M80 4 l8 14 l12 -16 l12 16 l8 -14 l2 24 h-44z" fill="#FFD23F" {...s} strokeWidth={3} />
          <circle cx={100} cy={92} r={34} fill={INK} {...s} />
          <circle cx={100} cy={92} r={26} fill={light} opacity={0.25} />
          <Eyes mood={mood} cx1={86} cx2={114} cy={88} r={10} />
          <Mouth mood={mood} cx={100} cy={108} w={20} />
          <path className="arm-l" d="M52 120 q-30 -6 -36 -30" {...s} strokeWidth={8} fill="none" />
          <path className="arm-r" d="M148 120 q30 -6 36 -30" {...s} strokeWidth={8} fill="none" />
          <text x={100} y={156} textAnchor="middle" fontFamily="Bungee" fontSize={20} fill={INK}>
            $
          </text>
        </g>
      )}
    </svg>
  );
}

export const CORNER = { a: "#FF5A1F", b: "#18C8FF" } as const;
