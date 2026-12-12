import { useEffect, useMemo, useRef, useState } from "react";

import { type Agent, type DuelBrief, type DuelEvent, type DuelSnapshot, type Side, type SideSnapshot, arenaApi, watchDuel } from "./arena-api";
import { FighterSelect } from "./Agents";
import { ada, errorMessage, short } from "./format";
import { Confetti, useAnnouncer, useBursts, useFloaters, useShake } from "./fx";
import { explorerTx } from "./owner";
import type { Player } from "./player";
import { CORNER, type Mood, Robot } from "./Robot";
import { music } from "./music";
import { say } from "./audio";
import { sfx, useAudioStatus } from "./sfx";
import { PredictPanel } from "./Predict";
import { FanBar, StreamPanel, StreamPlayer } from "./Stream";

const COMMANDS = [
  { text: "Sell everything", label: "DUMP IT!", icon: "A", tone: "red" },
  { text: "Buy the dip", label: "BUY DIP", icon: "B", tone: "white" },
  { text: "Hold, don't trade", label: "HOLD!", icon: "X", tone: "gold" },
  { text: "Go all in", label: "ALL IN", icon: "Y", tone: "cyan" },
  { text: "Cancel my orders", label: "CANCEL", icon: "C", tone: "ghost" },
];

/** Steps 2–4 for one duel: the lobby (challenge link, or accept), the live arena, the result. */
export function DuelPage(p: { id: string; player: Player | null; me: { pkh: string } | null; mode: "fake" | "real" | "off"; go: (hash: string) => void }) {
  const [brief, setBrief] = useState<DuelBrief | null>(null);
  const [snap, setSnap] = useState<DuelSnapshot | null>(null);
  const [events, setEvents] = useState<DuelEvent[]>([]);
  const [offset, setOffset] = useState(0);
  const [live, setLive] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let closed = false;
    setSnap(null);
    setEvents([]);
    arenaApi.duel(p.id).then(
      (r) => {
        if (closed) return;
        setBrief(r.duel);
        if (r.snapshot) {
          setSnap(r.snapshot);
          setOffset(r.snapshot.now - Date.now());
        }
        setEvents(r.events);
      },
      (e) => setError(errorMessage(e)),
    );
    const close = watchDuel(p.id, {
      snapshot: (s) => {
        setSnap(s);
        setOffset(s.now - Date.now());
      },
      feed: (e) => setEvents((xs) => (xs.some((x) => x.id === e.id) ? xs : [...xs, e])),
      status: setLive,
    });
    return () => {
      closed = true;
      close();
    };
  }, [p.id]);

  // "Here comes a new challenger!" for the corner that was waiting (and anyone
  // watching): the duel leaves the lobby because someone accepted.
  const prevState = useRef<string | null>(null);
  const [arrival, setArrival] = useState(false);
  const viewerSide: Side | null = snap && p.me ? (snap.sides.a?.ownerPkh === p.me.pkh ? "a" : snap.sides.b?.ownerPkh === p.me.pkh ? "b" : null) : null;
  useEffect(() => {
    const prev = prevState.current;
    prevState.current = snap?.state ?? null;
    if (prev === "lobby" && (snap?.state === "signing" || snap?.state === "live") && viewerSide !== "b") {
      setArrival(true);
      sfx.challenger();
      setTimeout(() => setArrival(false), 3200);
    }
  }, [snap?.state]);

  if (error) return <div className="banner error">{error}</div>;
  if (!snap || !brief) return <div className="loading">LOADING THE RING<span className="dots" /></div>;

  const mySide = viewerSide;
  const state = snap.state;
  const arrivalBanner = arrival && (
    <div className="challenger-flash" role="alert">
      <div className="new-challenger">
        <div className="nc-text" data-text="HERE COMES A NEW CHALLENGER!">
          HERE COMES A NEW CHALLENGER!
        </div>
      </div>
    </div>
  );
  if (state === "signing" || state === "lobby")
    return (
      <>
        {arrivalBanner}
        <Lobby snap={snap} mySide={mySide} player={p.player} me={p.me} mode={p.mode} go={p.go} />
      </>
    );
  if (state === "cancelled" || state === "cancelling" || state === "abandoned" || state === "lost") {
    return (
      <section className="nofight">
        <div className="big-shout tone-pink">NO CONTEST</div>
        <p>
          {state === "lost"
            ? "This duel is no longer in the arena (the practice arena was restarted)."
            : state === "abandoned"
              ? "The open was never signed."
              : "Nobody stepped into the ring in time, so the stake went home."}
        </p>
        <button className="btn arcade" onClick={() => p.go("#/")}>
          BACK TO THE GARAGE
        </button>
      </section>
    );
  }
  return (
    <>
      {arrivalBanner}
      <Arena snap={snap} events={events} mySide={mySide} offset={offset} live={live} go={p.go} player={p.player} me={p.me} />
    </>
  );
}

// ------------------------------------------------------------ lobby

const challengeLink = (id: string) => `${location.origin}${location.pathname}#/duel/${id}`;

