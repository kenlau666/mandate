import { useEffect, useState } from "react";
import { deserializeAddress } from "@meshsdk/core";
import type { AccountDefinition } from "bot-brawl-off-chain";

import { ada, errorMessage, short } from "./format";
import { type Connected, type SavedAccount, exit, explorerTx, readDirect, revoke, saveAccount, savedAccounts } from "./owner";

/**
 * Exit without the server: every account this browser has seen, read straight
 * from the chain, with the owner's revoke and exit. A definition can also be
 * pasted in (it is all it takes to rebuild the account's scripts).
 */
export function Rescue(p: { wallet: Connected | null; onBack?: () => void }) {
  const [list, setList] = useState<SavedAccount[]>(savedAccounts());
  const [paste, setPaste] = useState("");
  const [error, setError] = useState("");
  return (
    <section className="narrow wide">
      {p.onBack && (
        <button className="link" onClick={p.onBack}>
          ← back
        </button>
      )}
      <h2>Exit without the server</h2>
      <p className="muted">
        This page reads your accounts from the chain (Koios's public API) and builds your transactions in the browser. Your wallet signs
        them. Nothing here needs the Bot Brawl server.
      </p>
      {!p.wallet && <div className="banner">Connect the wallet that owns the account (top right).</div>}
      {list.length === 0 && <p className="muted">This browser has no saved account. Paste an account definition below.</p>}
      {list.map((s) => (
        <RescueCard key={s.id} saved={s} wallet={p.wallet} />
      ))}
      <details>
        <summary>Paste an account definition</summary>
        <textarea rows={5} className="mono" value={paste} onChange={(e) => setPaste(e.target.value)} placeholder='{"version":1,"network":"preprod","keys":{…},"rules":{…}}' />
        {error && <div className="banner error">{error}</div>}
        <button
          className="btn small"
          onClick={async () => {
            try {
              const def = JSON.parse(paste) as AccountDefinition;
              const { account } = await readDirect(def);
              saveAccount({ id: account.wallet.hash, name: "Pasted account", definition: def, savedAt: Date.now() });
              setList(savedAccounts());
              setPaste("");
            } catch (e) {
              setError(errorMessage(e));
            }
          }}
        >
          Add
        </button>
      </details>
    </section>
  );
}

function RescueCard({ saved, wallet }: { saved: SavedAccount; wallet: Connected | null }) {
  const [info, setInfo] = useState<{ lovelace: string; revoked: boolean; open: boolean } | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const read = () =>
    readDirect(saved.definition).then(
      ({ s }) =>
        setInfo({
          open: Boolean(s.wallet),
          revoked: s.wallet?.revoked ?? false,
          lovelace: s.wallet?.utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0",
        }),
      (e) => setMsg(errorMessage(e)),
    );
  useEffect(() => {
    void read();
  }, []);
  const act = async (label: string, fn: () => Promise<string | string[]>) => {
    setBusy(label);
    setMsg("");
    try {
      const r = await fn();
      const first = Array.isArray(r) ? r[0] : r;
      setMsg(`${label}: sent, ${first.slice(0, 12)}… (${explorerTx(first)})`);
      setTimeout(read, 30_000);
    } catch (e) {
      setMsg(errorMessage(e));
    } finally {
      setBusy("");
    }
  };
  const mine = wallet && deserializeAddress(wallet.address).pubKeyHash === saved.definition.keys.ownerPkh;
  return (
    <div className="card">
      <div className="row between">
        <b>{saved.name}</b>
        <span className="mono small">{short(saved.id, 10, 6)}</span>
      </div>
      {info ? (
        <p>
          {info.open ? (
            <>
              {ada(info.lovelace)} ADA · agent {info.revoked ? "revoked" : "active"}
            </>
          ) : (
            "closed"
          )}
        </p>
      ) : (
        <p className="muted">Reading the chain…</p>
      )}
      {wallet && !mine && <p className="warn-text">The connected wallet is not this account's owner.</p>}
      <div className="row">
        <button className="btn danger" disabled={!mine || !info?.open || info.revoked || !!busy} onClick={() => act("Revoke", () => revoke(saved.definition, wallet!.wallet))}>
          Revoke the agent
        </button>
        <button className="btn" disabled={!mine || !info?.open || !!busy} onClick={() => act("Exit", () => exit(saved.definition, wallet!.wallet))}>
          Exit with everything
        </button>
      </div>
      {msg && <p className="small">{msg}</p>}
    </div>
  );
}
