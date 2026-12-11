import { useEffect, useState } from "react";

import { type Agent, type Style, arenaApi } from "./arena-api";
import { errorMessage } from "./format";
import { Robot } from "./Robot";
import { sfx } from "./sfx";

const EXAMPLES = [
  { icon: "▸", text: "Ride the momentum: buy when MIN pumps, bail the moment it turns. Aggressive." },
  { icon: "▸", text: "Patient dip buyer. Only buy after a real drop, take profit at +2%, keep a winner into the bell." },
  { icon: "▸", text: "Careful. Small trades, protect the stake, I'd rather tie than lose." },
  { icon: "▸", text: "Full degen. All in early and ride it to the bell." },
];

export const STYLE_INFO: Record<Style, { label: string; color: string; blurb: string }> = {
  momentum: { label: "RACER", color: "#FF3B5C", blurb: "Chases pumps" },
  dip: { label: "CLAWBOT", color: "#2EC4FF", blurb: "Catches knives" },
  steady: { label: "TANK", color: "#3DDC84", blurb: "Never panics" },
  degen: { label: "ROCKET", color: "#B266FF", blurb: "All gas, no brakes" },
};
export const STYLE_LABEL: Record<Style, string> = { momentum: "Momentum", dip: "Dip buyer", steady: "Steady", degen: "Degen" };

