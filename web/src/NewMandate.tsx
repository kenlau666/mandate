import { useEffect, useState } from "react";
import { BOUNDS, type DraftMandate, clampDraft, fullOrdersPerDay, orderBudgetCost } from "mandate-off-chain";

import { type PoolQuote, api } from "./api";
import { errorMessage } from "./format";
import { type Connected, type Progress, explorerTx, setUpAccount } from "./owner";

const EXAMPLES = [
  "Buy MIN for me when it's cheap: at most 30 ADA a day, never pay more than 0.0125 ADA per MIN, no more than 15 ADA per order. Stop after two weeks.",
  "Dollar-cost average into tUSDM: 20 ADA a day, 10 ADA per order, only if the price is under 1.7 ADA. Run for 30 days.",
  "Keep my spending tight: 10 ADA a day, never trade, just pay me back when I ask. One week.",
];

const BLANK: DraftMandate = {
  name: "My mandate",
  dailyBudgetAda: 30,
  expiresInDays: 7,
  maxTxFeeAda: 2,
  maxBatcherFeeAda: 2,
  pools: [],
  payees: [],
  stated: [],
  notes: "",
};

/** Deposits an account locks, all returned on exit: reference scripts (~80 ADA) and stake registrations (4 × 2 ADA). */
const DEPOSITS_ADA = 90;

