// The arena's tools for an MCP client (Claude Code, Codex…) playing for one
// player: read their agents and duels, watch a duel, and shout a command to
// their own bot, the same command the duel page's corner mic sends. A player
// token can do nothing else: opening and joining need the player's wallet
// signature and stay in the web app, and every trade the bot makes still goes
// through the arena's rules on-chain.

import type { ArenaService } from "./duels.js";
import type { DuelRecord, Store } from "./store.js";

export interface ArenaToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

const DUEL_ID = { type: "string", description: "The duel's id (from list_my_duels or a challenge link)." };

export const ARENA_TOOL_SPECS: ArenaToolSpec[] = [
  {
    name: "list_my_agents",
    description: "Your arena agents (fighters): name, style, how aggressive, the playbook they trade by, and their fight record.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_my_duels",
    description: "Your duels, newest first: which corner you are in, the opponent, the stake, the state (lobby, live, frozen in the grace, settled…) and the result.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_open_matches",
    description: "Duels waiting for a challenger. Accepting one needs your wallet's signature, so it happens in the web app (the watch_url).",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_duel",
    description:
      "One duel as it stands: time to the bell and to when orders close, the price, both bots' ADA, tokens, score (ADA plus tokens at the pool's sell price), pending orders, actions left and latest reasoning, who leads, the recent play-by-play and the result. Call it again to follow the fight.",
    parameters: { type: "object", properties: { duel_id: DUEL_ID }, required: ["duel_id"], additionalProperties: false },
  },
  {
    name: "send_command",
    description:
      "Shout a command from your corner to your own bot in a duel, in plain words, e.g. \"sell everything\", \"buy the dip\", \"stop buying\", \"cancel my orders\". The bot decides at once and weighs it against its playbook; whatever it does still has to pass the arena's on-chain rules (stake, slippage, action limit, cutoff).",
    parameters: {
      type: "object",
      properties: { duel_id: DUEL_ID, text: { type: "string", description: "The command, up to 200 characters." } },
      required: ["duel_id", "text"],
      additionalProperties: false,
    },
  },
];

export type Player = { pkh: string; address: string };
type Result = Record<string, unknown> & { ok: boolean };

const ada = (lovelace: string | bigint | undefined) => (lovelace === undefined ? undefined : Number(lovelace) / 1e6);
const secs = (ms: number) => Math.max(0, Math.round(ms / 1000));

/** The side a player is on in a duel, if any. */
export const sideOf = (d: DuelRecord, pkh: string) => (d.a.ownerPkh === pkh ? "a" : d.b?.ownerPkh === pkh ? "b" : undefined);

/** A player's command to their bot (the corner mic and the MCP tool). */
export function commandBot(store: Store, svc: ArenaService, duelId: string, pkh: string, text: unknown): { ok: true; side: "a" | "b" } | { ok: false; error: string; status: number } {
  const d = store.duel(duelId);
  if (!d) return { ok: false, error: "No such duel", status: 404 };
  const side = sideOf(d, pkh);
  if (!side) return { ok: false, error: "Only the duel's players can command a bot", status: 403 };
  if (!["live", "lobby"].includes(d.state)) return { ok: false, error: "The fight is over", status: 409 };
  const t = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!t) return { ok: false, error: "Empty command", status: 400 };
  svc.runner.command(d.id, side, t);
  return { ok: true, side };
}

