import { useCallback, useEffect, useState } from "react";

import { AccountView } from "./AccountView";
import { type AccountStatus, type Status, api } from "./api";
import { ada, errorMessage, short } from "./format";
import { NewMandate } from "./NewMandate";
import { type Connected, connect, walletsInstalled } from "./owner";
import { Rescue } from "./Rescue";

type View = { name: "home" } | { name: "new" } | { name: "account"; id: string } | { name: "rescue" };

export function App() {
  const [status, setStatus] = useState<Status | null | "down">(null);
  const [wallet, setWallet] = useState<Connected | null>(null);
  const [me, setMe] = useState<{ address: string; pkh: string } | null>(null);
  const [view, setView] = useState<View>({ name: "home" });
  const [error, setError] = useState("");

  useEffect(() => {
    api.status().then(setStatus, () => setStatus("down"));
    api.me().then(setMe, () => setMe(null));
  }, []);

  const signIn = useCallback(async (w: Connected) => {
    setError("");
    try {
      const { payloadHex } = await api.nonce(w.address);
      const sig = await w.wallet.signData(payloadHex, w.address, false);
      await api.verify(w.address, sig);
      setMe(await api.me());
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  const onConnect = async (name: string) => {
    setError("");
    try {
      const w = await connect(name);
      setWallet(w);
      if (status !== "down" && (!me || me.address !== w.address)) await signIn(w);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const down = status === "down";
  return (
    <div className="page">
      <header className="top">
        <button className="brand" onClick={() => setView({ name: "home" })}>
          <span className="seal">M</span>
          <span>
            <b>Mandate</b>
            <small>rules your agent cannot break</small>
          </span>
        </button>
        <div className="top-right">
          {status && status !== "down" && (
            <span className="pill">
              {status.network} · {status.via} · {status.llm.ready ? `agent: ${status.llm.model}` : "agent model offline"}
            </span>
          )}
          {down && <span className="pill warn">server off</span>}
          {wallet ? (
            <span className="pill mono" title={wallet.address}>
              {wallet.name} · {short(wallet.address, 12, 6)}
            </span>
          ) : (
            <WalletPicker onPick={onConnect} />
          )}
          {me && !down && (
            <button
              className="link"
              onClick={async () => {
                await api.logout();
                setMe(null);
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
          The Mandate server is not reachable. That is fine: your accounts live on-chain, and this page can still revoke the agent or
          exit with everything, talking to the chain directly.
        </div>
      )}

      <main>
        {down || view.name === "rescue" ? (
          <Rescue wallet={wallet} onBack={down ? undefined : () => setView({ name: "home" })} />
        ) : view.name === "new" && wallet && me ? (
          <NewMandate wallet={wallet} llmReady={status !== null && status.llm.ready} onCreated={(id) => setView({ name: "account", id })} onCancel={() => setView({ name: "home" })} />
        ) : view.name === "account" && me ? (
          <AccountView id={view.id} wallet={wallet} llmReady={status !== null && status.llm.ready} onBack={() => setView({ name: "home" })} />
        ) : (
          <Home wallet={wallet} me={me} onSignIn={() => wallet && signIn(wallet)} onConnect={onConnect} go={setView} />
        )}
      </main>
      <footer>
        Cardano preprod · built on IOG's ContractsLibrary smart wallet · Minswap V2 · <button className="link" onClick={() => setView({ name: "rescue" })}>exit without the server</button>
      </footer>
    </div>
  );
}

function WalletPicker({ onPick }: { onPick: (name: string) => void }) {
  const wallets = walletsInstalled();
  if (wallets.length === 0) return <span className="pill warn">no Cardano wallet found</span>;
  return (
    <span className="wallets">
      {wallets.map((w) => (
        <button key={w.id} className="btn small" onClick={() => onPick(w.id)}>
          <img src={w.icon} alt="" /> {w.name}
        </button>
      ))}
    </span>
  );
}

function Home(p: {
  wallet: Connected | null;
  me: { address: string } | null;
  onSignIn: () => void;
  onConnect: (name: string) => void;
  go: (v: View) => void;
}) {
  const [accounts, setAccounts] = useState<Awaited<ReturnType<typeof api.accounts>> | null>(null);
  useEffect(() => {
    if (p.me) api.accounts().then(setAccounts, () => setAccounts([]));
  }, [p.me]);

  if (!p.me) {
    return (
      <section className="hero">
        <h1>
          Give an AI agent a budget,
          <br />
          not your keys.
        </h1>
        <p className="lede">
          Say in plain words what the agent may do. You sign it once, and it becomes rules in a Cardano smart wallet: a daily budget,
          the pools and prices it may trade at, who it may pay, and when it stops. Anything outside them fails on-chain, even if the
          agent's key is stolen. You can revoke it or take everything back at any time, with or without our server.
        </p>
        <ol className="how">
          <li>
            <b>Write</b> what you want, in your words.
          </li>
          <li>
            <b>Check</b> the rules drafted from them, and sign.
          </li>
          <li>
            <b>Let it work</b>; watch every move, and every attack fail.
          </li>
        </ol>
        {!p.wallet ? (
          <div className="cta">
            <span>Connect a preprod wallet to start:</span> <WalletPicker onPick={p.onConnect} />
          </div>
        ) : (
          <button className="btn primary" onClick={p.onSignIn}>
            Sign in with {p.wallet.name}
          </button>
        )}
      </section>
    );
  }

  return (
    <section>
      <div className="row between">
        <h2>Your mandates</h2>
        <button className="btn primary" disabled={!p.wallet} onClick={() => p.go({ name: "new" })} title={p.wallet ? "" : "Connect your wallet first"}>
          Write a new mandate
        </button>
      </div>
      {!p.wallet && <p className="muted">Connect your wallet to create a mandate or sign for one.</p>}
      {accounts === null ? (
        <p className="muted">Loading…</p>
      ) : accounts.length === 0 ? (
        <div className="empty">No mandate yet. Write your first one: it takes a sentence and three signatures.</div>
      ) : (
        <div className="cards">
          {accounts.map((a) => (
            <button key={a.id} className="card account-card" onClick={() => p.go({ name: "account", id: a.id })}>
              <div className="row between">
                <b>{a.name}</b>
                <span className={`badge ${a.state}`}>{a.state}</span>
              </div>
              {"budget" in a ? (
                <>
                  <div className="big">{ada((a as AccountStatus).balance.find((b) => b.unit === "lovelace")?.quantity ?? 0)} ADA</div>
                  <div className="muted">
                    {ada(a.budget.leftTodayLovelace)} of {ada(a.budget.dailyLovelace)} ADA left today
                  </div>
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
