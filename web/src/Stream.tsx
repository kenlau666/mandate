import { useEffect, useState } from "react";

import { type DuelSnapshot, type Side, type StreamInfo, arenaApi } from "./arena-api";
import { embedUrl } from "./embed";
import { errorMessage } from "./format";
import type { Player } from "./player";
import { sfx } from "./sfx";

// Streamer features on the duel page: the player's GO LIVE panel (and the OBS
// overlay link), the LIVE badges everyone sees, and the fans' TIP box.

export const overlayLink = (id: string) => `${location.origin}${location.pathname}#/overlay/${id}`;

const TIP_CHIPS = [2, 5, 10];

/** The player's corner: go live with an optional Twitch, YouTube or Kick link, and copy the OBS overlay URL. */
export function StreamPanel({ id, corner, stream }: { id: string; corner: Side; stream: StreamInfo | null | undefined }) {
  const [url, setUrl] = useState(stream?.url ?? "");
  const [handle, setHandle] = useState(stream?.handle ?? "");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState(false);
  const live = Boolean(stream);
  useEffect(() => {
    if (stream?.url) setUrl(stream.url);
    if (stream?.handle) setHandle(stream.handle);
  }, [stream?.url, stream?.handle]);

  const send = async (on: boolean) => {
    setBusy(true);
    setNote("");
    try {
      await arenaApi.goLive(id, { live: on, streamUrl: url.trim() || undefined, handle: handle.trim() || undefined });
      setNote(on ? (live ? "Stream updated." : "You're live! Fans see your badge and stream link.") : "Stream ended.");
      if (on) sfx.coin();
    } catch (e) {
      setNote(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`stream-panel corner-${corner} ${live ? "on" : ""}`}>
      <div className="mic-title">
        {live ? (
          <>
            <span className="live-dot-red" /> YOU'RE LIVE
          </>
        ) : (
          "STREAM THIS FIGHT"
        )}
      </div>
      <form
        className="stream-form"
        onSubmit={(e) => {
          e.preventDefault();
          void send(true);
        }}
      >
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://twitch.tv/you (or YouTube, Kick)" maxLength={300} aria-label="Stream link" />
        <input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="your handle" maxLength={24} aria-label="Handle" className="stream-handle" />
        <button className={`btn arcade ${live ? "" : "go-red"}`} disabled={busy}>
          {live ? "UPDATE" : "● GO LIVE"}
        </button>
        {live && (
          <button type="button" className="btn arcade" disabled={busy} onClick={() => send(false)}>
            END STREAM
          </button>
        )}
      </form>
      <div className="row">
        <button
          type="button"
          className="btn small"
          onClick={async () => {
            await navigator.clipboard.writeText(overlayLink(id)).catch(() => undefined);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
          title="A transparent 1920×1080 page for an OBS browser source"
        >
          {copied ? "COPIED!" : "Copy overlay URL"}
        </button>
        <span className="muted small">for an OBS browser source, 1920×1080</span>
      </div>
      {note && <div className="mic-note">{note}</div>}
    </div>
  );
}

/** Each side's LIVE badge, stream link and TIP button, with the viewer count between them. */
export function FanBar(p: { snap: DuelSnapshot; mySide: Side | null; player: Player | null; me: { pkh: string } | null }) {
  const [open, setOpen] = useState<Side | null>(null);
  const s = p.snap;
  const side = (sd: Side) => {
    const b = s.sides[sd];
    if (!b) return <div className={`fan-side corner-${sd}`} />;
    const canTip = p.mySide !== sd;
    return (
      <div className={`fan-side corner-${sd}`}>
        {b.stream && (
          <>
            <span className="live-badge">
              <i className="rec" /> LIVE{b.stream.handle ? ` · ${b.stream.handle}` : ""}
            </span>
            {b.stream.url && (
              <a className="watch-link" href={b.stream.url} target="_blank" rel="noopener noreferrer">
                Watch the stream ↗
              </a>
            )}
          </>
        )}
        {canTip && (
          <button
            className={`btn tip-btn ${open === sd ? "on" : ""}`}
            disabled={!p.me || !p.player}
            title={p.me && p.player ? `Support ${b.agentName}'s player with a tADA tip` : "Connect a wallet and sign in to tip"}
            onClick={() => setOpen((x) => (x === sd ? null : sd))}
          >
            💰 TIP {b.agentName.toUpperCase()}
          </button>
        )}
      </div>
    );
  };
  const anyLive = Boolean(s.sides.a?.stream || s.sides.b?.stream);
  return (
    <div className="fan-zone">
      <div className="fan-bar">
        {side("a")}
        <div className="fan-mid">
          {anyLive && <span className="live-badge big">● ON AIR</span>}
          {(s.viewers ?? 0) > 0 && <span className="viewers">👀 {s.viewers} watching</span>}
        </div>
        {side("b")}
      </div>
      {open && p.player && <TipBox id={s.id} side={open} name={s.sides[open]?.agentName ?? open.toUpperCase()} player={p.player} onDone={() => setOpen(null)} />}
    </div>
  );
}

/** A fan's tip: pick an amount, say something short, sign it in the wallet. */
function TipBox(p: { id: string; side: Side; name: string; player: Player; onDone: () => void }) {
  const [amount, setAmount] = useState(5);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const send = async () => {
    setNote("");
    try {
      setBusy("BUILDING");
      const built = await arenaApi.tip(p.id, { side: p.side, amountAda: amount, message: message.trim() || undefined, wallet: await p.player.walletInput() });
      setBusy(built.mode === "fake" || p.player.kind === "demo" ? "SIGNING" : "APPROVE IN YOUR WALLET");
      const signed = await p.player.signTx(built.txHex);
      setBusy("SENDING");
      await arenaApi.tipSubmit(p.id, signed);
      sfx.coin();
      setMessage("");
      setNote(`Sent! ${amount} tADA to ${p.name}'s player.`);
      setTimeout(p.onDone, 1800);
    } catch (e) {
      setNote(errorMessage(e));
    } finally {
      setBusy("");
    }
  };
  return (
    <div className={`tip-box corner-${p.side}`}>
      <div className="mic-title">SUPPORT {p.name.toUpperCase()}'S PLAYER</div>
      <div className="tip-chips">
        {TIP_CHIPS.map((n) => (
          <button key={n} type="button" className={`tip-chip ${amount === n ? "on" : ""}`} disabled={Boolean(busy)} onClick={() => setAmount(n)}>
            {n} tADA
          </button>
        ))}
      </div>
      <form
        className="mic-form"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="> say something (optional)_" maxLength={80} aria-label="Tip message" />
        <button className="btn arcade gold" disabled={Boolean(busy)}>
          {busy ? (
            <>
              {busy}
              <span className="dots" />
            </>
          ) : (
            `TIP ${amount} tADA`
          )}
        </button>
      </form>
      <div className="muted small">A plain payment from your wallet to the player, with your message on-chain. {message.length}/80</div>
      {note && <div className="mic-note">{note}</div>}
    </div>
  );
}

/**
 * The players' streams, playing on the duel page (Twitch, YouTube or Kick's own
 * player, muted until the viewer unmutes). With both sides live, a tab picks one.
 */
export function StreamPlayer({ snap }: { snap: DuelSnapshot }) {
  const live = (["a", "b"] as Side[])
    .map((sd) => ({ sd, side: snap.sides[sd], src: snap.sides[sd]?.stream?.url ? embedUrl(snap.sides[sd]!.stream!.url!, location.hostname) : null }))
    .filter((x) => x.src);
  const [pick, setPick] = useState<Side | null>(null);
  if (!live.length) return null;
  const shown = live.find((x) => x.sd === pick) ?? live[0];
  return (
    <div className={`stream-player corner-${shown.sd}`}>
      <div className="stream-head">
        <span className="live-badge">
          <i className="rec" /> LIVE
        </span>
        {live.map((x) => (
          <button key={x.sd} type="button" className={`stream-tab corner-${x.sd} ${x.sd === shown.sd ? "on" : ""}`} onClick={() => setPick(x.sd)}>
            {x.side?.stream?.handle || x.side?.agentName}'s stream
          </button>
        ))}
      </div>
      <div className="stream-frame">
        <iframe
          key={shown.src!}
          src={shown.src!}
          title={`${shown.side?.agentName ?? shown.sd.toUpperCase()}'s player, live`}
          allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
        />
      </div>
    </div>
  );
}