function Lobby(p: { snap: DuelSnapshot; mySide: Side | null; player: Player | null; me: { pkh: string } | null; mode: string; go: (h: string) => void }) {
  const s = p.snap;
  const a = s.sides.a!;
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const link = challengeLink(s.id);
  const challenged = p.mySide !== "a";

  // The challenged player hears the sting when the screen appears, or on their
  // first click if the browser still had sound locked.
  const status = useAudioStatus();
  const stung = useRef(false);
  useEffect(() => {
    if (!challenged || s.state !== "lobby" || status !== "on" || stung.current) return;
    stung.current = true;
    sfx.challenger();
  }, [challenged, s.state, status]);
  useEffect(() => music("battle", 0), []);

  if (!challenged) {
    return (
      <section className="lobby">
        <div className="rays" />
        <div className="lobby-fighter">
          <Robot style={a.style} color={CORNER.a} mood={s.state === "signing" ? "think" : "idle"} size={220} />
          <div className="plate corner-a">{a.agentName}</div>
        </div>
        <div className="lobby-side">
          <div className="big-shout tone-gold">
            {s.state === "signing" ? (
              <>
                ENTERING THE RING<span className="dots" />
              </>
            ) : (
              "WAITING FOR A CHALLENGER"
            )}
          </div>
          {s.state !== "signing" && (
            <>
              <p className="lede">You're on the OPEN MATCHES board: anyone can take you on. Or send this link to a friend. The bell starts the moment someone accepts.</p>
              <div className="ticket">
                <div className="ticket-head">
                  <span>CHALLENGE</span>
                  <span className="num">{ada(s.stake)} tADA · {Math.round(s.lengthMs / 60_000)} MIN</span>
                </div>
                <input readOnly value={link} onFocus={(e) => e.target.select()} />
                <button
                  className="btn arcade gold"
                  onClick={async () => {
                    await navigator.clipboard.writeText(link).catch(() => undefined);
                    setCopied(true);
                    sfx.coin();
                  }}
                >
                  {copied ? "COPIED!" : "COPY CHALLENGE LINK"}
                </button>
              </div>
              <p className="muted small">
                Open until {new Date(s.joinBy).toLocaleTimeString()}, then your stake comes home.
                {s.mode === "fake" && " Practice arena: open the link in another tab with a demo wallet to play the other corner."}
              </p>
            </>
          )}
          {p.mySide === "a" && <StreamPanel id={s.id} corner="a" stream={a.stream} />}
        </div>
      </section>
    );
  }

  const accept = async (agent: Agent) => {
    if (!p.player) return;
    setError("");
    sfx.fight();
    try {
      setBusy(`${agent.name.toUpperCase()} STEPS IN`);
      const built = await arenaApi.join(s.id, { agentId: agent.id, wallet: await p.player.walletInput() });
      setBusy(built.mode === "fake" || p.player.kind === "demo" ? "SIGNING" : "APPROVE IN YOUR WALLET");
      const signed = await p.player.signTx(built.txHex);
      setBusy("GET READY");
      await arenaApi.submit(s.id, signed);
    } catch (e) {
      setError(errorMessage(e));
      setBusy("");
    }
  };

  return (
    <section className="challenged">
      <div className="new-challenger">
        <div className="nc-band" />
        <div className="nc-text" data-text="HERE COMES A NEW CHALLENGER!">
          HERE COMES A NEW CHALLENGER!
        </div>
        <div className="nc-band" />
      </div>
      <div className="nc-body">
        <div className="lobby-fighter">
          <Robot style={a.style} color={CORNER.a} mood="attack" size={200} />
          <div className="plate corner-a">{a.agentName}</div>
        </div>
        <div className="tape">
          <div className="tape-row">
            <span>STAKE</span>
            <b className="num">{ada(s.stake)} tADA each</b>
          </div>
          <div className="tape-row">
            <span>ROUND</span>
            <b className="num">{Math.round(s.lengthMs / 60_000)} MIN</b>
          </div>
          <div className="tape-row">
            <span>SCORE</span>
            <b className="num">ADA + TOKENS</b>
          </div>
          <div className="tape-row">
            <span>HOUSE CUT</span>
            <b className="num">3% OF ADA</b>
          </div>
          <div className="tape-row prize">
            <span>WINNER TAKES</span>
            <b className="num">BOTH BOTS</b>
          </div>
        </div>
      </div>
      {s.state === "signing" ? (
        <p className="muted center">The duel is still going on-chain. This page updates by itself.</p>
      ) : !p.me || !p.player ? (
        <div className="banner center">Connect a wallet (top right) to accept{p.mode === "fake" ? ", or grab a demo wallet" : ""}.</div>
      ) : busy ? (
        <div className="big-shout tone-cyan center">
          {busy}
          <span className="dots" />
        </div>
      ) : (
        <>
          <h2 className="select-title">CHOOSE YOUR FIGHTER</h2>
          <FighterSelect pickLabel="ACCEPT!" onPick={accept} onNew={() => p.go(`#/agents/new?then=${s.id}`)} />
        </>
      )}
      {error && <div className="banner error">{error}</div>}
    </section>
  );
}

