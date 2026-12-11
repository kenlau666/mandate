import { useCallback, useMemo, useRef, useState } from "react";

// Big moments: announcer text that slams in, numbers that float up from a
// fighter, and confetti. Each is a hook that returns what to render and a
// function to trigger it.

let seq = 0;

export type Tone = "gold" | "red" | "cyan" | "pink" | "white";

export function useAnnouncer() {
  const [items, setItems] = useState<{ id: number; text: string; sub?: string; tone: Tone; big: boolean }[]>([]);
  const announce = useCallback((text: string, opts: { sub?: string; tone?: Tone; big?: boolean; ms?: number } = {}) => {
    const id = ++seq;
    setItems((xs) => [...xs.slice(-1), { id, text, sub: opts.sub, tone: opts.tone ?? "gold", big: opts.big ?? true }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), opts.ms ?? 1900);
  }, []);
  const node = (
    <div className="announcer" aria-live="polite">
      {items.map((x) => (
        <div key={x.id} className={`announce tone-${x.tone} ${x.big ? "big" : "small"}`}>
          <div className="a-text" data-text={x.text}>
            {x.text}
          </div>
          {x.sub && <div className="a-sub">{x.sub}</div>}
        </div>
      ))}
    </div>
  );
  return { node, announce };
}

export function useFloaters() {
  const [items, setItems] = useState<{ id: number; text: string; tone: Tone; x: number }[]>([]);
  const float = useCallback((text: string, tone: Tone = "gold") => {
    const id = ++seq;
    setItems((xs) => [...xs.slice(-5), { id, text, tone, x: 20 + Math.random() * 60 }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), 1800);
  }, []);
  const node = (
    <div className="floaters">
      {items.map((x) => (
        <span key={x.id} className={`floater tone-${x.tone}`} style={{ left: `${x.x}%` }}>
          {x.text}
        </span>
      ))}
    </div>
  );
  return { node, float };
}

/** A burst of coins or sparks out of a point (CSS only). */
export function useBursts() {
  const [items, setItems] = useState<{ id: number; kind: "coins" | "sparks" }[]>([]);
  const burst = useCallback((kind: "coins" | "sparks") => {
    const id = ++seq;
    setItems((xs) => [...xs.slice(-2), { id, kind }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), 1200);
  }, []);
  const node = (
    <div className="bursts">
      {items.map((b) => (
        <div key={b.id} className={`burst ${b.kind}`}>
          {Array.from({ length: b.kind === "coins" ? 12 : 16 }, (_, i) => {
            const a = (i / (b.kind === "coins" ? 12 : 16)) * Math.PI * 2;
            const d = 60 + Math.random() * 60;
            return <i key={i} style={{ "--dx": `${Math.cos(a) * d}px`, "--dy": `${Math.sin(a) * d - 30}px`, animationDelay: `${Math.random() * 80}ms` } as React.CSSProperties} />;
          })}
        </div>
      ))}
    </div>
  );
  return { node, burst };
}

export function Confetti({ gold = false }: { gold?: boolean }) {
  const bits = useMemo(
    () =>
      Array.from({ length: 140 }, (_, i) => ({
        left: Math.random() * 100,
        delay: Math.random() * 2.5,
        dur: 2.6 + Math.random() * 2.4,
        rot: Math.random() * 720 - 360,
        color: gold ? ["#FFD23F", "#FFB800", "#FFF1A8"][i % 3] : ["#FFD23F", "#FF2E63", "#18C8FF", "#7CFF6B", "#B84DFF", "#FF5A1F"][i % 6],
        coin: gold && i % 3 === 0,
      })),
    [gold],
  );
  return (
    <div className="confetti" aria-hidden>
      {bits.map((b, i) => (
        <i
          key={i}
          className={b.coin ? "coin" : ""}
          style={{ left: `${b.left}%`, background: b.color, animationDelay: `${b.delay}s`, animationDuration: `${b.dur}s`, "--rot": `${b.rot}deg` } as React.CSSProperties}
        />
      ))}
    </div>
  );
}

/** Shake an element: returns a ref and a trigger. */
export function useShake<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const shake = useCallback((hard = false) => {
    const el = ref.current;
    if (!el) return;
    el.classList.remove("shake", "shake-hard");
    void el.offsetWidth;
    el.classList.add(hard ? "shake-hard" : "shake");
  }, []);
  return { ref, shake };
}
