export const ada = (lovelace: string | number | bigint, digits = 2) =>
  (Number(lovelace) / 1e6).toLocaleString("en-US", { maximumFractionDigits: digits });
export const short = (s: string, head = 10, tail = 6) => (s.length > head + tail + 1 ? `${s.slice(0, head)}…${s.slice(-tail)}` : s);
export const when = (ms: number) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
export const ago = (ms: number) => {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return when(ms);
};
/** ADA per token from a rule's floor (tokens base units per lovelace = num/den). */
export const maxPrice = (rule: { minOutNum: string; minOutDen: string }, decimals = 6) =>
  Number(rule.minOutDen) / 1e9 / (Number(rule.minOutNum) / 10 ** decimals / 1000);
export const errorMessage = (e: unknown) => {
  const m = e instanceof Error ? e.message : typeof e === "object" && e && "info" in e ? String((e as any).info) : String(e);
  return m.length > 400 ? `${m.slice(0, 400)}…` : m;
};
