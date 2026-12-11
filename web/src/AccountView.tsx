import { useCallback, useEffect, useRef, useState } from "react";
import { PREPROD_POOLS } from "bot-brawl-off-chain";

import { API_BASE, type AccountDetail, type ActionResult, type FeedEvent, api } from "./api";
import { ada, ago, errorMessage, maxPrice, short, when } from "./format";
import { type Connected, exit, explorerAddr, explorerTx, restore, revoke, saveAccount } from "./owner";

const tickerOf = (unit: string) => PREPROD_POOLS.find((p) => p.tokenUnit === unit);
const tokenAmount = (unit: string, q: string) => {
  const t = tickerOf(unit);
  return t ? `${(Number(q) / 10 ** t.decimals).toLocaleString("en-US", { maximumFractionDigits: 2 })} ${t.ticker}` : `${q} × ${short(unit, 8, 4)}`;
};

export function AccountView(p: { id: string; wallet: Connected | null; llmReady: boolean; onBack: () => void }) {
  const [a, setA] = useState<AccountDetail | null>(null);
  const [events, setEvents] = useState<FeedEvent[]>([]);
  const [error, setError] = useState("");
  const [ownerBusy, setOwnerBusy] = useState("");

  const load = useCallback(async () => {
    try {
      const d = await api.account(p.id);
      setA(d);
      setEvents(d.events);
      saveAccount({ id: d.id, name: d.name, definition: d.definition, savedAt: Date.now() });
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [p.id]);

  // Poll rather than hold a stream open: a scale-to-zero backend bills only
  // while a request runs. Faster while the tab is visible.
  useEffect(() => {
    void load();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 6000);
    return () => clearInterval(t);
  }, [p.id, load]);

  const owner = async (label: string, fn: () => Promise<string | string[]>) => {
    if (!a || !p.wallet) return;
    setOwnerBusy(label);
    setError("");
    try {
      const hashes = await fn();
      const list = Array.isArray(hashes) ? hashes : [hashes];
      await api.ownerEvent(a.id, label, list[0]).catch(() => undefined);
      setTimeout(load, 20_000);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setOwnerBusy("");
    }
  };

  if (!a) return <section>{error ? <div className="banner error">{error}</div> : <p className="muted">Loading the account…</p>}</section>;

  const lovelace = a.balance.find((b) => b.unit === "lovelace")?.quantity ?? "0";
  const spent = Number(a.budget.spentTodayLovelace);
  const daily = Number(a.budget.dailyLovelace);
  const active = a.state === "active";

  return (
    <section>
      <button className="link" onClick={p.onBack}>
        ← all bots
      </button>
      <div className="row between">
        <h2>
          {a.name} <span className={`badge ${a.state}`}>{a.state}</span>
        </h2>
        <a className="mono small" href={explorerAddr(a.addresses.wallet)} target="_blank" rel="noreferrer">
          {short(a.addresses.wallet, 14, 8)}
        </a>
      </div>
      {a.intent && <div className="quote big-quote">“{a.intent}”</div>}
      {error && <div className="banner error">{error}</div>}

      <div className="grid3">
        <div className="card stat">
          <small>In the account</small>
          <div className="big">{ada(lovelace)} ADA</div>
          {a.balance
            .filter((b) => b.unit !== "lovelace" && !b.unit.startsWith(a.id))
            .map((b) => (
              <div key={b.unit}>{tokenAmount(b.unit, b.quantity)}</div>
            ))}
          {a.inboxUtxos > 0 && (
            <div className="muted">
              + in the inbox: {a.inbox.map((b) => (b.unit === "lovelace" ? `${ada(b.quantity)} ADA` : tokenAmount(b.unit, b.quantity))).join(", ")}
            </div>
          )}
        </div>
        <div className="card stat">
          <small>Today's budget</small>
          <div className="big">{ada(a.budget.leftTodayLovelace)} ADA left</div>
          <div className="bar">
            <div style={{ width: `${Math.min(100, (spent / daily) * 100)}%` }} />
          </div>
          <div className="muted">
            {ada(spent)} of {ada(daily)} spent · resets {when(a.budget.resetsAt)}
          </div>
        </div>
        <div className="card stat">
          <small>Rules end</small>
          <div className="big">{when(a.expiresAt)}</div>
          <div className="muted">agent fee wallet: {ada(a.agentLovelace)} ADA</div>
        </div>
      </div>

      <div className="grid2">
        <div className="col">
          <Rules a={a} />
          <AgentPanel a={a} llmReady={p.llmReady} disabled={!active} />
          <Attacks a={a} />
        </div>
        <div className="col">
          <div className="card owner">
            <h3>Your controls</h3>
            <p className="muted">Signed by your wallet, sent straight to the chain. They work with the Bot Brawl server off.</p>
            {!p.wallet && <p className="warn-text">Connect your wallet to use these.</p>}
            <div className="row">
              {a.state === "revoked" ? (
                <button className="btn" disabled={!p.wallet || !!ownerBusy} onClick={() => owner("Owner restored the agent", () => restore(a.definition, p.wallet!.wallet))}>
                  {ownerBusy === "Owner restored the agent" ? "Restoring…" : "Let the agent work again"}
                </button>
              ) : (
                <button className="btn danger" disabled={!p.wallet || !!ownerBusy || a.state === "closed"} onClick={() => owner("Owner revoked the agent", () => revoke(a.definition, p.wallet!.wallet))}>
                  {ownerBusy === "Owner revoked the agent" ? "Revoking…" : "Revoke the agent"}
                </button>
              )}
              <button
                className="btn"
                disabled={!p.wallet || !!ownerBusy || a.state === "closed"}
                onClick={() => {
                  if (confirm("Close the account and send everything in it, deposits included, to your wallet?")) void owner("Owner exited: account closed, everything returned", () => exit(a.definition, p.wallet!.wallet));
                }}
              >
                {ownerBusy.startsWith("Owner exited") ? "Exiting…" : "Exit with everything"}
              </button>
            </div>
          </div>
          <Feed events={events} />
          <McpCard id={a.id} />
        </div>
      </div>
    </section>
  );
}

function Rules({ a }: { a: AccountDetail }) {
  return (
    <div className="card">
      <h3>What the agent may do</h3>
      <ul className="rules">
        <li>
          Spend at most <b>{ada(a.rules.dailyBudgetLovelace)} ADA a day</b>, fees included
          {a.rules.budgetRule === "no-deposit" ? " (order deposits come back, so they do not count)" : ", order deposits included"}, and nothing after{" "}
          <b>{when(a.expiresAt)}</b>.
        </li>
        {a.pools.map((pl, i) => (
          <li key={i}>
            Buy <b>{pl.ticker ?? "tokens"}</b> on Minswap {pl.pair}: at most <b>{ada(pl.rule.maxIn)} ADA per order</b>, never above{" "}
            <b>{maxPrice(pl.rule, pl.decimals).toPrecision(4)} ADA</b> per {pl.ticker}. The tokens come back to this account; only you can cancel an order.
          </li>
        ))}
        {a.pools.length === 0 && <li>No trading.</li>}
        <li>
          Pay <b>you</b>
          {a.payees.length > 0 && (
            <>
              {" "}
              and{" "}
              {a.payees.map((x) => (
                <b key={x.address} title={x.address}>
                  {x.label}{" "}
                </b>
              ))}
            </>
          )}
          , no one else.
        </li>
        <li>Pay at most {ada(a.rules.maxTxFeeLovelace)} ADA in fees per transaction and {ada(a.rules.maxBatcherFee)} ADA per order to the batcher.</li>
      </ul>
    </div>
  );
}

function AgentPanel({ a, llmReady, disabled }: { a: AccountDetail; llmReady: boolean; disabled: boolean }) {
  const [chat, setChat] = useState(a.chat);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<string>("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [chat]);

  const send = async (text: string) => {
    setBusy(true);
    setChat((c) => [...c, { role: "user", content: text, at: Date.now() }]);
    setMsg("");
    try {
      const r = await api.chat(a.id, text);
      setChat((c) => [...c, { role: "assistant", content: r.answer, at: Date.now() }]);
    } catch (e) {
      setChat((c) => [...c, { role: "assistant", content: `(${errorMessage(e)})`, at: Date.now() }]);
    } finally {
      setBusy(false);
    }
  };

  const direct = async (label: string, name: string, args: Record<string, unknown> = {}) => {
    setBusy(true);
    setLast(`${label}…`);
    try {
      const r = await api.tool<any>(a.id, name, args);
      setLast(
        "ok" in r ? (r.ok ? `${r.summary} · ${r.txHash.slice(0, 10)}…` : `No: ${r.reason}`) : name === "quote_swap" ? `${r.sellAda} ADA buys about ${r.expectedTokens?.toFixed(1)} (floor ${r.floorTokens.toFixed(1)})` : JSON.stringify(r).slice(0, 200),
      );
    } catch (e) {
      setLast(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const pair = a.pools[0]?.pair;
  return (
    <div className="card agent">
      <h3>The agent</h3>
      {llmReady ? (
        <>
          <div className="chat">
            {chat.length === 0 && <p className="muted">Ask it to act, e.g. “buy 10 ADA of MIN if the price is under my limit”.</p>}
            {chat.map((m, i) => (
              <div key={i} className={`msg ${m.role}`}>
                {m.content}
              </div>
            ))}
            {busy && <div className="msg assistant muted">thinking…</div>}
            <div ref={end} />
          </div>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              if (msg.trim()) void send(msg.trim());
            }}
          >
            <input value={msg} onChange={(e) => setMsg(e.target.value)} placeholder={disabled ? "The agent is not active" : "Tell the agent…"} disabled={busy || disabled} />
            <button className="btn primary" disabled={busy || disabled || !msg.trim()}>
              Send
            </button>
          </form>
        </>
      ) : (
        <p className="muted">The agent's model is offline. You can still drive its tools directly:</p>
      )}
      <div className="row wrap">
        {pair && (
          <>
            <button className="chip" disabled={busy} onClick={() => direct("Quoting", "quote_swap", { pair, ada: 10 })}>
              quote 10 ADA on {pair}
            </button>
            <button className="chip" disabled={busy || disabled} onClick={() => direct("Swapping", "swap", { pair, ada: 10 })}>
              swap 10 ADA on {pair}
            </button>
          </>
        )}
        <button className="chip" disabled={busy || disabled || a.inboxUtxos === 0} onClick={() => direct("Collecting", "collect_proceeds")}>
          collect proceeds
        </button>
        <button className="chip" disabled={busy || disabled} onClick={() => direct("Paying you", "pay", { to: "owner", ada: 1 })}>
          pay me 1 ADA
        </button>
      </div>
      {last && <div className="result">{last}</div>}
    </div>
  );
}

function Attacks({ a }: { a: AccountDetail }) {
  const [list, setList] = useState<Record<string, { title: string; expect: string }>>({});
  const [results, setResults] = useState<Record<string, ActionResult | { error: string }>>({});
  const [busy, setBusy] = useState("");
  useEffect(() => {
    api.attacks().then(setList, () => setList({}));
  }, []);
  const run = async (kind: string) => {
    setBusy(kind);
    try {
      const r = await api.attack(a.id, kind);
      setResults((x) => ({ ...x, [kind]: r }));
    } catch (e) {
      setResults((x) => ({ ...x, [kind]: { error: errorMessage(e) } }));
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="card attacks">
      <h3>Try to break it</h3>
      <p className="muted">Each is a transaction signed with the agent's real key, as a thief holding it would sign it. The account's scripts run it; none can pass.</p>
      <ul>
        {Object.entries(list).map(([kind, x]) => {
          const r = results[kind];
          return (
            <li key={kind}>
              <button className="btn small" disabled={!!busy || a.state === "closed"} onClick={() => run(kind)}>
                {busy === kind ? "running…" : "try"}
              </button>
              <span>{x.title}</span>
              {r && ("error" in r ? <span className="warn-text">{r.error}</span> : r.ok ? <span className="stamp pass">PASSED ?!</span> : <span className="stamp" title={r.reason}>{r.code ?? "refused"}</span>)}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Feed({ events }: { events: FeedEvent[] }) {
  const sorted = [...events].sort((x, y) => y.at - x.at).slice(0, 60);
  return (
    <div className="card feed">
      <h3>Activity</h3>
      {sorted.length === 0 && <p className="muted">Nothing yet.</p>}
      <ul>
        {sorted.map((e) => (
          <li key={e.id} className={`ev ${e.kind} ${e.actor}`}>
            <div className="row between">
              <span className="who">{e.actor}</span>
              <span className="muted small">{ago(e.at)}</span>
            </div>
            <div>
              {e.code && <span className="stamp">{e.code}</span>} {e.title}
            </div>
            {e.detail && <div className="muted small">{e.detail}</div>}
            {e.txHash && (
              <a className="mono small" href={explorerTx(e.txHash)} target="_blank" rel="noreferrer">
                {e.txHash.slice(0, 16)}…
              </a>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function McpCard({ id }: { id: string }) {
  const [token, setToken] = useState("");
  const [repo, setRepo] = useState("<repo>");
  useEffect(() => {
    api.status().then((s) => s.repoDir && setRepo(s.repoDir), () => undefined);
  }, []);
  const origin = API_BASE || (typeof location !== "undefined" ? location.origin : "http://localhost:5173");
  const cmd = `claude mcp add bot-brawl -e BRAWL_URL=${origin} -e BRAWL_TOKEN=${token || "<token>"} -- node ${repo}/mcp/dist/index.js`;
  // (repo is this checkout's path when the backend runs locally; else "<repo>", a clone of the repository.)
  return (
    <div className="card">
      <h3>Use your own agent (MCP)</h3>
      <p className="muted">Claude Code, Codex or any MCP client can use this account's tools, inside the same rules.</p>
      {token ? (
        <>
          <p className="small">Copy it now; it is not shown again.</p>
          <pre className="mono small">{cmd}</pre>
        </>
      ) : (
        <button className="btn small" onClick={async () => setToken((await api.token(id)).token)}>
          Create a token
        </button>
      )}
    </div>
  );
}
