import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { type DuelEvent, type DuelSnapshot, type FanSplit, type Side, arenaApi, watchDuel } from "./arena-api";
import { ada } from "./format";
import { CORNER, type Mood, Robot } from "./Robot";

// The OBS overlay (#/overlay/:id): a 1920×1080 browser source with a
// transparent page. Both bots, the score and who's ahead, the phase and the
// countdown to the bell, the latest moves, fans' tip alerts and the fan split.

const W = 1920;
const H = 1080;
const ALERT_MS = 6000;

const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Transparent html and body while the overlay is up. */
function useTransparentPage() {
  useLayoutEffect(() => {
    document.documentElement.classList.add("overlay-mode");
    return () => document.documentElement.classList.remove("overlay-mode");
  }, []);
}

/** The 1920×1080 stage, scaled to fit whatever size the browser source is. */
function useFit() {
  const [k, setK] = useState(1);
  useEffect(() => {
    const on = () => setK(Math.min(window.innerWidth / W, window.innerHeight / H));
    on();
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return k;
}

function useNow(offset: number) {
  const [now, setNow] = useState(Date.now() + offset);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() + offset), 250);
    return () => clearInterval(t);
  }, [offset]);
  return now;
}

/** The fans' split, polled; null whenever the server answers anything but 200. */
function useFanSplit(id: string) {
  const [split, setSplit] = useState<FanSplit | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => arenaApi.fanSplit(id).then((x) => live && setSplit(x));
    void load();
    const t = setInterval(load, 5000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [id]);
  return split;
}

const PHASE: Record<string, string> = {
  signing: "GETTING READY",
  lobby: "WAITING FOR A CHALLENGER",
  open: "TRADING",
  stretch: "FINAL STRETCH · SELL ONLY",
  closed: "ORDERS CLOSED",
  cutoff: "LAST CALL · LOCKED",
  grace: "DING! GRACE",
  bell: "SCORING",
  over: "K.O.",
};

export function Overlay({ id }: { id: string }) {
  useTransparentPage();
  const k = useFit();
  const [snap, setSnap] = useState<DuelSnapshot | null>(null);
  const [events, setEvents] = useState<DuelEvent[]>([]);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState("");
  const split = useFanSplit(id);

  useEffect(() => {
    let closed = false;
    arenaApi.duel(id).then(
      (r) => {
        if (closed) return;
        if (r.snapshot) {
          setSnap(r.snapshot);
          setOffset(r.snapshot.now - Date.now());
        }
        setEvents((xs) => {
          const ids = new Set(xs.map((x) => x.id));
          return [...r.events.filter((e) => !ids.has(e.id)), ...xs].sort((x, y) => x.id - y.id);
        });
      },
      () => setError("NO SUCH DUEL"),
    );
    const close = watchDuel(id, {
      snapshot: (s) => {
        setSnap(s);
        setOffset(s.now - Date.now());
      },
      feed: (e) => setEvents((xs) => (xs.some((x) => x.id === e.id) ? xs : [...xs, e])),
    });
    return () => {
      closed = true;
      close();
    };
  }, [id]);

  const now = useNow(offset);
  const alert = useTipAlerts(events, now);

  const leader = useMemo<Side | null>(() => {
    if (!snap) return null;
    if (snap.result) return snap.result.outcome === "tie" ? null : snap.result.outcome;
    const a = snap.sides.a?.scoreAda ?? 0;
    const b = snap.sides.b?.scoreAda ?? 0;
    return Math.abs(a - b) < 0.1 ? null : a > b ? "a" : "b";
  }, [snap]);

  const stage = (body: React.ReactNode) => (
    <div className="ov-fit">
      <div className="ov-stage" style={{ width: W, height: H, transform: `scale(${k})` }}>
        {body}
      </div>
    </div>
  );
  if (error) return stage(<div className="ov-note">{error}</div>);
  if (!snap) return stage(<div className="ov-note">LOADING…</div>);

  const bell = snap.bell;
  const left = bell ? bell - now : snap.lengthMs;
  const graceMs = snap.rules.graceMs ?? 0;
  const over = snap.state === "settling" || snap.state === "settled";
  const timer = over ? "K.O." : !bell ? mmss(snap.lengthMs) : left <= -graceMs ? "0:00" : left <= 0 ? mmss(left + graceMs) : mmss(left);
  const recent = [...events]
    .filter((e) => e.side && (e.kind === "trade" || e.kind === "decision" || e.kind === "fill" || e.kind === "skip"))
    .slice(-4)
    .reverse();
  const mood = (sd: Side): Mood => {
    if (over && snap.result) return snap.result.outcome === "tie" ? "idle" : snap.result.outcome === sd ? "win" : "ko";
    return snap.sides[sd]?.thinking ? "think" : leader === sd ? "attack" : "idle";
  };

  return stage(
    <>
      <div className="ov-top">
        <OvSide snap={snap} sd="a" lead={leader === "a"} mood={mood("a")} />
        <div className="ov-center">
          <div className={`ov-phase ${snap.phase}`}>{PHASE[snap.phase] ?? snap.phase.toUpperCase()}</div>
          <div className={`ov-timer ${left < 10_000 && left > 0 && !over ? "final" : ""}`}>{timer}</div>
          <div className="ov-lead">
            {over && snap.result
              ? snap.result.outcome === "tie"
                ? "DRAW!"
                : `${snap.sides[snap.result.outcome]?.agentName.toUpperCase()} WINS!`
              : leader
                ? `${snap.sides[leader]?.agentName.toUpperCase()} AHEAD`
                : snap.sides.b
                  ? "DEAD EVEN"
                  : ""}
          </div>
          <div className="ov-pot">
            POT <b>{ada(BigInt(snap.stake) * 2n, 0)}</b> tADA{(snap.viewers ?? 0) > 0 && <span> · 👀 {snap.viewers}</span>}
          </div>
        </div>
        <OvSide snap={snap} sd="b" lead={leader === "b"} mood={mood("b")} />
      </div>

      {split && <OvSplit split={split} snap={snap} now={now} />}

      <div className="ov-feed">
        <div className="ov-feed-title">
          <span className="live-dot-red" /> PLAY-BY-PLAY
        </div>
        {recent.length === 0 ? (
          <div className="ov-move muted">Sizing up the market…</div>
        ) : (
          recent.map((e) => (
            <div key={e.id} className={`ov-move corner-${e.side} ${e.kind}`}>
              <b>{snap.sides[e.side!]?.agentName ?? e.side}</b> {e.kind === "decision" ? <i>“{e.title}”</i> : e.title}
            </div>
          ))
        )}
      </div>

      {alert && (
        <div key={alert.id} className={`ov-alert corner-${alert.side ?? "a"}`}>
          <div className="ov-alert-head">💰 TIP FOR {(alert.side && snap.sides[alert.side]?.agentName.toUpperCase()) || "THE RING"}</div>
          <div className="ov-alert-body">{alert.title}</div>
        </div>
      )}
    </>,
  );
}

