import { describe, expect, it } from "vitest";

import { embedUrl } from "./embed";

const H = "mandate-chi-coral.vercel.app";

describe("embedUrl", () => {
  it("embeds Twitch channels and videos, with this page as the parent", () => {
    expect(embedUrl("https://www.twitch.tv/kenlau", H)).toBe(`https://player.twitch.tv/?parent=${H}&muted=true&autoplay=true&channel=kenlau`);
    expect(embedUrl("https://twitch.tv/videos/123456", H)).toContain("video=v123456");
    expect(embedUrl("https://www.twitch.tv/kenlau/about", H)).toBeNull();
  });
  it("embeds YouTube videos, lives and channel live streams", () => {
    expect(embedUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ", H)).toBe("https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1&mute=1&playsinline=1");
    expect(embedUrl("https://youtu.be/dQw4w9WgXcQ?t=3", H)).toContain("/embed/dQw4w9WgXcQ?");
    expect(embedUrl("https://m.youtube.com/live/abcDEF_123", H)).toContain("/embed/abcDEF_123?");
    expect(embedUrl("https://www.youtube.com/channel/UCabc123/live", H)).toContain("live_stream?channel=UCabc123");
    expect(embedUrl("https://www.youtube.com/@someone", H)).toBeNull();
  });
  it("embeds Kick channels", () => {
    expect(embedUrl("https://kick.com/brawler", H)).toBe("https://player.kick.com/brawler?muted=true&autoplay=true");
  });
  it("refuses anything else", () => {
    expect(embedUrl("http://www.twitch.tv/kenlau", H)).toBeNull();
    expect(embedUrl("https://evil.example/twitch.tv/kenlau", H)).toBeNull();
    expect(embedUrl("https://www.youtube.com/watch?v=%22%3E%3Cscript%3E", H)).toBeNull();
    expect(embedUrl("javascript:alert(1)", H)).toBeNull();
  });
});