/** Step 1: the player's words become an agent's playbook. */
export function NewAgent(p: { llmReady: boolean; onSaved: (a: Agent) => void; onCancel: () => void }) {
  const [words, setWords] = useState("");
  const [draft, setDraft] = useState<Omit<Agent, "id" | "createdAt" | "updatedAt" | "words"> | null>(null);
  const [by, setBy] = useState<"llm" | "rules" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const runDraft = async () => {
    setError("");
    setBusy(true);
    sfx.zap();
    try {
      const d = await arenaApi.draft(words);
      setDraft({ name: d.name, playbook: d.playbook, style: d.style, aggression: d.aggression });
      setBy(d.by);
      sfx.coin();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setError("");
    try {
      const a = await arenaApi.createAgent({ ...draft, words });
      sfx.fight();
      p.onSaved(a);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  const style = draft?.style ?? "momentum";
  return (
    <section className="forge">
      <Steps at={1} />
      <div className="forge-grid">
        <div className={`forge-show ${busy ? "forging" : ""}`} style={{ "--c": STYLE_INFO[style].color } as React.CSSProperties}>
          <div className="workshop-tag">MEANWHILE, IN THE WORKSHOP…</div>
          <div className="lamp" />
          <div className="forge-robot">
            {draft ? (
              <Robot style={draft.style} color={STYLE_INFO[draft.style].color} mood={busy ? "think" : "win"} size={230} />
            ) : (
              <div className="mystery">?</div>
            )}
          </div>
          <div className="bench" />
          {busy && (
            <>
              <span className="sfx-word bzzt">BZZT!</span>
              <span className="sfx-word klang">KLANG!</span>
            </>
          )}
          <div className="forge-name">{draft?.name || (busy ? "FORGING…" : "YOUR FIGHTER")}</div>
          {draft && (
            <div className="statline">
              <span className="class-tag" style={{ background: STYLE_INFO[draft.style].color }}>
                {STYLE_INFO[draft.style].label}
              </span>
              <Meter label="AGGRO" value={draft.aggression} />
            </div>
          )}
        </div>
        <div className="forge-form">
          <h1 className="shout-title">FORGE YOUR FIGHTER</h1>
          <p className="lede">
            Tell it how to trade, in your own words. {p.llmReady ? "The AI writes its playbook." : "The AI is offline: a playbook is picked from your words."}
          </p>
          <label className="orders">
            <span>YOUR ORDERS</span>
            <textarea rows={3} value={words} onChange={(e) => setWords(e.target.value)} placeholder="e.g. Buy the dips, take profit fast, hold a winner into the bell." />
          </label>
          <div className="examples">
            {EXAMPLES.map((x) => (
              <button key={x.text} className="chip" onClick={() => setWords(x.text)}>
                {x.icon} {x.text}
              </button>
            ))}
          </div>
          <div className="row">
            <button className="btn arcade gold" disabled={!words.trim() || busy} onClick={runDraft}>
              {busy && !draft ? "FORGING… (10–20 s)" : draft ? "RE-FORGE" : "FORGE IT!"}
            </button>
            <button className="link" onClick={p.onCancel}>
              cancel
            </button>
          </div>
          {error && <div className="banner error">{error}</div>}
          {draft && (
            <div className="panel">
              <div className="row between">
                <b className="panel-title">PLAYBOOK</b>
                <span className="tag">{by === "llm" ? "WRITTEN BY THE AI" : "PICKED BY RULES"}</span>
              </div>
              <AgentFields value={draft} onChange={setDraft} />
              <button className="btn arcade go" disabled={busy || !draft.name.trim()} onClick={save}>
                SAVE &amp; PICK A FIGHT
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function Meter({ label, value }: { label: string; value: number }) {
  return (
    <span className="meter">
      <small>{label}</small>
      {[1, 2, 3, 4, 5].map((i) => (
        <i key={i} className={i <= value ? "on" : ""} />
      ))}
    </span>
  );
}

type Editable = Pick<Agent, "name" | "playbook" | "style" | "aggression">;

export function AgentFields<T extends Editable>(p: { value: T; onChange: (v: T) => void }) {
  const v = p.value;
  return (
    <div className="fields">
      <label>
        <span>NAME</span>
        <input value={v.name} maxLength={40} onChange={(e) => p.onChange({ ...v, name: e.target.value })} />
      </label>
      <label>
        <span>RULES IT FIGHTS BY</span>
        <textarea rows={5} value={v.playbook} onChange={(e) => p.onChange({ ...v, playbook: e.target.value })} />
        <small className="muted">The AI reads these before every move. What you shout from the corner overrides them.</small>
      </label>
      <div className="class-pick">
        {(Object.keys(STYLE_INFO) as Style[]).map((s) => (
          <button
            key={s}
            type="button"
            className={`class-btn ${v.style === s ? "on" : ""}`}
            style={{ "--c": STYLE_INFO[s].color } as React.CSSProperties}
            onClick={() => {
              sfx.click();
              p.onChange({ ...v, style: s });
            }}
          >
            <Robot style={s} color={STYLE_INFO[s].color} size={44} />
            <b>{STYLE_INFO[s].label}</b>
            <small>{STYLE_INFO[s].blurb}</small>
          </button>
        ))}
      </div>
      <label>
        <span>AGGRESSION {"■".repeat(v.aggression)}{"□".repeat(5 - v.aggression)}</span>
        <input type="range" min={1} max={5} value={v.aggression} onChange={(e) => p.onChange({ ...v, aggression: Number(e.target.value) })} />
      </label>
    </div>
  );
}

/** The player's agents as a fighter-select grid. */
export function FighterSelect(p: { onPick: (a: Agent) => void; onNew: () => void; pickLabel?: string }) {
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    arenaApi.agents().then(setAgents, (e) => setError(errorMessage(e)));
  }, []);
  if (error) return <div className="banner error">{error}</div>;
  if (!agents) return <div className="loading">LOADING FIGHTERS<span className="dots" /></div>;
  return (
    <div className="select-grid">
      {agents.map((a) => {
        const info = STYLE_INFO[a.style];
        return (
          <div key={a.id} className="fcard" style={{ "--c": info.color } as React.CSSProperties} onMouseEnter={() => sfx.click()}>
            <div className="fcard-top">
              <span className="class-tag" style={{ background: info.color }}>
                {info.label}
              </span>
              <span className="record num">
                {a.wins ?? 0}W-{(a.duels ?? 0) - (a.wins ?? 0)}L
              </span>
            </div>
            <div className="fcard-robot">
              <Robot style={a.style} color={info.color} size={130} />
            </div>
            <div className="fcard-name">{a.name}</div>
            <Meter label="AGGRO" value={a.aggression} />
            <div className="fcard-book">{a.playbook}</div>
            <button className="btn arcade gold" onClick={() => p.onPick(a)}>
              {p.pickLabel ?? "FIGHT!"}
            </button>
          </div>
        );
      })}
      <button className="fcard new" onClick={p.onNew}>
        <span className="plus">+</span>
        <b>NEW FIGHTER</b>
        <small>forged from one sentence</small>
      </button>
    </div>
  );
}

export function Steps({ at }: { at: 1 | 2 | 3 | 4 }) {
  const steps = ["FORGE", "CHALLENGE", "BRAWL", "PAYDAY"];
  return (
    <ol className="steps">
      {steps.map((s, i) => (
        <li key={s} className={i + 1 === at ? "on" : i + 1 < at ? "done" : ""}>
          <span>{i + 1}</span> {s}
        </li>
      ))}
    </ol>
  );
}