/** Tip events that arrived in the last few seconds, one at a time, ~6 s each. */
function useTipAlerts(events: DuelEvent[], now: number) {
  const shown = useRef(new Set<number>());
  const [queue, setQueue] = useState<DuelEvent[]>([]);
  const [current, setCurrent] = useState<{ e: DuelEvent; until: number } | null>(null);
  useEffect(() => {
    const fresh = events.filter((e) => e.kind === "tip" && !shown.current.has(e.id) && now - e.at < ALERT_MS);
    // Old tips (in the history when the page loads) never pop.
    for (const e of events) if (e.kind === "tip") shown.current.add(e.id);
    if (fresh.length) setQueue((q) => [...q, ...fresh]);
  }, [events]);
  useEffect(() => {
    if (current && Date.now() < current.until) return;
    if (queue.length) {
      setCurrent({ e: queue[0], until: Date.now() + ALERT_MS });
      setQueue((q) => q.slice(1));
    } else if (current) setCurrent(null);
  }, [now, queue, current]);
  return current?.e ?? null;
}

function OvSide({ snap, sd, lead, mood }: { snap: DuelSnapshot; sd: Side; lead: boolean; mood: Mood }) {
  const b = snap.sides[sd];
  if (!b)
    return (
      <div className={`ov-side corner-${sd} empty`}>
        <div className="ov-name">???</div>
      </div>
    );
  const stake = Number(snap.stake) / 1e6;
  const pnl = ((b.scoreAda - stake) / stake) * 100;
  return (
    <div className={`ov-side corner-${sd} ${lead ? "lead" : ""}`}>
      <div className="ov-bot">
        <Robot style={b.style} color={CORNER[sd]} mood={mood} flip={sd === "b"} size={150} />
      </div>
      <div className="ov-info">
        <div className="ov-name">
          {lead && <span className="crown" />}
          {b.agentName}
        </div>
        <div className="ov-score">
          {b.scoreAda.toFixed(2)} <small>SCORE</small>
        </div>
        <div className={`ov-pnl ${pnl >= 0 ? "up" : "down"}`}>
          {pnl >= 0 ? "▲" : "▼"} {Math.abs(pnl).toFixed(1)}%
          {b.stream && <span className="ov-live">● LIVE{b.stream.handle ? ` · ${b.stream.handle}` : ""}</span>}
        </div>
      </div>
    </div>
  );
}

/** The fans' split: how much tADA fans put behind each side, as one bar. */
function OvSplit({ split, snap, now }: { split: FanSplit; snap: DuelSnapshot; now: number }) {
  const a = Math.max(0, split.totals.a);
  const b = Math.max(0, split.totals.b);
  const pa = a + b > 0 ? (a / (a + b)) * 100 : 50;
  return (
    <div className="ov-split">
      <div className="ov-split-head">
        <span className="ca">
          {snap.sides.a?.agentName ?? "A"} · {a.toLocaleString("en-US", { maximumFractionDigits: 0 })} tADA ({split.count.a})
        </span>
        <span className="ov-split-title">FANS {!split.open ? "· CLOSED" : split.closesAt ? `· ${mmss(Math.max(0, split.closesAt - now))}` : "· OPEN"}</span>
        <span className="cb">
          ({split.count.b}) {b.toLocaleString("en-US", { maximumFractionDigits: 0 })} tADA · {snap.sides.b?.agentName ?? "B"}
        </span>
      </div>
      <div className="ov-split-bar">
        <i className="sa" style={{ width: `${pa}%` }} />
        <i className="sb" style={{ width: `${100 - pa}%` }} />
      </div>
    </div>
  );
}
