import { useCallback, useEffect, useRef, useState } from "react";

import { AccountView } from "./AccountView";
import { FighterSelect, NewAgent, Steps } from "./Agents";
import { type AccountStatus, type Status, api } from "./api";
import { ArenaMcp } from "./ArenaMcp";
import { type DuelBrief, arenaApi } from "./arena-api";
import { DuelPage } from "./Duel";
import { Fight } from "./Fight";
import { ada, errorMessage, short } from "./format";
import { NewBot } from "./NewBot";
import { type Connected, walletsInstalled } from "./owner";
import { type Player, connectCip30, demoPlayer, forgetDemoWallet, forgetTestWallet, hasDemoWallet, savedTestWallet, testPlayer, testWallets } from "./player";
import { Rescue } from "./Rescue";
import { CORNER, Robot } from "./Robot";
import { music } from "./music";
import { OpenMatches } from "./OpenMatches";
import { LiveNow } from "./LiveNow";
import { Overlay } from "./Overlay";
import { justUnlocked, musicOn, setMusic, setSfx, sfx, unlock, useAudioStatus } from "./sfx";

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
  const parts = path.split("/").filter(Boolean);
  // Old links to the smart-wallet pages used "#/v1/…".
  if (parts[0] === "v1") parts[0] = "wallet";
  return { parts, query: new URLSearchParams(query), go: (h: string) => (location.hash = h) };
}

export function App() {
  const [status, setStatus] = useState<Status | null | "down">(null);
  const [player, setPlayer] = useState<Player | null>(null);
  const [me, setMe] = useState<{ address: string; pkh: string } | null>(null);
  const [error, setError] = useState("");
  const { parts, query, go } = useRoute();

  // One sign-in per address at a time: in dev, React mounts twice and the
  // auto-resume would otherwise ask for two nonces and sign the stale one.
  const signing = useRef(new Map<string, Promise<void>>());
  const signIn = useCallback((p: Player) => {
    const running = signing.current.get(p.address);
    if (running) return running;
    const run = (async () => {
      setError("");
      try {
        const { payloadHex } = await api.nonce(p.address);
        await api.verify(p.address, await p.signData(payloadHex));
        setMe(await api.me());
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        signing.current.delete(p.address);
      }
    })();
    signing.current.set(p.address, run);
    return run;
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
    const test = savedTestWallet();
    if (test) void use(() => testPlayer(test));
    else if (hasDemoWallet()) void use(() => demoPlayer());
  }, [use]);

  // Garage and title screens get the calm loop; the duel page picks its own.
  useEffect(() => {
    if (parts[0] !== "duel") music(parts[0] === "wallet" || parts[0] === "rescue" || parts[0] === "overlay" ? null : "menu");
  }, [parts[0]]);

  const down = status === "down";
  const mode = status && status !== "down" ? status.arena?.mode ?? "off" : "off";
  const llmReady = status !== null && status !== "down" && status.llm.ready;
  const walletConn: Connected | null = player?.browser ? { wallet: player.browser, address: player.address, name: player.name } : null;
  const signedIn = Boolean(me && player && me.pkh === player.pkh);

  // The OBS overlay: no site chrome, a transparent page.
  if (parts[0] === "overlay" && parts[1]) return <Overlay id={parts[1]} />;

  let body;
  if (down || parts[0] === "rescue") {
    body = <Rescue wallet={walletConn} onBack={down ? undefined : () => go("#/")} />;
  } else if (parts[0] === "duel" && parts[1]) {
    body = <DuelPage id={parts[1]} player={player} me={signedIn ? me : null} mode={mode} go={go} />;
  } else if (!signedIn) {
    body = <Hero mode={mode} player={player} onCip30={(id) => use(() => connectCip30(id))} onDemo={() => use(() => demoPlayer())} onTest={(w) => use(() => testPlayer(w))} onSignIn={() => player && signIn(player)} />;
  } else if (parts[0] === "agents" && parts[1] === "new") {
    const then = query.get("then");
    body = <NewAgent llmReady={llmReady} onSaved={(a) => go(then ? `#/duel/${then}` : `#/fight/${a.id}`)} onCancel={() => go(then ? `#/duel/${then}` : "#/")} />;
  } else if (parts[0] === "fight" && parts[1]) {
    body = <Fight agentId={parts[1]} player={player!} mode={mode} onOpened={(id) => go(`#/duel/${id}`)} onBack={() => go("#/")} />;
  } else if (parts[0] === "wallet") {
    body =
      parts[1] === "new" && walletConn ? (
        <NewBot wallet={walletConn} llmReady={llmReady} onCreated={(id) => go(`#/wallet/account/${id}`)} onCancel={() => go("#/wallet")} />
      ) : parts[1] === "account" && parts[2] ? (
        <AccountView id={parts[2]} wallet={walletConn} llmReady={llmReady} onBack={() => go("#/wallet")} />
      ) : (
        <WalletHome wallet={walletConn} go={go} />
      );
  } else {
    body = <Home go={go} />;
  }

  return (
    <div className={`page ${parts[0] === "wallet" || parts[0] === "rescue" || down ? "classic" : ""}`}>
      <Backdrop />
      <header className="top">
        <button className="brand" onClick={() => go("#/")}>
          <span className="logo">BOT BRAWL</span>
          <small>AI TRADING BOTS · HEAD TO HEAD · CARDANO</small>
        </button>
        <div className="top-right">
          <SoundPills />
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
            <WalletPicker mode={mode} onCip30={(id) => use(() => connectCip30(id))} onDemo={() => use(() => demoPlayer())} onTest={(w) => use(() => testPlayer(w))} />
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
                if (player?.kind === "test") forgetTestWallet();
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
          The Bot Brawl server is not reachable. Your smart-wallet bots live on-chain, and this page can still revoke the agent or exit with everything, talking to the chain directly.
        </div>
      )}

      <main>{body}</main>
      {parts[0] === "duel" && <SoundGate />}
      <footer>
        Cardano preprod · Minswap V2 · <button className="link" onClick={() => go("#/wallet")}>smart-wallet bots</button> ·{" "}
        <button className="link" onClick={() => go("#/rescue")}>exit a smart-wallet bot without the server</button>
      </footer>
    </div>
  );
}

