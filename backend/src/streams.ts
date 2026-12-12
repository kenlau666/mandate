// Streamer features: a player streams their side of a duel (Twitch, YouTube or
// Kick), fans watch and tip. Input checks and the public shapes live here.

import type { DuelRecord, DuelStream } from "./store.js";

/** The hosts a stream link may point at. */
const STREAM_HOSTS = new Set(["twitch.tv", "www.twitch.tv", "m.twitch.tv", "youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "kick.com", "www.kick.com"]);

export const HANDLE_MAX = 24;
export const TIP_MESSAGE_MAX = 80;
export const TIP_MIN_ADA = 1;
export const TIP_MAX_ADA = 100;

/**
 * Plain text: no control, format (bidi, zero-width) or markup characters,
 * whitespace collapsed. Letters and digits of any script stay.
 */
export function cleanText(s: unknown): string {
  return String(s ?? "")
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu, " ")
    .replace(/[<>`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** A display handle: letters, digits, space and _ . - @ only; at most 24 characters. */
export function cleanHandle(s: unknown): { ok: true; value?: string } | { ok: false; error: string } {
  const v = cleanText(s).replace(/[^\p{L}\p{N} _.\-@]/gu, "").trim();
  if (!v) return { ok: true };
  if ([...v].length > HANDLE_MAX) return { ok: false, error: `A handle is at most ${HANDLE_MAX} characters` };
  return { ok: true, value: v };
}

/** An https:// link on Twitch, YouTube or Kick, normalised; or an error. */
export function checkStreamUrl(s: unknown): { ok: true; value?: string } | { ok: false; error: string } {
  const raw = String(s ?? "").trim();
  if (!raw) return { ok: true };
  if (raw.length > 300) return { ok: false, error: "That stream link is too long" };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, error: "That is not a link" };
  }
  if (u.protocol !== "https:") return { ok: false, error: "A stream link must start with https://" };
  if (u.username || u.password || u.port) return { ok: false, error: "A stream link has no user, password or port" };
  if (!STREAM_HOSTS.has(u.hostname.toLowerCase())) return { ok: false, error: "Stream links are Twitch, YouTube or Kick only" };
  u.hash = "";
  return { ok: true, value: u.toString() };
}

/** What anyone may see of a streamed side: null when the side is not live. */
export function publicStream(st: DuelStream | undefined) {
  return st?.live ? { url: st.url ?? null, handle: st.handle ?? null, since: st.at } : null;
}
export type PublicStream = ReturnType<typeof publicStream>;

export const streamOf = (d: DuelRecord, side: "a" | "b") => publicStream(d.streams?.[side]);
export const isStreamed = (d: DuelRecord) => Boolean(d.streams?.a?.live || d.streams?.b?.live);

/** A tip's message: cleaned, at most 80 characters. */
export function cleanTipMessage(s: unknown): { ok: true; value: string } | { ok: false; error: string } {
  const v = cleanText(s);
  if ([...v].length > TIP_MESSAGE_MAX) return { ok: false, error: `A tip message is at most ${TIP_MESSAGE_MAX} characters` };
  return { ok: true, value: v };
}

/** CIP-20 (label 674) `msg` lines: each string at most 64 bytes of UTF-8. */
export function cip20Lines(...texts: string[]): string[] {
  const out: string[] = [];
  for (const text of texts) {
    let line = "";
    for (const ch of text) {
      if (Buffer.byteLength(line + ch, "utf8") > 64) {
        out.push(line);
        line = "";
      }
      line += ch;
    }
    if (line) out.push(line);
  }
  return out;
}