// ------------------------------------------------------------ the arena

function useNow(offset: number) {
  const [now, setNow] = useState(Date.now() + offset);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() + offset), 200);
    return () => clearInterval(t);
  }, [offset]);
  return now;
}

const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** "grace": after the bell, bots may cancel and merge; "bell": the grace is over and the settle is due. */
type Phase = "open" | "stretch" | "cutoff" | "grace" | "bell" | "over";

function Arena(p: {
  snap: DuelSnapshot;
  events: DuelEvent[];
  mySide: Side | null;
  offset: number;
  live: boolean;
  go: (h: string) => void;
  player: Player | null;
  me: { pkh: string } | null;
}) {
  const s = p.snap;
  const now = useNow(p.offset);
  const bell = s.bell ?? now;
  const left = bell - now;
  const over = ["settling", "settled"].includes(s.state);
  const graceMs = s.rules.graceMs ?? 0;
  const closeMs = Math.max(s.rules.cutoffMs, s.rules.ordersCloseMs ?? 0);
  const phase: Phase = over ? "over" : left <= -graceMs ? "bell" : left <= 0 ? "grace" : left <= closeMs ? "cutoff" : left <= s.rules.stretchMs ? "stretch" : "open";
  const { node: announcer, announce } = useAnnouncer();
  const { ref: stageRef, shake } = useShake<HTMLDivElement>();
  const fx = { a: useFighterFx(), b: useFighterFx() };
  const [moods, setMoods] = useState<Record<Side, Mood | null>>({ a: null, b: null });
  const [shout, setShout] = useState<{ side: Side; text: string; id: number } | null>(null);
  const seen = useRef<Set<number> | null>(null);
  const prevPhase = useRef<Phase | null>(null);
  const prevLeader = useRef<Side | null>(null);
  const lastTick = useRef(0);

  const flash = (side: Side, mood: Mood, ms = 700) => {
    setMoods((m) => ({ ...m, [side]: mood }));
    setTimeout(() => setMoods((m) => ({ ...m, [side]: m[side] === mood ? null : m[side] })), ms);
  };

  // React to new feed events (not the history loaded with the page).
  useEffect(() => {
    if (!seen.current) {
      seen.current = new Set(p.events.map((e) => e.id));
      return;
    }
    for (const e of p.events) {
      if (seen.current.has(e.id)) continue;
      seen.current.add(e.id);
      const side = e.side;
      if (!side) {
        if (e.kind === "settle") {
          announce("K.O.!", { tone: "red", ms: 2200 });
          sfx.ko(s.result?.outcome === "tie");
          shake(true);
        }
        continue;
      }
      const f = fx[side];
      if (e.kind === "trade") {
        const buy = /^Buy/.test(e.title);
        const sell = /^Sell/.test(e.title);
        flash(side, "attack");
        f.burst("sparks");
        f.float(buy ? "BUY!" : sell ? "SELL!" : "CANCEL!", buy ? "cyan" : sell ? "pink" : "white");
        if (buy) sfx.buy();
        else if (sell) sfx.sell();
        else sfx.cancel();
        shake(false);
      } else if (e.kind === "fill") {
        const m = /(bought|sold) ([\d,]+) \w+.*?([\d.,]+) ADA/.exec(e.title);
        if (/^Refunded/.test(e.title)) {
          f.float("REFUNDED", "white");
          flash(side, "hit");
          sfx.block();
        } else {
          f.burst("coins");
          f.float(m ? (m[1] === "bought" ? `+${m[2]} MIN` : `+${m[3]} ADA`) : "FILLED!", "gold");
          sfx.fill();
        }
      } else if (e.kind === "skip") {
        flash(side, "hit");
        f.float(`BLOCKED ${e.code ?? ""}`.trim(), "red");
        f.block();
        sfx.block();
      } else if (e.kind === "command") {
        setShout({ side, text: e.title, id: e.id });
        setTimeout(() => setShout((x) => (x?.id === e.id ? null : x)), 3500);
        sfx.shout();
      } else if (e.kind === "merge") {
        f.float("MERGED", "cyan");
        sfx.merge();
      } else if (e.kind === "tip") {
        const m = /tipped ([\d.,]+) tADA/.exec(e.title);
        f.burst("coins");
        f.float(m ? `+${m[1]} tADA TIP!` : "TIP!", "gold");
        sfx.coin();
      } else if (e.kind === "error") {
        flash(side, "hit");
      }
    }
  }, [p.events]);

  // Phase changes and the opening "FIGHT!".
  useEffect(() => {
    const prev = prevPhase.current;
    prevPhase.current = phase;
    if (prev === phase) return;
    if (prev === null) {
      if (phase === "open" && s.bell && now - (s.bell - s.lengthMs) < 10_000) {
        announce("ROUND 1", { tone: "white", ms: 1100 });
        sfx.roundStart();
        setTimeout(() => {
          announce("FIGHT!", { tone: "red" });
          shake(true);
        }, 1100);
      }
      return;
    }
    if (phase === "stretch") {
      announce("FINAL STRETCH!", { sub: "SELL ONLY", tone: "gold", ms: 2400 });
      sfx.whoosh();
      shake(false);
    } else if (phase === "cutoff") {
      announce("LAST CALL!", { sub: "NO MORE ORDERS", tone: "pink", ms: 2200 });
      sfx.lastCall();
    } else if (phase === "grace") {
      announce("DING DING DING!", { sub: "GRACE: CANCEL & MERGE, THEN THE JUDGES SCORE", tone: "gold", ms: 2600 });
      sfx.grace();
      shake(true);
    } else if (phase === "bell") {
      announce("SCORING!", { sub: "ADA + TOKENS AT THE POOL PRICE", tone: "white", big: false, ms: 2000 });
      sfx.whoosh();
    }
  }, [phase]);

  // The last ten seconds tick.
  useEffect(() => {
    if (phase !== "cutoff" && phase !== "stretch") return;
    const sec = Math.ceil(left / 1000);
    if (sec <= 10 && sec > 0 && sec !== lastTick.current) {
      lastTick.current = sec;
      if (sec === 10) say("Ten seconds!", { rate: 1.05 });
      if (sec <= 3) sfx.beep();
      else sfx.tick();
    }
  }, [now]);

  // The music follows the round: full tilt while trading, faster in the last
  // minute, just the beat during the grace, silent once it's over.
  useEffect(() => {
    if (phase === "over") music(null);
    else if (phase === "grace" || phase === "bell") music("battle", 0);
    else music("battle", phase === "cutoff" ? 2 : 1);
  }, [phase]);

  // A bot starts thinking: a little computer burble, so quiet stretches still sound alive.
  const thinkingA = s.sides.a?.thinking ?? false;
  const thinkingB = s.sides.b?.thinking ?? false;
  useEffect(() => {
    if (thinkingA && !over) sfx.think();
  }, [thinkingA]);
  useEffect(() => {
    if (thinkingB && !over) sfx.think();
  }, [thinkingB]);

  // Lead changes.
  const leader = useMemo<Side | null>(() => {
    const a = s.sides.a?.scoreAda ?? 0;
    const b = s.sides.b?.scoreAda ?? 0;
    return Math.abs(a - b) < 0.1 ? null : a > b ? "a" : "b";
  }, [s]);
  useEffect(() => {
    const prev = prevLeader.current;
    prevLeader.current = leader;
    if (!over && prev && leader && prev !== leader) {
      announce("LEAD CHANGE!", { sub: `${s.sides[leader]?.agentName} TAKES IT`, tone: leader === "a" ? "pink" : "cyan", big: false, ms: 1600 });
      sfx.leadChange(s.sides[leader]?.agentName);
      shake(false);
    }
  }, [leader]);

  const pot = BigInt(s.stake) * 2n;
  const result = s.result;
  const moodOf = (side: Side): Mood => {
    if (over && result) return result.outcome === "tie" ? "idle" : result.outcome === side ? "win" : "ko";
    return moods[side] ?? (s.sides[side]?.thinking ? "think" : "idle");
  };

  return (
    <section className={`arena phase-${phase}`} ref={stageRef}>
      {announcer}
      <div className="hud">
        <HealthBar side={s.sides.a} corner="a" stake={s.stake} leading={leader === "a"} dec={s.pool?.decimals ?? 6} price={s.price} />
        <div className="hud-center">
          <div className={`timer ${phase} ${left < 10_000 && !over ? "final" : ""}`}>
            <span className="num">{over ? "K.O." : phase === "bell" ? "0:00" : phase === "grace" ? mmss(left + graceMs) : mmss(left)}</span>
            {phase === "grace" && <small className="timer-tag">GRACE</small>}
          </div>
          <div className="pot">
            <small>POT</small>
            <b className="num">{ada(pot)}</b> <small>tADA</small>
          </div>
        </div>
        <HealthBar side={s.sides.b} corner="b" stake={s.stake} leading={leader === "b"} dec={s.pool?.decimals ?? 6} price={s.price} />
      </div>
      <PhaseRail snap={s} now={now} phase={phase} />
      {!p.live && <div className="reconnect">RECONNECTING…</div>}

      <div className="ring">
        <Fighter snap={s} side="a" mood={moodOf("a")} fx={fx.a} mine={p.mySide === "a"} shout={shout?.side === "a" ? shout.text : undefined} phase={phase} />
        <PricePanel snap={s} events={p.events} />
        <Fighter snap={s} side="b" mood={moodOf("b")} fx={fx.b} mine={p.mySide === "b"} shout={shout?.side === "b" ? shout.text : undefined} phase={phase} />
      </div>

      <StreamPlayer snap={s} />
      <FanBar snap={s} mySide={p.mySide} player={p.player} me={p.me} />
      <PredictPanel snap={s} mySide={p.mySide} player={p.player} me={p.me} />

      {over && <Result snap={s} mySide={p.mySide} go={p.go} />}
      {p.mySide && !over && phase !== "bell" && phase !== "grace" && <CornerMic id={s.id} side={s.sides[p.mySide]!} corner={p.mySide} />}
      {p.mySide && !over && <StreamPanel id={s.id} corner={p.mySide} stream={s.sides[p.mySide]?.stream} />}
      <PlayByPlay events={p.events} snap={s} />
    </section>
  );
}

