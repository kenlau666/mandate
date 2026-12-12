import { useEffect, useState } from "react";

import { type DuelSnapshot, type Predictions, type Side, arenaApi } from "./arena-api";
import { errorMessage } from "./format";
import type { Player } from "./player";
import { sfx } from "./sfx";

// Fans back the side they think will win, with tADA held by the on-chain
// prediction pool (spec/predictions.md). Each duel has one book; the house says
// who won and one payout pays the winning side's fans the whole pot. If the
// house never pays, each fan takes their stake back after the deadline.
// Subject to the fan's jurisdiction.

const CHIPS = [2, 5, 10, 25];
const SCAN = "https://preprod.cardanoscan.io";

const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

function usePredictions(id: string) {
  const [p, setP] = useState<Predictions | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => arenaApi.predictions(id).then((x) => live && setP(x));
    void load();
    const t = setInterval(load, 5000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [id]);
  return [p, setP] as const;
}

export function PredictPanel(p: { snap: DuelSnapshot; mySide: Side | null; player: Player | null; me: { pkh: string } | null }) {
  const [preds, setPreds] = usePredictions(p.snap.id);
  const [side, setSide] = useState<Side | null>(null);
  const [amount, setAmount] = useState(5);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!preds) return null;
  const s = p.snap;
  const name = (sd: Side) => s.sides[sd]?.agentName ?? sd.toUpperCase();
  const total = preds.totals.a + preds.totals.b;
  const pctA = total > 0 ? Math.round((preds.totals.a / total) * 100) : 50;
  const canPredict = preds.open && p.mySide === null && Boolean(p.me && p.player) && Boolean(s.sides.b);
  const send = async () => {
    if (!side || !p.player) return;
    setNote("");
    try {
      setBusy("BUILDING");
      const built = await arenaApi.predict(s.id, { side, amountAda: amount, wallet: await p.player.walletInput() });
      setBusy(p.player.kind === "demo" ? "SIGNING" : "APPROVE IN YOUR WALLET");
      const signed = await p.player.signTx(built.txHex);
      setBusy("SENDING");
      await arenaApi.predictSubmit(s.id, signed);
      setPreds(await arenaApi.predictions(s.id));
      sfx.coin();
      setNote(`You back ${name(side)} with ${amount} tADA.`);
      setSide(null);
    } catch (e) {
      setNote(errorMessage(e));
    } finally {
      setBusy("");
    }
  };
  const refund = async () => {
    if (!p.player) return;
    setNote("");
    try {
      setBusy("BUILDING");
      const built = await arenaApi.refundPrediction(s.id, { wallet: await p.player.walletInput() });
      setBusy(p.player.kind === "demo" ? "SIGNING" : "APPROVE IN YOUR WALLET");
      const signed = await p.player.signTx(built.txHex);
      setBusy("SENDING");
      await arenaApi.predictSubmit(s.id, signed);
      setNote("Your stake is on its way back.");
      setPreds(await arenaApi.predictions(s.id));
    } catch (e) {
      setNote(errorMessage(e));
    } finally {
      setBusy("");
    }
  };
  const status = preds.resolved
    ? preds.resolved.winner === "void"
      ? "RETURNED: every stake went back"
      : `PAID: fans of ${name(preds.resolved.winner)} split the pot`
    : !preds.open
      ? "CLOSED: waiting for the bell"
      : preds.closesAt
        ? `OPEN · closes in ${mmss(preds.closesAt - now)}`
        : "OPEN · until half-time";
  return (
    <div className="predict">
      <div className="predict-head">
        <span className="mic-title">FAN PREDICTIONS</span>
        <span className="muted small">{status}</span>
      </div>
      <div className="predict-bar" title={`${preds.totals.a} tADA on ${name("a")}, ${preds.totals.b} tADA on ${name("b")}`}>
        <div className="predict-a" style={{ width: `${pctA}%` }}>
          {name("a")} · {preds.totals.a} tADA ({preds.count.a})
        </div>
        <div className="predict-b" style={{ width: `${100 - pctA}%` }}>
          {name("b")} · {preds.totals.b} tADA ({preds.count.b})
        </div>
      </div>
      {canPredict && (
        <div className="predict-pick">
          {(["a", "b"] as Side[]).map((sd) => (
            <button key={sd} type="button" className={`btn predict-side corner-${sd} ${side === sd ? "on" : ""}`} disabled={Boolean(busy)} onClick={() => setSide((x) => (x === sd ? null : sd))}>
              BACK {name(sd).toUpperCase()}
            </button>
          ))}
        </div>
      )}
      {canPredict && side && (
        <div className={`tip-box corner-${side}`}>
          <div className="tip-chips">
            {CHIPS.filter((n) => n >= preds.min && n <= preds.max).map((n) => (
              <button key={n} type="button" className={`tip-chip ${amount === n ? "on" : ""}`} disabled={Boolean(busy)} onClick={() => setAmount(n)}>
                {n} tADA
              </button>
            ))}
          </div>
          <button className="btn arcade gold" disabled={Boolean(busy)} onClick={() => void send()}>
            {busy ? (
              <>
                {busy}
                <span className="dots" />
              </>
            ) : (
              `BACK ${name(side).toUpperCase()} WITH ${amount} tADA`
            )}
          </button>
          <div className="muted small">
            Your tADA goes into the prediction pool script, not to us. If {name(side)} wins, one payout gives you your share of the whole pot; if not,
            it goes to the other side's fans. The house takes no cut; it names the winner, in public on chain. A tie or a cancelled duel gives every stake back, and if the
            house never pays out, you take yours back 6 hours after the bell. One prediction per fan.
          </div>
        </div>
      )}
      {!canPredict && preds.open && p.mySide !== null && <div className="muted small">Players can't predict their own duel.</div>}
      {!canPredict && preds.open && p.mySide === null && !(p.me && p.player) && <div className="muted small">Connect a wallet and sign in to back a side.</div>}
      {preds.mine.length > 0 && (
        <div className="muted small">
          Yours:{" "}
          {preds.mine.map((m, i) => (
            <span key={i}>
              {i > 0 && ", "}
              {m.ada} tADA on {name(m.side)}
            </span>
          ))}
        </div>
      )}
      {preds.refundable && (
        <button className="btn arcade gold" disabled={Boolean(busy)} onClick={() => void refund()}>
          {busy || "TAKE MY STAKE BACK"}
        </button>
      )}
      {preds.resolved?.txHash && (
        <a className="watch-link" href={`${SCAN}/transaction/${preds.resolved.txHash}`} target="_blank" rel="noopener noreferrer">
          Payout transaction ↗
        </a>
      )}
      {note && <div className="mic-note">{note}</div>}
      <div className="predict-notice">
        {preds.notice}
        {preds.pool && (
          <>
            {" "}
            <a href={`${SCAN}/address/${preds.pool}`} target="_blank" rel="noopener noreferrer">
              The pool on-chain ↗
            </a>
          </>
        )}
      </div>
    </div>
  );
}
