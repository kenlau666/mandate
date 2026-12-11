import { useEffect, useState } from "react";

import { type LobbyBrief, arenaApi } from "./arena-api";
import { STYLE_INFO } from "./Agents";
import { ada } from "./format";
import { CORNER, Robot } from "./Robot";
import { sfx } from "./sfx";

/** The open duels, refreshed every few seconds; null until the first answer. */
export function useLobbies(everyMs = 6000): LobbyBrief[] | null {
  const [lobbies, setLobbies] = useState<LobbyBrief[] | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => arenaApi.lobbies().then((l) => live && setLobbies(l), () => live && setLobbies((x) => x ?? []));
    void load();
    const t = setInterval(load, everyMs);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [everyMs]);
  return lobbies;
}

const minsLeft = (joinBy: number) => Math.max(0, Math.round((joinBy - Date.now()) / 60_000));

/** The open matches board: bots waiting in the ring for anyone to take them on. */
export function OpenMatches(p: {
  me?: string;
  go: (h: string) => void;
  title: string;
  /** Shown when the board is empty; nothing at all when left out. */
  empty?: string;
  /** Only these duels (e.g. not your own). */
  only?: (d: LobbyBrief) => boolean;
}) {
  const all = useLobbies();
  if (all === null) return null;
  const shown = p.only ? all.filter(p.only) : all;
  if (!shown.length && !p.empty) return null;
  return (
    <div className="open-matches">
      <h2 className="shout-title small">
        {p.title}
        {shown.length > 0 && <span className="live-count"> · {shown.length} WAITING</span>}
      </h2>
      {shown.length === 0 ? (
        <div className="empty">{p.empty}</div>
      ) : (
        <ul className="duels">
          {shown.map((d) => {
            const mine = d.a.ownerPkh === p.me;
            const info = STYLE_INFO[d.a.style] ?? STYLE_INFO.steady;
            return (
              <li key={d.id}>
                <div className="duel-row match-row">
                  <Robot style={d.a.style} color={CORNER.a} mood="idle" size={52} />
                  <b className="ca">{d.a.agentName}</b>
                  <span className="class-tag" style={{ background: info.color }}>
                    {info.label}
                  </span>
                  <span className="num">{ada(d.stake, 0)} tADA</span>
                  <span className="muted small">
                    {Math.round(d.lengthMs / 60_000)} min round · open {minsLeft(d.joinBy)} more min
                  </span>
                  <button
                    className={`btn arcade ${mine ? "" : "gold"} take`}
                    onClick={() => {
                      if (!mine) sfx.fight();
                      p.go(`#/duel/${d.id}`);
                    }}
                  >
                    {mine ? "YOURS · WAITING" : "FIGHT!"}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
