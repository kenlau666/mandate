import { useEffect, useState } from "react";

import { API_BASE, api } from "./api";
import { arenaApi } from "./arena-api";
import { errorMessage } from "./format";
import { sfx } from "./sfx";

const TRY = ["How are my duels going?", "Watch my live duel and tell me who's winning.", "My bot is up: tell it to take profit."];

/** The garage's card: a token for Claude Code (or any MCP client) to play the arena for this player. */
export function ArenaMcp() {
  const [token, setToken] = useState("");
  const [repo, setRepo] = useState("<repo>");
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    api.status().then((s) => s.repoDir && setRepo(s.repoDir), () => undefined);
  }, []);
  const origin = API_BASE || location.origin;
  const cmd = `claude mcp add bot-brawl -e BRAWL_URL=${origin} -e BRAWL_TOKEN=${token || "<token>"} -- node ${repo}/mcp/dist/index.js`;
  const make = async () => {
    setNote("");
    try {
      setToken((await arenaApi.arenaToken()).token);
      sfx.coin();
    } catch (e) {
      setNote(errorMessage(e));
    }
  };
  const revoke = async () => {
    try {
      const r = await arenaApi.revokeArenaTokens();
      setToken("");
      setNote(r.revoked ? `Revoked ${r.revoked} token${r.revoked > 1 ? "s" : ""}.` : "No tokens to revoke.");
    } catch (e) {
      setNote(errorMessage(e));
    }
  };
  return (
    <div className="mcp-card">
      <div className="mcp-head">
        <span className="mcp-tag">MCP</span>
        <h2>PLAY FROM CLAUDE CODE</h2>
      </div>
      <p>
        Let Claude Code, Codex or any MCP client watch your duels and shout commands to your bots. It can read your agents and fights and
        command your own bot, nothing more: opening or accepting a duel still needs your wallet, and every trade still goes through the
        arena&apos;s rules on-chain.
      </p>
      {token ? (
        <>
          <p className="small warn-text">Copy it now: the token is not shown again.</p>
          <pre className="mcp-cmd">{cmd}</pre>
          <div className="mcp-actions">
            <button
              className="btn arcade gold"
              onClick={async () => {
                await navigator.clipboard.writeText(cmd).catch(() => undefined);
                setCopied(true);
                sfx.coin();
              }}
            >
              {copied ? "COPIED!" : "COPY THE SETUP LINE"}
            </button>
          </div>
          <p className="small muted">
            Build the server once with <code>just -f mcp/Justfile build</code>, run the line, then ask Claude: {TRY.map((t) => `“${t}”`).join(" · ")}
          </p>
        </>
      ) : (
        <div className="mcp-actions">
          <button className="btn arcade" onClick={make}>
            GET A TOKEN
          </button>
        </div>
      )}
      <button className="link small" onClick={revoke}>
        revoke my MCP tokens
      </button>
      {note && <div className="mic-note">{note}</div>}
    </div>
  );
}