export function NewMandate(p: { wallet: Connected; llmReady: boolean; onCreated: (id: string) => void; onCancel: () => void }) {
  const [intent, setIntent] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [draft, setDraft] = useState<DraftMandate | null>(null);
  const [aiDraft, setAiDraft] = useState<DraftMandate | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const [pools, setPools] = useState<PoolQuote[]>([]);
  const [fund, setFund] = useState(100);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.pools().then(setPools, () => setPools([]));
  }, []);

  const runDraft = async () => {
    setError("");
    setDrafting(true);
    try {
      const r = await api.draft(intent);
      setDraft(r.draft);
      setAiDraft(r.draft);
      setIssues(r.issues);
      setFund(Math.max(50, Math.ceil(r.draft.dailyBudgetAda * 3)));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setDrafting(false);
    }
  };

  const create = async () => {
    if (!draft) return;
    setError("");
    setBusy(true);
    try {
      const { draft: final } = clampDraft(draft, 0);
      const agent = await api.newAgent();
      const plan = await setUpAccount({ wallet: p.wallet.wallet, address: p.wallet.address, draft: final, fundAda: fund, agent, onProgress: setProgress });
      const { id } = await api.register({ agentId: agent.id, name: final.name, intent, payees: final.payees, definition: plan.definition });
      p.onCreated(id);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  /** Where a field's value came from: the owner's words, the drafter, or the owner's edit. */
  const origin = (field: string, now: unknown, was: unknown): "stated" | "drafted" | "edited" => {
    if (!aiDraft || JSON.stringify(now) !== JSON.stringify(was)) return "edited";
    return draft?.stated.includes(field) ? "stated" : "drafted";
  };
  const set = (patch: Partial<DraftMandate>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const price = (pair: string) => pools.find((x) => x.pair === pair)?.priceAda ?? null;

  if (!draft) {
    return (
      <section className="narrow">
        <h2>What should your agent do?</h2>
        <p className="muted">Say it the way you would to a person. You will see every rule drafted from your words before you sign anything.</p>
        <textarea value={intent} onChange={(e) => setIntent(e.target.value)} rows={4} placeholder="e.g. Buy MIN for me when it's cheap…" autoFocus />
        <div className="examples">
          {EXAMPLES.map((x) => (
            <button key={x} className="chip" onClick={() => setIntent(x)}>
              {x}
            </button>
          ))}
        </div>
        {error && <div className="banner error">{error}</div>}
        <div className="row">
          <button className="btn primary" disabled={!intent.trim() || drafting || !p.llmReady} onClick={runDraft}>
            {drafting ? "Drafting…" : "Draft the rules"}
          </button>
          <button
            className="btn"
            onClick={() => {
              setDraft({ ...BLANK });
              setAiDraft(null);
            }}
          >
            Fill in the rules myself
          </button>
          <button className="link" onClick={p.onCancel}>
            cancel
          </button>
        </div>
        {!p.llmReady && <p className="muted">The drafting model is offline right now; you can fill in the rules yourself.</p>}
      </section>
    );
  }

  const a = aiDraft ?? BLANK;
  return (
    <section className="narrow wide">
      <h2>Check the mandate</h2>
      {intent && <div className="quote big-quote">“{intent}”</div>}
      <div className="legend">
        <span className="tag stated">from your words</span>
        <span className="tag drafted">chosen by the drafter</span>
        <span className="tag edited">changed by you</span>
      </div>
      <table className="draft">
        <tbody>
          <Row label="Name" o={origin("name", draft.name, a.name)}>
            <input value={draft.name} onChange={(e) => set({ name: e.target.value })} />
          </Row>
          <Row label="Daily budget" o={origin("dailyBudgetAda", draft.dailyBudgetAda, a.dailyBudgetAda)} hint="What the agent spends in a day (UTC): what it sells or pays, and fees. Order deposits come back, so they do not count.">
            <Num value={draft.dailyBudgetAda} onChange={(v) => set({ dailyBudgetAda: v })} bounds={BOUNDS.dailyBudgetAda} unit="ADA a day" />
          </Row>
          <Row label="Lasts" o={origin("expiresInDays", draft.expiresInDays, a.expiresInDays)} hint="After this the agent can do nothing; you can still exit.">
            <Num value={draft.expiresInDays} onChange={(v) => set({ expiresInDays: Math.round(v) })} bounds={BOUNDS.expiresInDays} unit="days" />
          </Row>
          {draft.pools.map((pool, i) => {
            const was = a.pools.find((x) => x.pair === pool.pair);
            const now = price(pool.pair);
            const upd = (patch: Partial<typeof pool>) => set({ pools: draft.pools.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
            return (
              <Row key={pool.pair} label={`Buy on ${pool.pair}`} o={origin("pools", pool, was)} hint="Minswap V2. Every order must get at least this price, or it does not fill.">
                <div className="stack">
                  <Num value={pool.maxPerOrderAda} onChange={(v) => upd({ maxPerOrderAda: v })} bounds={BOUNDS.maxPerOrderAda} unit="ADA at most per order" />
                  <Num value={pool.maxPriceAda} onChange={(v) => upd({ maxPriceAda: v })} bounds={[0, 1e9]} unit={`ADA per ${pool.pair.split("/")[1]} at most`} step="any" />
                  <OrderCost draft={draft} pool={pool} />
                  {now !== null && (
                    <small className={now > pool.maxPriceAda ? "warn-text" : "muted"}>
                      now {now.toPrecision(4)} ADA{now > pool.maxPriceAda ? ": above your limit, so the agent will wait" : ""}
                    </small>
                  )}
                  <button className="link" onClick={() => set({ pools: draft.pools.filter((_, j) => j !== i) })}>
                    remove
                  </button>
                </div>
              </Row>
            );
          })}
          <tr>
            <th>Pools</th>
            <td colSpan={2}>
              {pools
                .filter((x) => !draft.pools.some((d) => d.pair === x.pair))
                .map((x) => (
                  <button key={x.pair} className="chip" onClick={() => set({ pools: [...draft.pools, { pair: x.pair, maxPerOrderAda: 10, maxPriceAda: Number(((x.priceAda ?? 1) * 1.05).toPrecision(4)) }] })}>
                    + allow buying on {x.pair}
                  </button>
                ))}
              {draft.pools.length === 0 && <small className="muted"> No pool: the agent cannot trade.</small>}
            </td>
          </tr>
          <Row label="May pay" o={origin("payees", draft.payees, a.payees)} hint="You, always. Anyone else must be listed here.">
            <div className="stack">
              <span>you ({p.wallet.address.slice(0, 16)}…)</span>
              {draft.payees.map((x, i) => (
                <span key={i} className="row">
                  <input value={x.label} onChange={(e) => set({ payees: draft.payees.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)) })} style={{ width: 90 }} />
                  <input className="mono" value={x.address} onChange={(e) => set({ payees: draft.payees.map((y, j) => (j === i ? { ...y, address: e.target.value.trim() } : y)) })} />
                  <button className="link" onClick={() => set({ payees: draft.payees.filter((_, j) => j !== i) })}>
                    remove
                  </button>
                </span>
              ))}
              <button className="link" onClick={() => set({ payees: [...draft.payees, { label: "payee", address: "" }] })}>
                + add a payee
              </button>
            </div>
          </Row>
          <Row label="Fees" o={origin("maxTxFeeAda", [draft.maxTxFeeAda, draft.maxBatcherFeeAda], [a.maxTxFeeAda, a.maxBatcherFeeAda])} hint="Caps on what a transaction and a DEX batcher may take.">
            <div className="stack">
              <Num value={draft.maxTxFeeAda} onChange={(v) => set({ maxTxFeeAda: v })} bounds={BOUNDS.maxTxFeeAda} unit="ADA per transaction at most" step="any" />
              <Num value={draft.maxBatcherFeeAda} onChange={(v) => set({ maxBatcherFeeAda: v })} bounds={BOUNDS.maxBatcherFeeAda} unit="ADA per order to the batcher at most" step="any" />
            </div>
          </Row>
        </tbody>
      </table>
      {draft.notes && <div className="banner">Not in the mandate: {draft.notes}</div>}
      {issues.length > 0 && <div className="banner">Adjusted: {issues.join(" ")}</div>}

      <div className="card fund">
        <label>
          Put <Num value={fund} onChange={setFund} bounds={[10, 100000]} unit="ADA" /> in the account.
        </label>
        <p className="muted">
          About {DEPOSITS_ADA} ADA more goes into deposits (the account's scripts, published once so every agent transaction stays small),
          and 5 ADA to the agent for collateral. You get all of it back when you exit.
        </p>
      </div>

      {progress && (
        <ol className="progress">
          {progress.steps.map((s, i) => (
            <li key={i} className={s.state}>
              <span className="state">{s.state}</span> {s.title}{" "}
              {s.txHash && (
                <a href={explorerTx(s.txHash)} target="_blank" rel="noreferrer" className="mono">
                  {s.txHash.slice(0, 10)}…
                </a>
              )}
            </li>
          ))}
          {progress.note && <li className="note">{progress.note}</li>}
        </ol>
      )}
      {error && <div className="banner error">{error}</div>}
      <div className="row">
        <button className="btn primary" disabled={busy} onClick={create}>
          {busy ? "Working…" : "Sign the mandate"}
        </button>
        <button className="link" disabled={busy} onClick={() => setDraft(null)}>
          back to my words
        </button>
      </div>
    </section>
  );
}

/** What a full order uses of the daily budget, so the budget's size is not a surprise. */
function OrderCost({ draft, pool }: { draft: DraftMandate; pool: DraftMandate["pools"][number] }) {
  const c = orderBudgetCost(pool.maxPerOrderAda, draft.maxBatcherFeeAda);
  const n = fullOrdersPerDay(draft, pool);
  const r = (x: number) => Number(x.toFixed(2));
  return (
    <small className={n === 0 ? "warn-text" : "muted"}>
      A full order uses about {r(c.totalAda)} ADA of the budget: {r(c.swapAda)} sold, up to {r(c.batcherAda)} to the batcher, about {c.networkAda}{" "}
      network fee. Its {c.depositAda} ADA deposit is not counted: it comes back to the account.{" "}
      {n === 0 ? "The daily budget is too small for even one full order." : `${draft.dailyBudgetAda} ADA a day fits ${n} full order${n === 1 ? "" : "s"}.`}
    </small>
  );
}

function Row(p: { label: string; o: "stated" | "drafted" | "edited"; hint?: string; children: React.ReactNode }) {
  return (
    <tr className={`origin-${p.o}`}>
      <th>
        {p.label}
        {p.hint && <small>{p.hint}</small>}
      </th>
      <td>{p.children}</td>
      <td className="origin">
        <span className={`tag ${p.o}`}>{p.o === "stated" ? "your words" : p.o === "drafted" ? "drafter" : "you"}</span>
      </td>
    </tr>
  );
}

function Num(p: { value: number; onChange: (v: number) => void; bounds: readonly [number, number]; unit: string; step?: string }) {
  return (
    <span className="num">
      <input type="number" value={p.value} min={p.bounds[0]} max={p.bounds[1]} step={p.step ?? "1"} onChange={(e) => p.onChange(Number(e.target.value))} /> {p.unit}
    </span>
  );
}