export async function callArenaTool(store: Store, svc: ArenaService | undefined, me: Player, name: string, args: Record<string, unknown>, watchBase: string): Promise<Result> {
  const watch = (id: string) => `${watchBase.replace(/\/+$/, "")}/#/duel/${id}`;
  const record = (agentId: string) => {
    const ds = store.duels().filter((d) => d.a.agentId === agentId || d.b?.agentId === agentId);
    return { duels: ds.length, wins: ds.filter((d) => d.result && d.result.outcome !== "tie" && d[d.result.outcome]?.agentId === agentId).length };
  };

  switch (name) {
    case "list_my_agents":
      return {
        ok: true,
        agents: store.playbooksOf(me.pkh).map((p) => ({ id: p.id, name: p.name, style: p.style, aggression: p.aggression, playbook: p.playbook, ...record(p.id) })),
      };

    case "list_my_duels":
      return {
        ok: true,
        duels: store
          .duelsOf(me.pkh)
          .sort((x, y) => y.createdAt - x.createdAt)
          .slice(0, 20)
          .map((d) => {
            const side = sideOf(d, me.pkh)!;
            const other = side === "a" ? d.b : d.a;
            return {
              id: d.id,
              state: d.state,
              your_side: side,
              your_agent: d[side]?.agentName,
              opponent: other?.agentName ?? null,
              stake_ada: ada(d.stake),
              bell: d.bell ? new Date(d.bell).toISOString() : null,
              result: d.result ? (d.result.outcome === "tie" ? "tie" : d.result.outcome === side ? "you won" : "you lost") : null,
              watch_url: watch(d.id),
            };
          }),
      };

    case "list_open_matches": {
      const now = svc ? svc.arena.now() : Date.now();
      return {
        ok: true,
        matches: store
          .duels()
          .filter((d) => d.state === "lobby" && d.joinBy > now && (!svc || d.mode === svc.arena.mode))
          .sort((x, y) => x.createdAt - y.createdAt)
          .slice(0, 20)
          .map((d) => ({
            id: d.id,
            agent: d.a.agentName,
            yours: d.a.ownerPkh === me.pkh,
            stake_ada: ada(d.stake),
            round_min: Math.round(d.lengthMs / 60_000),
            open_for_s: secs(d.joinBy - now),
            watch_url: watch(d.id),
          })),
      };
    }

    case "get_duel": {
      const d = store.duel(String(args.duel_id ?? ""));
      if (!d) return { ok: false, error: "No such duel" };
      const mine = sideOf(d, me.pkh);
      const events = store
        .duelEvents(d.id, 12)
        .map((e) => ({ at: new Date(e.at).toISOString(), side: e.side ?? null, kind: e.kind, title: e.title }));
      const base = { ok: true, id: d.id, state: d.state, your_side: mine ?? null, stake_ada: ada(d.stake), watch_url: watch(d.id) };
      if (!svc) return { ...base, recent: events };
      const s = svc.runner.snapshot(d);
      const bot = (k: "a" | "b") => {
        const b = s.sides[k];
        if (!b) return null;
        const dec = s.pool?.decimals ?? 6;
        return {
          agent: b.agentName,
          owner: mine === k ? "you" : "opponent",
          ada: ada(b.lovelace),
          tokens: Number(b.tokens) / 10 ** dec,
          token_value_ada: Math.round(b.tokenValueAda * 1e6) / 1e6,
          score_ada: Math.round(b.scoreAda * 1e6) / 1e6,
          actions_left: b.actionsLeft,
          pending_orders: b.orders.map((o) => ({ direction: o.direction, amount_in: o.direction === "buy" ? `${ada(o.amountIn)} ADA` : `${Number(o.amountIn) / 10 ** dec} ${s.pool?.ticker ?? "tokens"}` })),
          thinking: b.thinking,
          last_reason: b.lastReason ?? null,
          last_command: b.command ?? null,
        };
      };
      const a = s.sides.a?.scoreAda ?? 0;
      const b = s.sides.b?.scoreAda ?? 0;
      const tie = (Number(s.stake) / 1e6) * (s.rules.tieBps / 10_000);
      const leader = !s.sides.b ? null : Math.abs(a - b) <= tie ? "level" : a > b ? "a" : "b";
      const toBell = s.bell !== undefined ? s.bell - s.now : undefined;
      return {
        ...base,
        phase: s.phase,
        bell: s.bell ? new Date(s.bell).toISOString() : null,
        bell_in_s: toBell !== undefined ? secs(toBell) : null,
        orders_close_in_s: toBell !== undefined ? secs(toBell - Math.max(s.rules.cutoffMs, s.rules.ordersCloseMs ?? 0)) : null,
        grace_ends_in_s: s.bell !== undefined ? secs(s.bell + s.rules.graceMs - s.now) : null,
        pool: s.pool?.pair ?? null,
        price_ada: s.price,
        leader,
        sides: { a: bot("a"), b: bot("b") },
        result: d.result
          ? {
              outcome: d.result.outcome,
              for_you: !mine ? null : d.result.outcome === "tie" ? "tie" : d.result.outcome === mine ? "won" : "lost",
              pay_a_ada: ada(d.result.payA),
              pay_b_ada: ada(d.result.payB),
              house_fee_ada: ada(d.result.fee),
            }
          : null,
        recent: events,
        rules: "Score = ADA + tokens at the pool's sell price. At the bell the higher score takes both bots, less 3% of the ADA; within the tie band each keeps its own.",
      };
    }

    case "send_command": {
      if (!svc) return { ok: false, error: "The arena is not available on this server." };
      const r = commandBot(store, svc, String(args.duel_id ?? ""), me.pkh, args.text);
      if (!r.ok) return { ok: false, error: r.error };
      return { ok: true, side: r.side, note: "Your bot heard you and decides now. Its move still has to pass the arena's on-chain rules; call get_duel to see what it did." };
    }

    default:
      return { ok: false, error: `No such tool: ${name}` };
  }
}
