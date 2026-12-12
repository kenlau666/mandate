// A player's stream link (Twitch, YouTube or Kick, checked by the backend)
// turned into the site's own embeddable player, so the stream plays on the
// duel page. Null when the link is not one we know how to embed: the page
// then keeps the plain "Watch the stream" link.

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The embed URL for `link`. `parent` is this page's host name (Twitch requires it). */
export function embedUrl(link: string, parent: string): string | null {
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, "");
  const parts = u.pathname.split("/").filter(Boolean);
  const ok = (s: string | undefined | null): s is string => Boolean(s && ID.test(s));

  if (host === "twitch.tv") {
    const p = new URLSearchParams({ parent, muted: "true", autoplay: "true" });
    if (parts[0] === "videos" && ok(parts[1])) p.set("video", `v${parts[1]}`);
    else if (parts.length === 1 && ok(parts[0])) p.set("channel", parts[0]);
    else return null;
    return `https://player.twitch.tv/?${p}`;
  }

  if (host === "youtube.com" || host === "youtu.be") {
    const q = "autoplay=1&mute=1&playsinline=1";
    let id: string | null | undefined;
    if (host === "youtu.be") id = parts[0];
    else if (parts[0] === "watch") id = u.searchParams.get("v");
    else if (parts[0] === "live" || parts[0] === "embed" || parts[0] === "shorts") id = parts[1];
    else if (parts[0] === "channel" && ok(parts[1])) return `https://www.youtube.com/embed/live_stream?channel=${parts[1]}&${q}`;
    return ok(id) ? `https://www.youtube.com/embed/${id}?${q}` : null;
  }

  if (host === "kick.com") {
    return parts.length === 1 && ok(parts[0]) ? `https://player.kick.com/${parts[0]}?muted=true&autoplay=true` : null;
  }
  return null;
}