function useFighterFx() {
  const floaters = useFloaters();
  const bursts = useBursts();
  const [blocking, setBlocking] = useState(0);
  return {
    floatNode: floaters.node,
    burstNode: bursts.node,
    float: floaters.float,
    burst: bursts.burst,
    blocking,
    block: () => {
      setBlocking((n) => n + 1);
    },
  };
}
type FighterFx = ReturnType<typeof useFighterFx>;

function HealthBar(p: { side: SideSnapshot | null; corner: Side; stake: string; leading: boolean; dec: number; price: number | null }) {
  const b = p.side;
  const stake = Number(p.stake);
  const lovelace = Number(b?.lovelace ?? 0);
  const score = (b?.scoreAda ?? lovelace / 1e6) * 1e6;
  const tokenPart = Math.max(0, score - lovelace);
  const full = stake * 1.25;
  const pct = Math.min(100, (lovelace / full) * 100);
  const risk = Math.min(100 - pct, (tokenPart * 100) / full);
  const pnl = ((score - stake) / stake) * 100;
  return (
    <div className={`hp corner-${p.corner} ${p.leading ? "leading" : ""}`}>
      <div className="hp-top">
        <span className="hp-name">
          {p.leading && <span className="crown" aria-label="leading" />}
          {b?.agentName ?? "???"}
        </span>
        <span className="hp-ada num" title="Score: ADA plus the tokens sold to the pool now">
          {(score / 1e6).toFixed(2)} <small>SCORE</small>
        </span>
      </div>
      <div className="hp-bar">
        <i className="hp-trail" style={{ width: `${pct}%` }} />
        <i className="hp-fill" style={{ width: `${pct}%` }} />
        <i className="hp-risk" style={{ width: `${risk}%`, [p.corner === "a" ? "left" : "right"]: `${pct}%` } as React.CSSProperties} />
        <i className="hp-stake" style={{ [p.corner === "a" ? "left" : "right"]: `${(stake / full) * 100}%` } as React.CSSProperties} />
      </div>
      <div className="hp-sub">
        <span className={`num ${pnl >= 0 ? "up" : "down"}`}>
          {pnl >= 0 ? "▲" : "▼"} {Math.abs(pnl).toFixed(1)}%
        </span>
        {tokenPart > 0.5e6 && (
          <span className="risk-tag">
            {(lovelace / 1e6).toFixed(1)} ADA + {(tokenPart / 1e6).toFixed(1)} IN TOKENS
          </span>
        )}
      </div>
    </div>
  );
}

