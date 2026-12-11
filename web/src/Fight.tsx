import { useEffect, useState } from "react";

import { type Agent, arenaApi } from "./arena-api";
import { STYLE_INFO, Steps } from "./Agents";
import { errorMessage } from "./format";
import type { Player } from "./player";
import { OpenMatches } from "./OpenMatches";
import { CORNER, Robot } from "./Robot";
import { sfx } from "./sfx";

const STAKES = [10, 25, 50, 100];
/** Preprod batchers fill an order only with about 5 minutes left to its expiry (the bell), so new orders close 5 minutes before the bell: a 15-minute round leaves 10 minutes of trading. */
const LENGTHS = { fake: [3, 5, 10], real: [10, 15, 20] };

/** Step 2: open a duel with one of your agents (one wallet signature). */
export function Fight(p: { agentId: string; player: Player; mode: "fake" | "real" | "off"; onOpened: (duelId: string) => void; onBack: () => void }) {
  const [agent, setAgent] = useState<Agent | null>(null);
  const [stake, setStake] = useState(25);
  const lengths = p.mode === "real" ? LENGTHS.real : LENGTHS.fake;
  const [length, setLength] = useState(lengths[1]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    arenaApi.agent(p.agentId).then(setAgent, (e) => setError(errorMessage(e)));
  }, [p.agentId]);

  const open = async () => {
    setError("");
    sfx.fight();
    try {
      setBusy("BUILDING THE RING");
      const built = await arenaApi.open({ agentId: p.agentId, stakeAda: stake, lengthMin: length, wallet: await p.player.walletInput() });
      setBusy(p.player.kind === "demo" || built.mode === "fake" ? "SIGNING" : "APPROVE IN YOUR WALLET");
      const signed = await p.player.signTx(built.txHex);
      setBusy("STEPPING IN");
      await arenaApi.submit(built.duelId, signed);
      p.onOpened(built.duelId);
    } catch (e) {
      setError(errorMessage(e));
      setBusy("");
    }
  };

  return (
    <section className="fight-setup">
      <Steps at={2} />
      <div className="vs-screen">
        <div className="vs-side corner-a">
          {agent && <Robot style={agent.style} color={CORNER.a} mood="attack" size={210} />}
          <div className="plate corner-a">{agent?.name ?? "…"}</div>
          {agent && <span className="class-tag" style={{ background: STYLE_INFO[agent.style].color }}>{STYLE_INFO[agent.style].label}</span>}
        </div>
        <div className="vs-mid">
          <div className="vs-letters">VS</div>
          <div className="bolt" />
        </div>
        <div className="vs-side corner-b mystery-side">
          <div className="mystery">?</div>
          <div className="plate corner-b">ANY RIVAL</div>
        </div>
      </div>

      <OpenMatches
        me={p.player.pkh}
        go={(h) => (location.hash = h)}
        title="RIVALS IN THE RING"
        only={(d) => d.a.ownerPkh !== p.player.pkh}
      />

      <div className="panel bet">
        <div className="bet-row">
          <span className="bet-label">PUT UP YOUR STAKE</span>
          <div className="seg-pick">
            {STAKES.map((s) => (
              <button key={s} className={stake === s ? "on" : ""} onClick={() => (sfx.coin(), setStake(s))}>
                {s} <small>tADA</small>
              </button>
            ))}
          </div>
        </div>
        <div className="bet-row">
          <span className="bet-label">ROUND LENGTH</span>
          <div className="seg-pick">
            {lengths.map((l) => (
              <button key={l} className={length === l ? "on" : ""} onClick={() => (sfx.click(), setLength(l))}>
                {l} <small>MIN</small>
              </button>
            ))}
          </div>
        </div>
        <div className="jackpot">
          <small>WINNER TAKES</small>
          <b className="num">BOTH BOTS</b>
          <small>about {(stake * 2 * 0.97).toFixed(2)} tADA plus every token they hold</small>
        </div>
        <ul className="rules-list">
          <li>▸ Highest score at the bell wins: ADA plus tokens at the pool's sell price. The winner takes both bots, ADA and every token (3% house cut on the ADA). Within 0.5%? A draw: each bot goes home.</li>
          <li>▸ Holding tokens at the bell is fine: they count at what they'd sell for.</li>
          <li>▸ {p.mode === "real" ? "Last 5 minutes: no new orders (a DEX order needs that long to fill)." : "Last 60 s: no new orders."} After the bell, 2 minutes of grace to cancel and merge, then the settle.</li>
          <li>▸ Your bot pays its own network fees. Nobody shows up within an hour? Your stake comes home.</li>
          {p.mode === "fake" && <li className="warn-text">▸ Practice arena: no real tADA moves.</li>}
        </ul>
        <button className="btn arcade go insert" disabled={!agent || Boolean(busy) || p.mode === "off"} onClick={open}>
          {busy ? (
            <>
              {busy}
              <span className="dots" />
            </>
          ) : (
            `INSERT ${stake} tADA · OPEN THE DUEL`
          )}
        </button>
        <div className="row center">
          <button className="link" onClick={p.onBack}>
            back to the garage
          </button>
        </div>
      </div>
      {error && <div className="banner error">{error}</div>}
    </section>
  );
}
