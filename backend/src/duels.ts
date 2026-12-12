// The arena's routes: agents (playbooks), duels (open and join return an
// unsigned tx for the player's wallet), submit, commands and the live stream.

import { randomBytes } from "node:crypto";

import type { Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";

import type { Arena, WalletInput } from "./arena.js";
import { ARENA_TOOL_SPECS, callArenaTool, commandBot } from "./arena-tools.js";
import { hashToken } from "./auth.js";
import { settings } from "./config.js";
import { STYLES, type Style, clampDraft, draftPlaybook } from "./playbook.js";
import { type House, type Runner, fmtAda } from "./runner.js";
import type { DuelRecord, DuelSide, Playbook, Store } from "./store.js";
import { TIP_MAX_ADA, TIP_MIN_ADA, checkStreamUrl, cip20Lines, cleanHandle, cleanTipMessage, isStreamed, streamOf } from "./streams.js";

export interface ArenaService {
  arena: Arena;
  runner: Runner;
  house: House;
}

type Json = (c: Context, body: unknown, status?: number) => Response;
type Me = { address: string; pkh: string };

const ADA = 1_000_000n;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** What a player sees of a duel in lists. */
function brief(d: DuelRecord) {
  return {
    id: d.id,
    state: d.state,
    createdAt: d.createdAt,
    stake: d.stake,
    lengthMs: d.lengthMs,
    bell: d.bell,
    a: { agentName: d.a.agentName, ownerPkh: d.a.ownerPkh, stream: streamOf(d, "a") },
    b: d.b ? { agentName: d.b.agentName, ownerPkh: d.b.ownerPkh, stream: streamOf(d, "b") } : null,
    result: d.result,
  };
}

/** Duels a stream can be switched on for, and tipped in. */
const STREAMABLE: DuelRecord["state"][] = ["signing", "lobby", "live", "frozen"];
const TIPPABLE: DuelRecord["state"][] = ["lobby", "live", "frozen", "settling", "settled"];
const shortAddr = (a: string) => (a.length > 20 ? `${a.slice(0, 12)}…${a.slice(-4)}` : a);

export function mountArena(app: Hono, store: Store, svc: ArenaService | undefined, me: (c: Context) => Me | undefined, json: Json) {
  const need = (c: Context) => (svc ? undefined : json(c, { error: "The arena is not available on this server (set ARENA_FAKE=1, or wait for the real arena)." }, 503));
  /** Unsigned txs handed out, by tx id: who may submit them, and whether the house co-signs. */
  const issued = new Map<string, { duelId: string; step: "open" | "join"; pkh: string; signers: string[] }>();
  /** Unsigned tips handed out, by tx id: the fan who may submit it and what it pays. The server never signs one. */
  const tipsIssued = new Map<string, { duelId: string; side: "a" | "b"; pkh: string; who: string; lovelace: bigint; message: string }>();

  // ------------------------------------------------------------ agents

  app.post("/api/playbooks/draft", async (c) => {
    if (!me(c)) return json(c, { error: "Sign in first" }, 401);
    const { words } = await c.req.json<{ words: string }>();
    if (!words?.trim()) return json(c, { error: "Say how your agent should trade" }, 400);
    return json(c, await draftPlaybook(words.slice(0, 1500)));
  });

  const record = (c: Context) => {
    const m = me(c);
    const p = store.playbook(c.req.param("id") ?? "");
    return m && p && p.ownerPkh === m.pkh ? p : undefined;
  };
  const stats = (p: Playbook) => {
    const ds = store.duels().filter((d) => d.a.agentId === p.id || d.b?.agentId === p.id);
    const wins = ds.filter((d) => d.result && d.result.outcome !== "tie" && d[d.result.outcome]?.agentId === p.id).length;
    return { duels: ds.length, wins };
  };

  app.get("/api/agents", (c) => {
    const m = me(c);
    if (!m) return json(c, { error: "Sign in first" }, 401);
    return json(c, store.playbooksOf(m.pkh).map((p) => ({ ...p, ...stats(p) })));
  });

  app.post("/api/agents", async (c) => {
    const m = me(c);
    if (!m) return json(c, { error: "Sign in first" }, 401);
    const body = await c.req.json<Partial<Playbook>>();
    const words = String(body.words ?? "").slice(0, 1500);
    const d = clampDraft(body, words);
    const now = Date.now();
    const p: Playbook = { id: randomBytes(8).toString("hex"), ownerPkh: m.pkh, words, ...d, createdAt: now, updatedAt: now };
    store.putPlaybook(p);
    return json(c, p);
  });

  app.get("/api/agents/:id", (c) => {
    const p = record(c);
    return p ? json(c, { ...p, ...stats(p) }) : json(c, { error: "No such agent" }, 404);
  });

  app.put("/api/agents/:id", async (c) => {
    const p = record(c);
    if (!p) return json(c, { error: "No such agent" }, 404);
    const body = await c.req.json<Partial<Playbook>>();
    const d = clampDraft({ ...p, ...body, style: STYLES.includes(body.style as Style) ? body.style : p.style }, p.words);
    const next = { ...p, ...d, updatedAt: Date.now() };
    store.putPlaybook(next);
    return json(c, next);
  });

  app.delete("/api/agents/:id", (c) => {
    const p = record(c);
    if (!p) return json(c, { error: "No such agent" }, 404);
    store.deletePlaybook(p.id);
    return json(c, { ok: true });
  });

  // ------------------------------------------------------------ duels

  const sideFor = async (m: Me, agentId: string): Promise<DuelSide | string> => {
    const p = store.playbook(agentId);
    if (!p || p.ownerPkh !== m.pkh) return "Pick one of your agents";
    const key = await svc!.runner.newKey();
    return { ownerPkh: m.pkh, ownerAddress: m.address, agentId: p.id, agentName: p.name, keyId: key.id, agentPkh: key.pkh };
  };
  const walletOf = (w: Partial<WalletInput> | undefined, m: Me): WalletInput => ({
    utxos: Array.isArray(w?.utxos) ? w!.utxos : [],
    changeAddress: w?.changeAddress || m.address,
    collateral: w?.collateral,
  });
  /**
   * An open or a join is the player's alone: the house never signs one. The
   * wallet's UTxOs come from the client: when they were the house's, the house
   * once signed away its own funds at /submit (audit A1). /submit now signs
   * nothing; this refuses such a tx early, with a clear reason.
   */
  const playerOnly = (signers: string[]): string | undefined =>
    signers.includes(svc!.house.pkh) ? "That wallet lists the house's UTxOs: use your own wallet's." : undefined;

  /** Open a duel: the agent key is made here; the player's wallet signs the returned tx. */
  app.post("/api/duels", async (c) => {
    const no = need(c);
    if (no) return no;
    const m = me(c);
    if (!m) return json(c, { error: "Sign in first" }, 401);
    const body = await c.req.json<{ agentId: string; stakeAda?: number; lengthMin?: number; wallet?: WalletInput }>();
    const side = await sideFor(m, body.agentId);
    if (typeof side === "string") return json(c, { error: side }, 400);
    const { arena, house } = svc!;
    const terms = arena.defaultTerms(process.env.FEE_TO?.trim() || house.address);
    if (body.stakeAda) terms.stake = BigInt(Math.round(Math.min(1000, Math.max(5, body.stakeAda)))) * ADA;
    if (body.lengthMin) terms.lengthMs = Math.round(Math.min(30, Math.max(1, body.lengthMin)) * 60_000);
    let built;
    try {
      built = await arena.buildOpen({ wallet: walletOf(body.wallet, m), terms, a: { key: m.pkh, agent: side.agentPkh, payout: m.address } });
    } catch (e) {
      store.deleteDuelKey(side.keyId);
      return json(c, { error: `Could not build the open: ${errText(e)}` }, 400);
    }
    const notYours = playerOnly(built.signers);
    if (notYours) {
      store.deleteDuelKey(side.keyId);
      return json(c, { error: notYours }, 400);
    }
    store.putDuel({
      id: built.duelId,
      mode: arena.mode,
      createdAt: arena.now(),
      stake: terms.stake.toString(),
      lengthMs: terms.lengthMs,
      joinBy: terms.joinBy,
      state: "signing",
      a: side,
      pendingJoins: {},
      txs: {},
      botAddresses: {},
      claimAfter: {},
      updatedAt: Date.now(),
    });
    store.bindDuelKey(side.keyId, built.duelId);
    issued.set(arena.txId(built.txHex), { duelId: built.duelId, step: "open", pkh: m.pkh, signers: built.signers });
    return json(c, { duelId: built.duelId, txHex: built.txHex, signers: built.signers, mode: arena.mode });
  });

  /** Accept a challenge: the joiner's agent gets its key; their wallet signs the returned tx. */
  app.post("/api/duels/:id/join", async (c) => {
    const no = need(c);
    if (no) return no;
    const m = me(c);
    if (!m) return json(c, { error: "Sign in first" }, 401);
    const d = store.duel(c.req.param("id"));
    if (!d) return json(c, { error: "No such duel" }, 404);
    if (d.state !== "lobby") return json(c, { error: d.state === "signing" ? "The duel is not on-chain yet; try again in a moment." : "This duel is not open to join." }, 409);
    if (d.a.ownerPkh === m.pkh) return json(c, { error: "You opened this duel: send the link to a friend (or use another wallet)." }, 400);
    const { arena } = svc!;
    const view = await arena.getDuel(d.id);
    if (!view || view.b) return json(c, { error: "This duel is not open to join." }, 409);
    const body = await c.req.json<{ agentId: string; wallet?: WalletInput }>();
    const side = await sideFor(m, body.agentId);
    if (typeof side === "string") return json(c, { error: side }, 400);
    let built;
    try {
      built = await arena.buildJoin({ wallet: walletOf(body.wallet, m), duel: view, b: { key: m.pkh, agent: side.agentPkh, payout: m.address } });
    } catch (e) {
      store.deleteDuelKey(side.keyId);
      return json(c, { error: `Could not build the join: ${errText(e)}` }, 400);
    }
    const notYours = playerOnly(built.signers);
    if (notYours) {
      store.deleteDuelKey(side.keyId);
      return json(c, { error: notYours }, 400);
    }
    store.updateDuel(d.id, (x) => {
      const old = x.pendingJoins[m.pkh];
      if (old) store.deleteDuelKey(old.keyId);
      x.pendingJoins[m.pkh] = side;
    });
    store.bindDuelKey(side.keyId, d.id);
    issued.set(arena.txId(built.txHex), { duelId: d.id, step: "join", pkh: m.pkh, signers: built.signers });
    return json(c, { txHex: built.txHex, signers: built.signers, mode: arena.mode });
  });

  /**
   * The player's signed open or join. The house never signs one (audit A1);
   * a join this server built also gets A's agent's signature, which the arena
   * requires (audit C1), so nobody joins without this server.
   */
  app.post("/api/duels/:id/submit", async (c) => {
    const no = need(c);
    if (no) return no;
    const m = me(c);
    if (!m) return json(c, { error: "Sign in first" }, 401);
    const { txHex } = await c.req.json<{ txHex: string }>();
    const { arena, runner } = svc!;
    let id: string;
    try {
      id = arena.txId(txHex);
    } catch {
      return json(c, { error: "That is not a transaction" }, 400);
    }
    const it = issued.get(id);
    if (!it || it.duelId !== c.req.param("id") || it.pkh !== m.pkh) return json(c, { error: "This server did not build that transaction for you" }, 400);
    try {
      const d = store.duel(it.duelId);
      const agentA = it.step === "join" && d ? await runner.agentSigner(d.a.keyId, d.a.agentPkh) : [];
      const hash = await arena.submit(it.step === "join" ? await arena.sign(txHex, it.signers, agentA) : txHex);
      issued.delete(id);
      store.updateDuel(it.duelId, (x) => (x.txs[it.step] = hash));
      store.addDuelEvent({
        duelId: it.duelId,
        kind: "info",
        title: it.step === "open" ? "Open sent: waiting for the chain" : "Join sent: waiting for the chain",
        txHash: hash,
      });
      return json(c, { txHash: hash });
    } catch (e) {
      return json(c, { error: `The chain refused it: ${errText(e)}` }, 409);
    }
  });

  app.get("/api/duels", (c) => {
    const m = me(c);
    if (!m) return json(c, { error: "Sign in first" }, 401);
    return json(c, store.duelsOf(m.pkh).sort((x, y) => y.createdAt - x.createdAt).map(brief));
  });

  /** Public: the open matches board. Duels waiting for a challenger, the longest-waiting first, so a quick match takes the oldest. */
  app.get("/api/lobbies", (c) => {
    const now = svc ? svc.arena.now() : Date.now();
    const open = store
      .duels()
      .filter((d) => d.state === "lobby" && d.joinBy > now && (!svc || d.mode === svc.arena.mode))
      .sort((x, y) => x.createdAt - y.createdAt)
      .slice(0, 50)
      .map((d) => ({ ...brief(d), joinBy: d.joinBy, a: { ...brief(d).a, style: store.playbook(d.a.agentId)?.style ?? "steady" } }));
    return json(c, open);
  });

  /** Public: the challenge page and spectators read it without signing in. */
  app.get("/api/duels/:id", (c) => {
    const d = store.duel(c.req.param("id"));
    if (!d) return json(c, { error: "No such duel" }, 404);
    if (!svc) return json(c, { duel: brief(d), snapshot: null, events: store.duelEvents(d.id) });
    return json(c, { duel: brief(d), snapshot: svc.runner.snapshot(d), events: store.duelEvents(d.id) });
  });

  app.get("/api/duels/:id/events", (c) => {
    const d = store.duel(c.req.param("id"));
    if (!d) return json(c, { error: "No such duel" }, 404);
    return streamSSE(c, async (stream) => {
      let open = true;
      store.watch(d.id, 1);
      const off = store.onDuel((msg) => {
        if (msg.duelId === d.id && open) void stream.writeSSE({ event: msg.event, data: JSON.stringify(msg.data, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) });
      });
      const close = () => {
        if (!open) return;
        open = false;
        off();
        store.watch(d.id, -1);
      };
      stream.onAbort(close);
      try {
        if (svc) await stream.writeSSE({ event: "snapshot", data: JSON.stringify(svc.runner.snapshot(store.duel(d.id) ?? d)) });
        while (open) {
          await stream.writeSSE({ event: "ping", data: String(Date.now()) });
          await stream.sleep(15_000);
        }
      } finally {
        close();
      }
    });
  });

  // ------------------------------------------------------------ streams and tips

  /** Public: duels being fought now (live or at the bell), streamed ones first. */
  app.get("/api/live", (c) => {
    const list = store
      .duels()
      .filter((d) => (d.state === "live" || d.state === "frozen") && d.b && (!svc || d.mode === svc.arena.mode))
      .map((d) => ({ d, streamed: isStreamed(d), viewers: store.viewers(d.id) }))
      .sort((x, y) => Number(y.streamed) - Number(x.streamed) || y.viewers - x.viewers || (x.d.bell ?? 0) - (y.d.bell ?? 0))
      .slice(0, 50)
      .map(({ d, streamed, viewers }) => {
        const side = (s: "a" | "b") => {
          const r = d[s]!;
          return { agentName: r.agentName, ownerPkh: r.ownerPkh, style: store.playbook(r.agentId)?.style ?? "steady", stream: streamOf(d, s) };
        };
        return { id: d.id, state: d.state, stake: d.stake, lengthMs: d.lengthMs, bell: d.bell, streamed, viewers, a: side("a"), b: side("b") };
      });
    return json(c, list);
  });

  /** A duel's player marks their side as streamed (or not), with an optional stream link and handle. */
  app.post("/api/duels/:id/live", async (c) => {
    const m = me(c);
    if (!m) return json(c, { error: "Sign in first" }, 401);
    const d = store.duel(c.req.param("id"));
    if (!d) return json(c, { error: "No such duel" }, 404);
    const side = d.a.ownerPkh === m.pkh ? "a" : d.b?.ownerPkh === m.pkh ? "b" : undefined;
    if (!side) return json(c, { error: "Only a player of this duel can stream it" }, 403);
    const body = await c.req.json<{ streamUrl?: unknown; handle?: unknown; live?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    if (typeof body.live !== "boolean") return json(c, { error: "Say live: true or false" }, 400);
    const url = checkStreamUrl(body.streamUrl);
    if (!url.ok) return json(c, { error: url.error }, 400);
    const handle = cleanHandle(body.handle);
    if (!handle.ok) return json(c, { error: handle.error }, 400);
    if (body.live && !STREAMABLE.includes(d.state)) return json(c, { error: "This duel is over: nothing to stream" }, 409);
    const was = d.streams?.[side]?.live ?? false;
    const fresh = store.updateDuel(d.id, (x) => {
      x.streams ??= {};
      x.streams[side] = { live: body.live as boolean, url: url.value, handle: handle.value, at: Date.now() };
    })!;
    if (body.live !== was) {
      const who = handle.value ?? `${d[side]!.agentName}'s player`;
      store.addDuelEvent({ duelId: d.id, side, kind: "info", title: body.live ? `${who} is streaming this fight live` : `${who} ended the stream` });
    }
    if (svc) store.emitDuel(d.id, "snapshot", svc.runner.snapshot(fresh));
    return json(c, { side, stream: streamOf(fresh, side) });
  });

  /** A fan tips a side's player: an unsigned plain payment from the fan's wallet, with the message as CIP-20 metadata. */
  app.post("/api/duels/:id/tip", async (c) => {
    const no = need(c);
    if (no) return no;
    const m = me(c);
    if (!m) return json(c, { error: "Sign in first" }, 401);
    const d = store.duel(c.req.param("id"));
    if (!d) return json(c, { error: "No such duel" }, 404);
    const body = await c.req
      .json<{ side?: unknown; amountAda?: unknown; message?: unknown; handle?: unknown; wallet?: WalletInput }>()
      .catch(() => ({}) as Record<string, unknown>);
    const side = body.side === "a" || body.side === "b" ? body.side : undefined;
    if (!side) return json(c, { error: "Pick a side to tip: a or b" }, 400);
    const player = d[side];
    if (!player || !TIPPABLE.includes(d.state)) return json(c, { error: "That side is not in the ring" }, 409);
    if (player.ownerPkh === m.pkh) return json(c, { error: "You can't tip yourself: fans tip the players they support" }, 400);
    const amount = Number(body.amountAda);
    if (!Number.isFinite(amount) || amount < TIP_MIN_ADA || amount > TIP_MAX_ADA)
      return json(c, { error: `A tip is ${TIP_MIN_ADA} to ${TIP_MAX_ADA} tADA` }, 400);
    const lovelace = BigInt(Math.round(amount * 1e6));
    const message = cleanTipMessage(body.message);
    if (!message.ok) return json(c, { error: message.error }, 400);
    const handle = cleanHandle(body.handle);
    if (!handle.ok) return json(c, { error: handle.error }, 400);
    const { arena } = svc!;
    let built;
    try {
      const msg = cip20Lines(`Bot Brawl tip for ${player.agentName}`, ...(message.value ? [message.value] : []));
      built = await arena.buildTip({ wallet: walletOf(body.wallet as WalletInput | undefined, m), to: player.ownerAddress, lovelace, msg });
    } catch (e) {
      return json(c, { error: `Could not build the tip: ${errText(e)}` }, 400);
    }
    const notYours = playerOnly(built.signers);
    if (notYours) return json(c, { error: notYours }, 400);
    if (tipsIssued.size > 2000) tipsIssued.delete(tipsIssued.keys().next().value!);
    tipsIssued.set(arena.txId(built.txHex), { duelId: d.id, side, pkh: m.pkh, who: handle.value ?? shortAddr(m.address), lovelace, message: message.value });
    return json(c, { txHex: built.txHex, signers: built.signers, mode: arena.mode });
  });

  /** The fan's signed tip. Only a tip this server built for this fan, and the server adds no signature. */
  app.post("/api/duels/:id/tip/submit", async (c) => {
    const no = need(c);
    if (no) return no;
    const m = me(c);
    if (!m) return json(c, { error: "Sign in first" }, 401);
    const { txHex } = await c.req.json<{ txHex: string }>().catch(() => ({ txHex: "" }));
    const { arena } = svc!;
    let id: string;
    try {
      id = arena.txId(String(txHex ?? ""));
    } catch {
      return json(c, { error: "That is not a transaction" }, 400);
    }
    const it = tipsIssued.get(id);
    if (!it || it.duelId !== c.req.param("id") || it.pkh !== m.pkh) return json(c, { error: "This server did not build that tip for you" }, 400);
    let hash: string;
    try {
      hash = await arena.submit(txHex);
    } catch (e) {
      return json(c, { error: `The chain refused it: ${errText(e)}` }, 409);
    }
    tipsIssued.delete(id);
    const title = `${it.who} tipped ${fmtAda(it.lovelace)} tADA${it.message ? `: "${it.message}"` : ""}`;
    const event = store.addDuelEvent({ duelId: it.duelId, side: it.side, kind: "tip", title, txHash: hash });
    return json(c, { txHash: hash, event });
  });

  /** A player steers their own bot. */
  app.post("/api/duels/:id/command", async (c) => {
    const no = need(c);
    if (no) return no;
    const m = me(c);
    if (!m) return json(c, { error: "Sign in first" }, 401);
    const { text } = await c.req.json<{ text: string }>().catch(() => ({ text: "" }));
    const r = commandBot(store, svc!, c.req.param("id"), m.pkh, text);
    return r.ok ? json(c, r) : json(c, { error: r.error }, r.status);
  });

  // ------------------------------------------------------------ MCP clients (a player's arena token)

  /**
   * A token for an MCP client to play the arena for this player: read their
   * agents and duels, and command their own bots. It cannot open, join, sign or
   * move funds. Shown once; DELETE revokes all of the player's arena tokens.
   */
  app.post("/api/arena/tokens", (c) => {
    const m = me(c);
    if (!m) return json(c, { error: "Sign in first" }, 401);
    const token = `mpt_${randomBytes(24).toString("hex")}`;
    store.addPlayerToken(hashToken(token), m);
    return json(c, { token });
  });

  app.delete("/api/arena/tokens", (c) => {
    const m = me(c);
    if (!m) return json(c, { error: "Sign in first" }, 401);
    return json(c, { ok: true, revoked: store.dropPlayerTokens(m.pkh) });
  });

  app.get("/api/arena/tools", (c) => json(c, ARENA_TOOL_SPECS));

  app.post("/api/arena/tools/:name", async (c) => {
    const h = c.req.header("authorization") ?? "";
    const t = h.startsWith("Bearer mpt_") ? h.slice(7).trim() : "";
    const player = t ? store.playerToken(hashToken(t)) : undefined;
    if (!player) return json(c, { error: "A valid arena token is required (the web app's garage: Play from Claude Code)" }, 401);
    const args = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const web = settings.webOrigin.split(",")[0]?.trim() || "http://localhost:5173";
    return json(c, await callArenaTool(store, svc, player, c.req.param("name"), args ?? {}, web));
  });
}