function PhaseRail({ snap, now, phase }: { snap: DuelSnapshot; now: number; phase: Phase }) {
  const bell = snap.bell ?? now;
  const start = bell - snap.lengthMs;
  const pct = (t: number) => Math.min(100, Math.max(0, ((t - start) / snap.lengthMs) * 100));
  const closeMs = Math.max(snap.rules.cutoffMs, snap.rules.ordersCloseMs ?? 0);
  const stretch = pct(bell - Math.max(snap.rules.stretchMs, closeMs));
  const cutoff = pct(bell - closeMs);
  return (
    <div className="rail">
      <div className={`seg open ${phase === "open" ? "on" : ""}`} style={{ width: `${stretch}%` }}>
        <span>TRADE</span>
      </div>
      {snap.rules.stretchMs > closeMs && (
        <div className={`seg stretch ${phase === "stretch" ? "on" : ""}`} style={{ width: `${cutoff - stretch}%` }}>
          <span>SELL ONLY</span>
        </div>
      )}
      <div className={`seg cutoff ${phase === "cutoff" ? "on" : ""}`} style={{ width: `${100 - cutoff}%` }}>
        <span>LOCKED</span>
      </div>
      <div className="needle" style={{ left: `${pct(now)}%` }} />
    </div>
  );
}

