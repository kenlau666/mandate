import { useEffect, useState } from "react";

import { type LiveBrief, type StreamInfo, arenaApi } from "./arena-api";
import { ada } from "./format";
import { CORNER, Robot } from "./Robot";
import { sfx } from "./sfx";

/** The duels being fought now, refreshed every few seconds; null until the first answer. */
export function useLiveDuels(everyMs = 5000): LiveBrief[] | null {
  const [list, setList] = useState<LiveBrief[] | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => arenaApi.live().then((l) => live && setList(l), () => live && setList((x) => x ?? []));
    void load();
    const t = setInterval(load, everyMs);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [everyMs]);
  return list;
}

/** Ticks once a second, for the countdowns. */
function useClock() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** A small LIVE tag with the streamer's handle, linking to the stream when there is one. */
export function StreamTag({ stream, corner }: { stream: StreamInfo; corner: "a" | "b" }) {
  const label = stream.handle ? `LIVE · ${stream.handle}` : "LIVE";
  return stream.url ? (
    <a className={`live-tag corner-${corner}`} href={stream.url} target="_blank" rel="noopener noreferrer" title="Watch the stream" onClick={(e) => e.stopPropagation()}>
      <i className="rec" /> {label}
    </a>
  ) : (
    <span className={`live-tag corner-${corner}`}>
      <i className="rec" /> {label}
    </span>
  );
}

/** The LIVE NOW board: duels in the ring right now, streamed ones first. Nothing when there are none. */
export function LiveNow(p: { go: (h: string) => void; title?: string }) {
  const list = useLiveDuels();
  const now = useClock();
  if (!list || list.length === 0) return null;
  return (
    <div className="live-now">
      <h2 className="shout-title small">
        <span className="live-dot-red" /> {p.title ?? "LIVE NOW"}
        <span className="live-count"> · {list.length} IN THE RING</span>
      </h2>
      <ul className="duels">
        {list.map((d) => (
          <li key={d.id}>
            <div className={`duel-row live-row ${d.streamed ? "streamed" : ""}`}>
              <span className="live-pair">
                <Robot style={d.a.style} color={CORNER.a} mood="attack" size={44} />
                <b className="ca">{d.a.agentName}</b>
                {d.a.stream && <StreamTag stream={d.a.stream} corner="a" />}
              </span>
              <span className="vs-mini">VS</span>
              <span className="live-pair">
                <b className="cb">{d.b.agentName}</b>
                {d.b.stream && <StreamTag stream={d.b.stream} corner="b" />}
                <Robot style={d.b.style} color={CORNER.b} mood="attack" flip size={44} />
              </span>
              <span className="num">{ada(d.stake, 0)} tADA each</span>
              <span className="muted small">{d.state === "frozen" || !d.bell || d.bell <= now ? "at the bell" : `bell in ${mmss(d.bell - now)}`}</span>
              {d.viewers > 0 && <span className="viewers">👀 {d.viewers}</span>}
              <button
                className="btn arcade gold take"
                onClick={() => {
                  sfx.coin();
                  p.go(`#/duel/${d.id}`);
                }}
              >
                WATCH
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