/** SOUND (everything) and MUSIC toggles. While the browser still has audio locked, SOUND reads "TAP FOR SOUND". */
function SoundPills() {
  const status = useAudioStatus();
  const [m, setM] = useState(musicOn());
  return (
    <>
      <button
        className={`pill sound snd-${status}`}
        onClick={() => {
          if (status === "locked" || justUnlocked()) unlock();
          else setSfx(status === "off");
          setTimeout(() => sfx.coin(), 80);
        }}
        title="Sound effects, announcer and music"
      >
        {status === "off" ? "♪ SOUND OFF" : status === "locked" ? "♪ TAP FOR SOUND" : "♪ SOUND ON"}
      </button>
      {status !== "off" && (
        <button
          className={`pill sound ${m ? "" : "muted"}`}
          onClick={() => {
            setMusic(!m);
            setM(!m);
          }}
          title="Background music"
        >
          {m ? "♫ MUSIC ON" : "♫ MUSIC OFF"}
        </button>
      )}
    </>
  );
}

/** In the arena, a big button while sound is locked: a tab opened from a link is silent until the first click. */
function SoundGate() {
  const status = useAudioStatus();
  if (status !== "locked") return null;
  return (
    <button className="sound-gate" onClick={() => (unlock(), setTimeout(() => sfx.coin(), 80))}>
      ♪ PRESS FOR SOUND
    </button>
  );
}

function WalletPicker(p: { mode: string; onCip30: (id: string) => void; onDemo: () => void; onTest: (word: string) => void; big?: boolean }) {
  const wallets = walletsInstalled();
  return (
    <span className={`wallets ${p.big ? "big" : ""}`}>
      {wallets.map((w) => (
        <button key={w.id} className="btn small" onClick={() => p.onCip30(w.id)}>
          <img src={w.icon} alt="" /> {w.name}
        </button>
      ))}
      {testWallets().map((w) => (
        <button key={`test-${w}`} className="btn small demo" onClick={() => p.onTest(w)} title={`Development only: the public test phrase "${w}" ×24`}>
          🧪 {w}
        </button>
      ))}
      {p.mode === "fake" && (
        <button className="btn small demo" onClick={p.onDemo} title="A throwaway key made in this tab, for the practice arena">
          Demo wallet
        </button>
      )}
      {wallets.length === 0 && p.mode !== "fake" && testWallets().length === 0 && <span className="pill warn">no Cardano wallet found</span>}
    </span>
  );
}

