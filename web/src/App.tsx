import { useCallback, useEffect, useState } from "react";

import { AccountView } from "./AccountView";
import { FighterSelect, NewAgent, Steps } from "./Agents";
import { type AccountStatus, type Status, api } from "./api";
import { type DuelBrief, arenaApi } from "./arena-api";
import { DuelPage } from "./Duel";
import { Fight } from "./Fight";
import { ada, errorMessage, short } from "./format";
import { NewBot } from "./NewBot";
import { type Connected, walletsInstalled } from "./owner";
import { type Player, connectCip30, demoPlayer, forgetDemoWallet, hasDemoWallet } from "./player";
import { Rescue } from "./Rescue";
import { CORNER, Robot } from "./Robot";
import { setSfx, sfx, sfxOn } from "./sfx";

/** Hash routes, so a challenge link works on any static host. */
function useRoute() {
  const [hash, setHash] = useState(location.hash || "#/");
  useEffect(() => {
    const on = () => {
      setHash(location.hash || "#/");
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const [path, query = ""] = hash.slice(1).split("?");
  return { parts: path.split("/").filter(Boolean), query: new URLSearchParams(query), go: (h: string) => (location.hash = h) };
}

export function App() {
  const [status, setStatus] = useState<Status | null | "down">(null);
  const [player, setPlayer] = useState<Player | null>(null);
  const [me, setMe] = useState<{ address: string; pkh: string } | null>(null);
  const [error, setError] = useState("");
  const [sound, setSound] = useState(sfxOn());
  const { parts, query, go } = useRoute();

  const signIn = useCallback(async (p: Player) => {
    setError("");
    try {
      const { payloadHex } = await api.nonce(p.address);
      await api.verify(p.address, await p.signData(payloadHex));
      setMe(await api.me());
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  const use = useCallback(
    async (get: () => Promise<Player>) => {
      setError("");
      try {
        const p = await get();
        setPlayer(p);
        const current = await api.me().catch(() => null);
        if (current?.pkh === p.pkh) setMe(current);
        else await signIn(p);
      } catch (e) {
        setError(errorMessage(e));
      }
    },
    [signIn],
  );

  useEffect(() => {
    api.status().then(setStatus, () => setStatus("down"));
    api.me().then(setMe, () => setMe(null));
    if (hasDemoWallet()) void use(() => demoPlayer());
  }, [use]);

  const down = status === "down";
  const mode = status && status !== "down" ? status.arena?.mode ?? "off" : "off";
  const llmReady = status !== null && status !== "down" && status.llm.ready;
  const v1Wallet: Connected | null = player?.browser ? { wallet: player.browser, address: player.address, name: player.name } : null;
  const signedIn = Boolean(me && player && me.pkh === player.pkh);

  let body;
  if (down || parts[0] === "rescue") {
    body = <Rescue wallet={v1Wallet} onBack={down ? undefined : () => go("#/")} />;
  } else if (parts[0] === "duel" && parts[1]) {
    body = <DuelPage id={parts[1]} player={player} me={signedIn ? me : null} mode={mode} go={go} />;
  } else if (!signedIn) {
    body = <Hero mode={mode} player={player} onCip30={(id) => use(() => connectCip30(id))} onDemo={() => use(() => demoPlayer())} onSignIn={() => player && signIn(player)} />;
  } else if (parts[0] === "agents" && parts[1] === "new") {
    const then = query.get("then");
    body = <NewAgent llmReady={llmReady} onSaved={(a) => go(then ? `#/duel/${then}` : `#/fight/${a.id}`)} onCancel={() => go(then ? `#/duel/${then}` : "#/")} />;
  } else if (parts[0] === "fight" && parts[1]) {
    body = <Fight agentId={parts[1]} player={player!} mode={mode} onOpened={(id) => go(`#/duel/${id}`)} onBack={() => go("#/")} />;
  } else if (parts[0] === "v1") {
    body =
      parts[1] === "new" && v1Wallet ? (
        <NewBot wallet={v1Wallet} llmReady={llmReady} onCreated={(id) => go(`#/v1/account/${id}`)} onCancel={() => go("#/v1")} />
      ) : parts[1] === "account" && parts[2] ? (
        <AccountView id={parts[2]} wallet={v1Wallet} llmReady={llmReady} onBack={() => go("#/v1")} />
      ) : (
        <V1Home wallet={v1Wallet} go={go} />
      );
  } else {
    body = <Home go={go} />;
  }

  return (
    <div className={`page ${parts[0] === "v1" || parts[0] === "rescue" || down ? "classic" : ""}`}>
      <Backdrop />
      <header className="top">
        <button className="brand" onClick={() => go("#/")}>
          <span className="logo" data-text="BOT BRAWL">
            BOT BRAWL
          </span>
          <small>AI TRADING BOTS · HEAD TO HEAD · CARDANO</small>
        </button>
        <div className="top-right">
          <button
            className="pill sound"
            onClick={() => {
              setSfx(!sound);
              setSound(!sound);
              if (!sound) setTimeout(() => sfx.coin(), 50);
            }}
            title="Sound effects"
          >
            {sound ? "🔊 SFX" : "🔇 SFX"}
          </button>
          {status && status !== "down" && (
            <span className="pill">
              <span className={`led ${mode === "off" ? "off" : ""}`} />
              {status.network} · {mode === "fake" ? "practice arena" : mode === "real" ? "arena live" : "arena off"} · {status.llm.ready ? `AI: ${status.llm.model?.split("/").pop()}` : "AI offline (rules)"}
            </span>
          )}
          {down && <span className="pill warn">server off</span>}
          {player ? (
            <span className="pill mono" title={player.address}>
              {player.name} · {short(player.address, 12, 6)}
            </span>
          ) : (
            <WalletPicker mode={mode} onCip30={(id) => use(() => connectCip30(id))} onDemo={() => use(() => demoPlayer())} />
          )}
          {player && !signedIn && !down && (
            <button className="btn small" onClick={() => signIn(player)}>
              Sign in
            </button>
          )}
          {(me || player) && !down && (
            <button
              className="link"
              onClick={async () => {
                await api.logout().catch(() => undefined);
                if (player?.kind === "demo") forgetDemoWallet();
                setMe(null);
                setPlayer(null);
              }}
            >
              sign out
            </button>
          )}
        </div>
      </header>

      {error && <div className="banner error">{error}</div>}
      {down && (
        <div className="banner">
          The Bot Brawl server is not reachable. Your v1 bots live on-chain, and this page can still revoke the agent or exit with everything, talking to the chain directly.
        </div>
      )}

      <main>{body}</main>
      <footer>
        Cardano preprod · Minswap V2 · <button className="link" onClick={() => go("#/v1")}>v1 smart-wallet bots</button> ·{" "}
        <button className="link" onClick={() => go("#/rescue")}>exit a v1 bot without the server</button>
      </footer>
    </div>
  );
}

function WalletPicker(p: { mode: string; onCip30: (id: string) => void; onDemo: () => void; big?: boolean }) {
  const wallets = walletsInstalled();
  return (
    <span className={`wallets ${p.big ? "big" : ""}`}>
      {wallets.map((w) => (
        <button key={w.id} className="btn small" onClick={() => p.onCip30(w.id)}>
          <img src={w.icon} alt="" /> {w.name}
        </button>
      ))}
      {p.mode === "fake" && (
        <button className="btn small demo" onClick={p.onDemo} title="A throwaway key made in this tab, for the practice arena">
          🎮 Demo wallet
        </button>
      )}
      {wallets.length === 0 && p.mode !== "fake" && <span className="pill warn">no Cardano wallet found</span>}
    </span>
  );
}

function Hero(p: { mode: string; player: Player | null; onCip30: (id: string) => void; onDemo: () => void; onSignIn: () => void }) {
  return (
    <section className="hero">
      <div className="hero-stage">
        <div className="hero-bot left">
          <Robot style="momentum" color={CORNER.a} mood="attack" size={220} />
        </div>
        <div className="hero-mid">
          <div className="hero-logo" data-text="BOT BRAWL">
            BOT BRAWL
          </div>
          <div className="hero-tag">BUILD A TRADING BOT · SEND IT TO FIGHT · TAKE THE POT</div>
        </div>
        <div className="hero-bot right">
          <Robot style="degen" color={CORNER.b} mood="attack" flip size={220} />
        </div>
      </div>
      <p className="lede center">
        Describe how your AI agent should trade. Stake tADA and challenge a friend's bot. Both bots trade the same Cardano pool on their own while you shout
        orders from the corner. At the bell, <b className="gold-text">the bot worth more takes both bots, tokens and all.</b>
      </p>
      <Steps at={1} />
      <div className="insert-coin">
        {p.player ? (
          <button className="btn arcade go" onClick={p.onSignIn}>
            SIGN IN WITH {p.player.name.toUpperCase()}
          </button>
        ) : (
          <>
            <div className="blink">▶ INSERT COIN ◀</div>
            <WalletPicker mode={p.mode} onCip30={p.onCip30} onDemo={p.onDemo} big />
          </>
        )}
        {p.mode === "fake" && !p.player && <p className="muted small">Practice arena: a demo wallet is enough and no real tADA moves. Two tabs = two players.</p>}
      </div>
    </section>
  );
}

/** The synthwave sky and grid behind everything. */
function Backdrop() {
  return (
    <div className="backdrop" aria-hidden>
      <div className="sky" />
      <div className="sun" />
      <div className="floor" />
      <div className="scan" />
    </div>
  );
}

const STATE_LABEL: Record<string, string> = {
  signing: "opening",
  lobby: "waiting for a challenger",
  live: "fighting",
  frozen: "bell",
  settling: "settling",
  settled: "over",
  cancelling: "cancelling",
  cancelled: "cancelled",
  lost: "lost",
  abandoned: "not signed",
};

function Home({ go }: { go: (h: string) => void }) {
  const [duels, setDuels] = useState<DuelBrief[] | null>(null);
  const [me, setMe] = useState<string>("");
  useEffect(() => {
    arenaApi.duels().then(setDuels, () => setDuels([]));
    api.me().then((m) => setMe(m.pkh), () => undefined);
  }, []);
  const shown = (duels ?? []).filter((d) => !["abandoned", "lost"].includes(d.state));
  return (
    <section className="garage">
      <Steps at={1} />
      <h1 className="shout-title">THE GARAGE</h1>
      <FighterSelect onPick={(a) => go(`#/fight/${a.id}`)} onNew={() => go("#/agents/new")} />
      <h2 className="shout-title small">FIGHT RECORD</h2>
      {duels === null ? (
        <p className="muted">Loading…</p>
      ) : shown.length === 0 ? (
        <div className="empty">No fights yet. Pick a fighter above and send it into the ring, or open a friend's challenge link.</div>
      ) : (
        <ul className="duels">
          {shown.map((d) => {
            const mine: "a" | "b" = d.a.ownerPkh === me ? "a" : "b";
            const r = d.result;
            const outcome = !r ? "" : r.outcome === "tie" ? "tie" : r.outcome === mine ? "won" : "lost";
            return (
              <li key={d.id}>
                <button className="duel-row" onClick={() => go(`#/duel/${d.id}`)}>
                  <b className="ca">{d.a.agentName}</b> <span className="vs-mini">VS</span> <b className="cb">{d.b?.agentName ?? "???"}</b>
                  <span className="muted small"> · {ada(d.stake)} tADA each</span>
                  <span className={`badge ${outcome || d.state}`}>{outcome ? `${outcome}${r && outcome === "won" ? ` ${ada(mine === "a" ? r.payA : r.payB)}` : ""}` : STATE_LABEL[d.state]}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** The v1 pages: per-owner smart-wallet bots. */
function V1Home({ wallet, go }: { wallet: Connected | null; go: (h: string) => void }) {
  const [accounts, setAccounts] = useState<Awaited<ReturnType<typeof api.accounts>> | null>(null);
  useEffect(() => {
    api.accounts().then(setAccounts, () => setAccounts([]));
  }, []);
  return (
    <section>
      <div className="row between">
        <h2>v1: smart-wallet bots</h2>
        <button className="btn primary" disabled={!wallet} onClick={() => go("#/v1/new")} title={wallet ? "" : "Connect a CIP-30 wallet first"}>
          Build a new bot
        </button>
      </div>
      {accounts === null ? (
        <p className="muted">Loading…</p>
      ) : accounts.length === 0 ? (
        <div className="empty">No v1 bot.</div>
      ) : (
        <div className="cards">
          {accounts.map((a) => (
            <button key={a.id} className="card account-card" onClick={() => go(`#/v1/account/${a.id}`)}>
              <div className="row between">
                <b>{a.name}</b>
                <span className={`badge ${a.state}`}>{a.state}</span>
              </div>
              {"budget" in a ? (
                <>
                  <div className="big">{ada((a as AccountStatus).balance.find((b) => b.unit === "lovelace")?.quantity ?? 0)} ADA</div>
                  <div className="quote">“{a.intent}”</div>
                </>
              ) : (
                <div className="muted">{a.error}</div>
              )}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