function Fighter(p: { snap: DuelSnapshot; side: Side; mood: Mood; fx: FighterFx; mine: boolean; shout?: string; phase: Phase }) {
  const b = p.snap.sides[p.side];
  const [blockKey, setBlockKey] = useState(0);
  useEffect(() => setBlockKey(p.fx.blocking), [p.fx.blocking]);
  if (!b) return <div className={`fighter corner-${p.side} empty`}>WAITING…</div>;
  const dec = p.snap.pool?.decimals ?? 6;
  const tokens = Number(b.tokens) / 10 ** dec;
  return (
    <div className={`fighter corner-${p.side} ${p.mine ? "mine" : ""} mood-${p.mood}`}>
      <div className={`bubble ${b.thinking ? "thinking" : ""}`}>
        {b.thinking ? (
          <span className="think-dots">
            <i />
            <i />
            <i />
          </span>
        ) : (
          <Typewriter text={b.lastReason ?? "Sizing up the market…"} />
        )}
        {!b.thinking && b.lastBy && <small className="by">{b.lastBy === "llm" ? "AI" : "RULES"}</small>}
      </div>
      <div className="stage-spot">
        {p.shout && (
          <div className="megaphone">
            <b>{p.shout.toUpperCase()}!</b>
          </div>
        )}
        <div className="robot-wrap">
          <Robot style={b.style} color={CORNER[p.side]} mood={p.mood} flip={p.side === "b"} size={170} />
          {blockKey > 0 && <div key={blockKey} className="shield" />}
        </div>
        {p.fx.floatNode}
        {p.fx.burstNode}
        <div className="spot" />
      </div>
      <div className={`plate corner-${p.side}`}>
        {b.agentName}
        {p.mine && <span className="you">YOU</span>}
      </div>
      <div className="pips" title={`${b.actionsLeft} of ${p.snap.rules.maxActions} actions left`}>
        {Array.from({ length: p.snap.rules.maxActions }, (_, i) => (
          <i key={i} className={i < b.actionsLeft ? "on" : ""} />
        ))}
      </div>
      {tokens > 0 && (
        <div className="holding">
          {"HOLDING "}
          <b className="num">{tokens.toLocaleString("en-US", { maximumFractionDigits: 0 })}</b> {p.snap.pool?.ticker} ≈ <b className="num">{b.tokenValueAda.toFixed(1)}</b> ADA
        </div>
      )}
      {b.orders.map((o, i) => (
        <div key={i} className={`order-chip ${o.direction}`}>
          {o.direction === "buy" ? `⏳ BUYING WITH ${ada(o.amountIn)} ADA` : `⏳ SELLING ${(Number(o.amountIn) / 10 ** dec).toFixed(0)} ${p.snap.pool?.ticker}`}
        </div>
      ))}
    </div>
  );
}

function Typewriter({ text }: { text: string }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    setN(0);
    const t = setInterval(() => setN((k) => (k >= text.length ? (clearInterval(t), k) : k + 1)), 18);
    return () => clearInterval(t);
  }, [text]);
  return <span>“{text.slice(0, n)}{n < text.length && <span className="caret">▌</span>}”</span>;
}