function Hero(p: { mode: string; player: Player | null; onCip30: (id: string) => void; onDemo: () => void; onTest: (word: string) => void; onSignIn: () => void }) {
  return (
    <section className="hero">
      <div className="hero-credit">© PREPROD ARCADE · 1 CREDIT = YOUR STAKE IN tADA</div>
      <div className="hero-stage">
        <div className="hero-bot left">
          <Robot style="momentum" color={CORNER.a} mood="attack" size={200} />
        </div>
        <div className="hero-mid">
          <div className="hero-logo">
            BOT
            <br />
            BRAWL
          </div>
          <div className="hero-tag">
            AI TRADING BOTS · HEAD TO HEAD
            <br />
            <span>THE BETTER BOT TAKES BOTH</span>
          </div>
        </div>
        <div className="hero-bot right">
          <Robot style="dip" color={CORNER.b} mood="attack" flip size={200} />
        </div>
      </div>
      <p className="lede center dialog">
        Tell a bot how to trade in one sentence. Stake tADA and take on anyone's bot in an open match, or challenge a friend. Both bots trade the same Cardano pool on their own while you shout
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
            <div className="blink">INSERT COIN</div>
            <WalletPicker mode={p.mode} onCip30={p.onCip30} onDemo={p.onDemo} onTest={p.onTest} big />
          </>
        )}
        {p.mode === "fake" && !p.player && <p className="muted small">Practice arena: a demo wallet is enough and no real tADA moves. Two tabs = two players.</p>}
        {p.mode !== "off" && <LiveNow go={(h) => (location.hash = h)} />}
        {p.mode !== "off" && <OpenMatches go={(h) => (location.hash = h)} title="IN THE RING NOW" />}
      </div>
    </section>
  );
}

/** A tiny seeded random, so the skyline is the same on every load. */
function seeded(seed: number) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}
const STARS = (() => {
  const r = seeded(7);
  const tint = ["#FFFFFF", "#FFD23F", "#9AE6FF"];
  return Array.from({ length: 110 }, () => `${Math.round(r() * 2400)}px ${Math.round(r() * 700)}px 0 ${tint[Math.floor(r() * 3)]}`).join(",");
})();
const CITY = (() => {
  const r = seeded(11);
  const out: { x: number; w: number; h: number; lit: string[] }[] = [];
  const lights = ["#FFD23F", "#FF7BD5", "#2EC4FF", "", "", ""];
  for (let x = 0; x < 2400; ) {
    const w = [60, 80, 100, 120][Math.floor(r() * 4)];
    const h = [90, 130, 170, 210, 250][Math.floor(r() * 5)];
    out.push({ x, w, h, lit: Array.from({ length: 6 }, () => lights[Math.floor(r() * lights.length)]) });
    x += w;
  }
  return out;
})();

/** The pixel night: stars, a blocky moon, a lit skyline and the street, under scanlines. */
function Backdrop() {
  return (
    <div className="backdrop" aria-hidden>
      <div className="sky" />
      <div className="stars" style={{ boxShadow: STARS }} />
      <div className="moon" />
      <div className="city">
        {CITY.map((b) => (
          <div key={b.x} className="bldg" style={{ left: b.x, width: b.w, height: b.h + 60 }}>
            {b.w >= 80 &&
              b.lit.map((c, i) => (c ? <i key={i} style={{ left: 12 + (i % 3) * 22, top: 18 + Math.floor(i / 3) * 28, background: c }} /> : null))}
          </div>
        ))}
      </div>
      <div className="street" />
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
      <LiveNow go={go} />
      <OpenMatches me={me} go={go} title="OPEN MATCHES" empty="Nobody's in the ring right now. Pick a fighter below and open a match: it shows up here for anyone to take." />
      <FighterSelect onPick={(a) => go(`#/fight/${a.id}`)} onNew={() => go("#/agents/new")} />
      <h2 className="shout-title small">FIGHT RECORD</h2>
      {duels === null ? (
        <p className="muted">Loading…</p>
      ) : shown.length === 0 ? (
        <div className="empty">No fights yet. Take an open match above, or pick a fighter and open one.</div>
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
      <ArenaMcp />
    </section>
  );
}

/** The smart-wallet pages: per-owner bots, each in its own smart wallet. */
function WalletHome({ wallet, go }: { wallet: Connected | null; go: (h: string) => void }) {
  const [accounts, setAccounts] = useState<Awaited<ReturnType<typeof api.accounts>> | null>(null);
  useEffect(() => {
    api.accounts().then(setAccounts, () => setAccounts([]));
  }, []);
  return (
    <section>
      <div className="row between">
        <h2>Smart-wallet bots</h2>
        <button className="btn primary" disabled={!wallet} onClick={() => go("#/wallet/new")} title={wallet ? "" : "Connect a CIP-30 wallet first"}>
          Build a new bot
        </button>
      </div>
      {accounts === null ? (
        <p className="muted">Loading…</p>
      ) : accounts.length === 0 ? (
        <div className="empty">No smart-wallet bot yet.</div>
      ) : (
        <div className="cards">
          {accounts.map((a) => (
            <button key={a.id} className="card account-card" onClick={() => go(`#/wallet/account/${a.id}`)}>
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
