import { randomBytes } from "node:crypto";

import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import {
  type AccountDefinition,
  PREPROD_POOLS,
  clampDraft,
  deriveAccount,
  quote,
  readAccount,
  readPool,
  rulesFromJson,
} from "bot-brawl-off-chain";

import { AgentService } from "./agent.js";
import { ATTACKS, type AttackKind, runAttack } from "./attacks.js";
import { Auth, hashToken } from "./auth.js";
import { type Chain, ROOT_DIR, settings } from "./config.js";
import { mountPredictions } from "./predictions.js";
import { type ArenaService, mountArena } from "./duels.js";
import { type Keystore, newAgentKey } from "./keystore.js";
import { agentTurn, draftRules, llmReady } from "./llm.js";
import type { AccountRecord, Store } from "./store.js";
import { TOOL_SPECS, callTool } from "./tools.js";

const COOKIE = "brawl_session";
const replacer = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);
const json = (c: Context, body: unknown, status = 200) =>
  c.body(JSON.stringify(body, replacer), status as never, { "content-type": "application/json" });

export function createApp(chain: Chain, store: Store, keystore: Keystore, arenaSvc?: ArenaService) {
  const app = new Hono();
  const auth = new Auth();
  const svc = new AgentService(chain, store, keystore);

  // The web app may be on another origin (Vercel) and call with a bearer session.
  const origins = settings.webOrigin.split(",").map((o) => o.trim()).filter(Boolean);
  app.use("/api/*", cors({ origin: (o) => (origins.includes(o) ? o : null), credentials: true, allowHeaders: ["content-type", "authorization"] }));
  app.onError((err, c) => json(c, { error: err.message }, 500));

  /** The session: a cookie (same origin), or `Authorization: Bearer <session>` (another origin). */
  const sessionToken = (c: Context) => {
    const h = c.req.header("authorization") ?? "";
    return h.startsWith("Bearer ") && !h.startsWith("Bearer mdt_") && !h.startsWith("Bearer mpt_") ? h.slice(7).trim() : getCookie(c, COOKIE);
  };
  const owner = (c: Context) => auth.session(sessionToken(c));
  /** The signed-in owner's account, or a 401/404 response. */
  const ownAccount = (c: Context): { error: Response } | { error?: undefined; me: { pkh: string }; rec: AccountRecord } => {
    const me = owner(c);
    if (!me) return { error: json(c, { error: "Sign in first" }, 401) };
    const rec = store.account(c.req.param("id") ?? "");
    if (!rec || rec.ownerPkh !== me.pkh) return { error: json(c, { error: "No such account" }, 404) };
    return { me, rec };
  };

  // ------------------------------------------------------------ public

  app.get("/api/status", (c) =>
    json(c, {
      network: chain.network,
      via: chain.via,
      llm: llmReady() ? { ready: true, model: settings.llm.model } : { ready: false },
      /** The arena (v2): "fake" (in memory, ARENA_FAKE=1), "real", or off. */
      arena: arenaSvc ? { mode: arenaSvc.arena.mode, house: arenaSvc.house.address } : { mode: "off" },
      /** Where this checkout is, for the MCP setup line the web app shows (local runs only). */
      repoDir: process.env.K_SERVICE ? undefined : ROOT_DIR,
    }),
  );

  app.get("/api/pools", async (c) => {
    const out = await Promise.all(
      PREPROD_POOLS.map(async (p) => {
        try {
          const pool = await readPool(chain.provider, p);
          const q = quote(pool, true, 10n ** 8n);
          return { ...p, priceAda: 100 / (Number(q.spotOut) / 10 ** p.decimals), reserveAda: Number(pool.reserveA) / 1e6 };
        } catch {
          return { ...p, priceAda: null, reserveAda: null };
        }
      }),
    );
    return json(c, out);
  });

  // ------------------------------------------------------------ sign-in

  app.post("/api/auth/nonce", async (c) => {
    const { address } = await c.req.json<{ address: string }>();
    const nonce = auth.nonce(address);
    return json(c, { nonce, payloadHex: Buffer.from(nonce, "utf8").toString("hex") });
  });

  app.post("/api/auth/verify", async (c) => {
    const { address, key, signature } = await c.req.json<{ address: string; key: string; signature: string }>();
    const token = await auth.verify(address, { key, signature });
    if (!token) return json(c, { error: "The signature did not check out" }, 401);
    const secure = (c.req.header("x-forwarded-proto") ?? new URL(c.req.url).protocol.replace(":", "")) === "https";
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: "Lax", secure, path: "/", maxAge: 12 * 3600 });
    return json(c, { ok: true, session: token });
  });

  app.post("/api/auth/logout", (c) => {
    auth.end(sessionToken(c));
    deleteCookie(c, COOKIE, { path: "/" });
    return json(c, { ok: true });
  });

  app.get("/api/me", (c) => {
    const me = owner(c);
    return me ? json(c, me) : json(c, { error: "Not signed in" }, 401);
  });

  // ------------------------------------------------------------ setting up

  app.post("/api/draft", async (c) => {
    if (!owner(c)) return json(c, { error: "Sign in first" }, 401);
    const { intent } = await c.req.json<{ intent: string }>();
    if (!intent?.trim()) return json(c, { error: "Say what the agent should do" }, 400);
    const prices: Record<string, number | null> = {};
    for (const p of PREPROD_POOLS) {
      try {
        const pool = await readPool(chain.provider, p);
        prices[p.pair] = 100 / (Number(quote(pool, true, 10n ** 8n).spotOut) / 10 ** p.decimals);
      } catch {
        prices[p.pair] = null;
      }
    }
    const raw = await draftRules(intent.slice(0, 2000), prices);
    const { draft, issues } = clampDraft(raw, chain.networkId);
    return json(c, { draft, issues, prices });
  });

  /** A fresh agent key for a smart-wallet account the owner is about to create. (Was POST /api/agents, now the arena's agents.) */
  app.post("/api/agent-keys", async (c) => {
    const me = owner(c);
    if (!me) return json(c, { error: "Sign in first" }, 401);
    const k = await newAgentKey(chain.networkId, chain.provider);
    const id = randomBytes(8).toString("hex");
    store.addAgent({ id, ownerPkh: me.pkh, pkh: k.pkh, address: k.address, sealed: keystore.seal(k.words.join(" ")), createdAt: Date.now() });
    return json(c, { id, pkh: k.pkh, address: k.address });
  });

  /** Register an account the owner created on-chain, so the agent can work it. */
  app.post("/api/accounts", async (c) => {
    const me = owner(c);
    if (!me) return json(c, { error: "Sign in first" }, 401);
    const body = await c.req.json<{
      agentId: string;
      name: string;
      intent: string;
      payees?: { label: string; address: string }[];
      definition: AccountDefinition;
    }>();
    const agent = store.agent(body.agentId);
    const def = body.definition;
    if (!agent || agent.ownerPkh !== me.pkh) return json(c, { error: "Unknown agent key" }, 400);
    if (def.keys.ownerPkh !== me.pkh) return json(c, { error: "The account's owner is not you" }, 400);
    if (def.keys.agentPkh !== agent.pkh) return json(c, { error: "The account's agent is not this agent key" }, 400);
    if (def.network !== chain.network) return json(c, { error: `This backend runs on ${chain.network}` }, 400);
    const account = deriveAccount({ keys: def.keys, rules: rulesFromJson(def.rules), networkId: chain.networkId });
    let found = false;
    for (let i = 0; i < 45 && !found; i++) {
      found = Boolean((await readAccount(chain.provider, account)).wallet);
      if (!found) await new Promise((r) => setTimeout(r, 2000));
    }
    if (!found) return json(c, { error: "The account is not on-chain yet; try again in a minute" }, 409);
    store.addAccount({
      id: account.wallet.hash,
      ownerPkh: me.pkh,
      agentId: agent.id,
      name: body.name || "My bot",
      intent: body.intent ?? "",
      definition: def,
      payees: (body.payees ?? []).filter((p) => def.rules.payees.includes(p.address)),
      createdAt: Date.now(),
    });
    store.addEvent({ accountId: account.wallet.hash, actor: "owner", kind: "info", title: "Rules signed and the bot created" });
    return json(c, { id: account.wallet.hash });
  });

  app.get("/api/accounts", async (c) => {
    const me = owner(c);
    if (!me) return json(c, { error: "Sign in first" }, 401);
    const list = await Promise.all(
      store.accountsOf(me.pkh).map(async (r) => svc.status(r.id).catch((e) => ({ id: r.id, name: r.name, state: "unknown", error: String(e) }))),
    );
    return json(c, list);
  });

  // ------------------------------------------------------------ an account

  app.get("/api/accounts/:id", async (c) => {
    const a = ownAccount(c);
    if (a.error) return a.error;
    return json(c, { ...(await svc.status(a.rec.id)), payees: a.rec.payees, events: store.events(a.rec.id), chat: store.chat(a.rec.id) });
  });

  app.get("/api/accounts/:id/events", (c) => {
    const a = ownAccount(c);
    if (a.error) return a.error;
    return streamSSE(c, async (stream) => {
      let open = true;
      const off = store.onEvent((e) => {
        if (e.accountId === a.rec.id && open) void stream.writeSSE({ event: "feed", data: JSON.stringify(e) });
      });
      stream.onAbort(() => {
        open = false;
        off();
      });
      while (open) {
        await stream.writeSSE({ event: "ping", data: String(Date.now()) });
        await stream.sleep(15_000);
      }
    });
  });

  app.post("/api/accounts/:id/chat", async (c) => {
    const a = ownAccount(c);
    if (a.error) return a.error;
    const { message } = await c.req.json<{ message: string }>();
    if (!message?.trim()) return json(c, { error: "Empty message" }, 400);
    return json(c, await agentTurn(svc, store, a.rec.id, message.slice(0, 2000)));
  });

  /** A tool, called by a button in the web app rather than the model. */
  app.post("/api/accounts/:id/tools/:name", async (c) => {
    const a = ownAccount(c);
    if (a.error) return a.error;
    const args = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    return json(c, await callTool(svc, store, a.rec.id, c.req.param("name"), args));
  });

  app.get("/api/attacks", (c) => json(c, ATTACKS));

  app.post("/api/accounts/:id/attacks/:kind", async (c) => {
    const a = ownAccount(c);
    if (a.error) return a.error;
    const kind = c.req.param("kind") as AttackKind;
    if (!(kind in ATTACKS)) return json(c, { error: "No such attack" }, 404);
    return json(c, await runAttack(svc, a.rec.id, kind));
  });

  /** The owner's own transactions (revoke, restore, exit), built and signed in the browser, for the feed. */
  app.post("/api/accounts/:id/owner-events", async (c) => {
    const a = ownAccount(c);
    if (a.error) return a.error;
    const { title, txHash } = await c.req.json<{ title: string; txHash?: string }>();
    return json(c, store.addEvent({ accountId: a.rec.id, actor: "owner", kind: "tx", title: String(title).slice(0, 200), txHash }));
  });

  /** A token for an MCP client (Claude Code, Codex…) to use this account's tools. Shown once. */
  app.post("/api/accounts/:id/tokens", (c) => {
    const a = ownAccount(c);
    if (a.error) return a.error;
    const token = `mdt_${randomBytes(24).toString("hex")}`;
    store.addToken(hashToken(token), a.rec.id);
    return json(c, { token });
  });

  // ------------------------------------------------------------ the arena (v2)

  // Fans' predictions on a duel, held by the on-chain prediction pool. Mounted
  // first: it refuses a join from anyone who backs a side of that duel.
  const fans = mountPredictions(app, store, arenaSvc, owner, json, { fetcher: chain.provider, networkId: chain.networkId });
  mountArena(app, store, arenaSvc, owner, json);

  // ------------------------------------------------------------ MCP clients

  const bearer = (c: Context) => {
    const h = c.req.header("authorization") ?? "";
    const t = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
    return t ? store.token(hashToken(t))?.accountId : undefined;
  };

  app.get("/api/tools", (c) => json(c, TOOL_SPECS));

  app.post("/api/tools/:name", async (c) => {
    const accountId = bearer(c);
    if (!accountId) return json(c, { error: "A valid account token is required" }, 401);
    const args = await c.req.json<Record<string, unknown>>().catch(() => ({}));
    const name = c.req.param("name");
    if (["swap", "pay", "collect_proceeds"].includes(name)) {
      store.addEvent({ accountId, actor: "agent", kind: "message", title: `MCP client called ${name}`, data: args });
    }
    return json(c, await callTool(svc, store, accountId, name, args));
  });

  return { app, svc, auth, fans };
}