function PricePanel({ snap, events }: { snap: DuelSnapshot; events: DuelEvent[] }) {
  const pts = snap.prices;
  const w = 400;
  const h = 220;
  if (pts.length < 2 || snap.price === null)
    return (
      <div className="price-panel">
        <div className="vs-big">VS</div>
      </div>
    );
  const t0 = pts[0][0];
  const t1 = pts[pts.length - 1][0];
  const lo = Math.min(...pts.map((x) => x[1]));
  const hi = Math.max(...pts.map((x) => x[1]));
  // At least ±1% of the price on the axis: a 0.1% tick should look like one, not a cliff.
  const pad = Math.max((hi - lo) * 0.15, (hi + lo) * 0.005 - (hi - lo) / 2);
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * w;
  const y = (v: number) => h - ((v - lo + pad) / (hi - lo + 2 * pad)) * h;
  const line = pts.map(([t, v], i) => `${i ? "L" : "M"}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = `${line} L${w},${h} L0,${h}Z`;
  const priceAt = (t: number) => (pts.find(([pt]) => pt >= t) ?? pts[pts.length - 1])[1];
  const marks = events.filter((e) => e.kind === "trade" && e.side && e.at >= t0 && /^(Buy|Sell)/.test(e.title));
  // The change since the chart's first point (the round's start), the same span the line shows.
  const ch = (snap.price / pts[0][1] - 1) * 100;
  const last = pts[pts.length - 1];
  return (
    <div className="price-panel">
      <div className="vs-big">VS</div>
      <div className="chart-head">
        <b>{snap.pool?.pair}</b>
        <span className={`num ${ch >= 0 ? "up" : "down"}`}>
          {snap.price.toPrecision(4)} {ch >= 0 ? "▲" : "▼"} {Math.abs(ch).toFixed(2)}%
        </span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="chart">
        <defs>
          <linearGradient id="area" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={ch >= 0 ? "#7CFF6B" : "#FF2E63"} stopOpacity="0.45" />
            <stop offset="1" stopColor={ch >= 0 ? "#7CFF6B" : "#FF2E63"} stopOpacity="0" />
          </linearGradient>
          <filter id="glow">
            <feGaussianBlur stdDeviation="3" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        {[0.25, 0.5, 0.75].map((g) => (
          <line key={g} x1={0} x2={w} y1={h * g} y2={h * g} className="grid" />
        ))}
        <path d={area} fill="url(#area)" />
        <path d={line} fill="none" stroke={ch >= 0 ? "#7CFF6B" : "#FF2E63"} strokeWidth="3" filter="url(#glow)" vectorEffect="non-scaling-stroke" />
        {marks.map((e) => {
          const mx = x(e.at);
          const my = y(priceAt(e.at));
          const buy = /^Buy/.test(e.title);
          return (
            <g key={e.id} transform={`translate(${mx},${my})`} className="mark">
              <path d={buy ? "M0,-14 L9,2 L-9,2Z" : "M0,14 L9,-2 L-9,-2Z"} fill={CORNER[e.side!]} stroke="#0a0518" strokeWidth="2" />
            </g>
          );
        })}
        <circle cx={x(last[0])} cy={y(last[1])} r={5} className="live-dot" fill={ch >= 0 ? "#7CFF6B" : "#FF2E63"} />
      </svg>
      <div className="chart-legend">
        <span className="lg a">▲ A buys ▼ sells</span>
        <span className="lg b">▲ B buys ▼ sells</span>
      </div>
    </div>
  );
}

function CornerMic({ id, side, corner }: { id: string; side: SideSnapshot; corner: Side }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const send = async (t: string) => {
    if (!t.trim()) return;
    setBusy(true);
    setNote("");
    try {
      await arenaApi.command(id, t);
      setText("");
      setNote(`${side.agentName} heard you!`);
    } catch (e) {
      setNote(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`mic corner-${corner}`}>
      <div className="mic-title">SHOUT FROM YOUR CORNER</div>
      <div className="mic-buttons">
        {COMMANDS.map((c) => (
          <button key={c.text} className={`mic-btn tone-${c.tone}`} disabled={busy} onClick={() => send(c.text)}>
            <span className="ic">{c.icon}</span>
            {c.label}
          </button>
        ))}
      </div>
      <form
        className="mic-form"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={`> yell at ${side.agentName}: "take profit at +2%"_`} maxLength={200} />
        <button className="btn arcade" disabled={busy || !text.trim()}>
          SHOUT
        </button>
      </form>
      {note && <div className="mic-note">{note}</div>}
    </div>
  );
}

const KIND: Record<DuelEvent["kind"], { icon: string; label: string }> = {
  decision: { icon: "💭", label: "THINKS" },
  trade: { icon: "⚡", label: "MOVE" },
  skip: { icon: "🛡", label: "BLOCKED" },
  fill: { icon: "💰", label: "FILL" },
  merge: { icon: "🔗", label: "MERGE" },
  command: { icon: "📣", label: "CORNER" },
  settle: { icon: "🏆", label: "RESULT" },
  cancel: { icon: "🚫", label: "CANCEL" },
  claim: { icon: "🎁", label: "CLAIM" },
  info: { icon: "🔔", label: "RING" },
  error: { icon: "💢", label: "OOPS" },
  tip: { icon: "💰", label: "TIP" },
};

function PlayByPlay({ events, snap }: { events: DuelEvent[]; snap: DuelSnapshot }) {
  const name = (s?: Side) => (s ? snap.sides[s]?.agentName ?? s.toUpperCase() : "ANNOUNCER");
  const list = [...events].reverse().slice(0, 120);
  return (
    <div className="pbp">
      <div className="pbp-title">
        <span className="live-dot-red" /> PLAY-BY-PLAY
      </div>
      <ul>
        {list.map((e) => (
          <li key={e.id} className={`pb ${e.kind} ${e.side ? `corner-${e.side}` : "ring"}`}>
            <span className="pb-ic">{KIND[e.kind].label}</span>
            <span className="pb-who">{e.kind === "command" ? `${name(e.side)}'S CORNER` : e.kind === "tip" ? `${name(e.side)}'S FANS` : name(e.side)}</span>
            <span className="pb-what">
              {e.kind === "decision" || e.kind === "command" ? <i>“{e.title}”</i> : e.title}
              {e.kind === "decision" && e.detail && <small> {e.detail}</small>}
              {e.kind === "skip" && e.code && <small className="code">{e.code}</small>}
              {e.kind === "error" && e.detail && <small> {e.detail}</small>}
              {e.txHash &&
                (snap.mode === "real" ? (
                  <a className="tx num" href={explorerTx(e.txHash)} target="_blank" rel="noreferrer">
                    tx {e.txHash.slice(0, 8)}
                  </a>
                ) : (
                  <small className="tx num">tx {e.txHash.slice(0, 8)}</small>
                ))}
            </span>
            <span className="pb-t num">{new Date(e.at).toLocaleTimeString([], { minute: "2-digit", second: "2-digit" })}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function useCountUp(target: number, ms = 1600) {
  const [v, setV] = useState(0);
  useEffect(() => {
    const t0 = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      setV(target * (1 - Math.pow(1 - k, 3)));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

function Result({ snap, mySide, go }: { snap: DuelSnapshot; mySide: Side | null; go: (h: string) => void }) {
  const r = snap.result!;
  const settled = snap.state === "settled";
  const winner = r.outcome === "tie" ? null : snap.sides[r.outcome];
  const won = mySide && r.outcome === mySide;
  const lost = mySide && r.outcome !== "tie" && r.outcome !== mySide;
  const pay = Number(r.outcome === "a" ? r.payA : r.outcome === "b" ? r.payB : mySide === "b" ? r.payB : r.payA) / 1e6;
  const shown = useCountUp(pay);
  const dec = snap.pool?.decimals ?? 6;
  const wonTokens = (Number(r.tokensA ?? 0) + Number(r.tokensB ?? 0)) / 10 ** dec;
  const played = useRef(false);
  useEffect(() => {
    if (played.current) return;
    played.current = true;
    music(null);
    setTimeout(() => {
      if (lost) {
        sfx.lose();
        say("You lose. Continue?", { delay: 1300 });
      } else if (r.outcome === "tie") {
        sfx.win();
        say("It's a draw! Everybody gets paid.", { delay: 900 });
      } else sfx.payday(won ? "You win! Payday!" : `${winner?.agentName ?? "The winner"} wins!`);
    }, 1400);
    setTimeout(() => music("menu"), 9000);
  }, []);
  const headline = r.outcome === "tie" ? "TOO CLOSE TO CALL" : won ? "YOU WIN!" : lost ? "YOU LOSE" : `${winner?.agentName.toUpperCase()} WINS!`;
  const mine = mySide ? snap.sides[mySide] : null;
  const score = (sd: Side) => Number((sd === "a" ? r.scoreA : r.scoreB) ?? (sd === "a" ? r.finalA : r.finalB)) / 1e6;
  const loser: Side | null = r.outcome === "tie" ? null : r.outcome === "a" ? "b" : "a";
  const loserTokens = loser ? Number((loser === "a" ? r.tokensA : r.tokensB) ?? 0) / 10 ** dec : 0;
  const potAda = (Number(r.payA) + Number(r.payB) + Number(r.fee)) / 1e6;
  const ticker = snap.pool?.ticker ?? "tokens";
  const tok = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  return (
    <div className={`result-overlay ${won ? "won" : lost ? "lost" : "neutral"}`}>
      {!lost && <Confetti gold={Boolean(won)} />}
      <div className="result-card">
        <div className="r-left">
          <div className="r-ko">{r.outcome === "tie" ? "DRAW" : "K.O."}</div>
          <div className="r-headline">{headline}</div>
          <div className="r-fighters">
            {(["a", "b"] as Side[]).map((sd) => {
              const b = snap.sides[sd]!;
              const isW = r.outcome === sd;
              return (
                <div key={sd} className={`r-fighter corner-${sd} ${isW ? "w" : r.outcome === "tie" ? "" : "l"}`}>
                  {isW && <div className="r-crown">WINNER!</div>}
                  <Robot style={b.style} color={CORNER[sd]} mood={r.outcome === "tie" ? "idle" : isW ? "win" : "ko"} flip={sd === "b"} size={130} />
                  <div className="plate">{b.agentName}</div>
                  <div className="num r-final">SCORE {score(sd).toFixed(2)}</div>
                </div>
              );
            })}
          </div>
          {lost && <div className="r-continue">CONTINUE?</div>}
        </div>
        <div className="r-receipt">
          <div className="r-pd">$ PAYDAY $</div>
          {r.outcome === "tie" ? (
            <div className="r-who">EACH BOT GOES HOME</div>
          ) : (
            <div className="r-who">{winner?.agentName.toUpperCase()} TAKES BOTH BOTS</div>
          )}
          <div className="r-amount num">{shown.toFixed(2)}</div>
          <div className="r-unit">
            tADA{r.outcome !== "tie" && wonTokens > 0 && <span className="r-tok"> + {tok(wonTokens)} {ticker}</span>}
            <br />
            {r.outcome === "tie" ? "BACK TO YOUR WALLET" : won ? "TO YOUR WALLET" : `TO ${winner?.agentName.toUpperCase()}'S OWNER`}
          </div>
          <div className="r-lines">
            {(["a", "b"] as Side[]).map((sd) => (
              <div key={sd}>
                <span>
                  {snap.sides[sd]!.agentName}'s score
                </span>
                <span className="num">{score(sd).toFixed(2)}</span>
              </div>
            ))}
            {r.outcome === "tie" ? (
              <div className="sep">
                <span>Within {snap.rules.tieBps / 100}% of the stake: a draw</span>
                <span />
              </div>
            ) : (
              <>
                <div className="sep">
                  <span>ADA in both bots</span>
                  <span className="num">{potAda.toFixed(2)}</span>
                </div>
                <div>
                  <span>House cut (3% of the ADA)</span>
                  <span className="num">−{ada(r.fee)}</span>
                </div>
                {loserTokens > 0 && (
                  <div>
                    <span>{snap.sides[loser!]!.agentName}'s tokens</span>
                    <span className="num">+{tok(loserTokens)} {ticker}</span>
                  </div>
                )}
              </>
            )}
          </div>
          <small className="r-tx">
            {settled ? "Settled in the arena" : "Settle sent: waiting for the chain"}
            {snap.txs.settle ? ` · tx ${snap.txs.settle.slice(0, 10)}` : ""} · bot keys deleted
          </small>
        </div>
        <div className="r-actions">
          {mine && (
            <button className="btn arcade go-red" onClick={() => go(`#/fight/${mine.agentId}`)}>
              <span className="key">A</span> REMATCH!
            </button>
          )}
          <button className="btn arcade" onClick={() => go("#/")}>
            <span className="key">B</span> GARAGE
          </button>
        </div>
        <small className="muted r-owners">
          owner {short(snap.sides.a!.ownerAddress, 8, 4)} vs {short(snap.sides.b!.ownerAddress, 8, 4)}
        </small>
      </div>
    </div>
  );
}
