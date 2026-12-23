import { describe, expect, it } from "vitest";
import { buildRecoveryLinks, needsTitleRecovery } from "./recovery-links";
import type { Availability } from "./youtube/types";

describe("buildRecoveryLinks", () => {
  it("links to every archive by video ID", () => {
    expect(buildRecoveryLinks("dQw4w9WgXcQ")).toEqual({
      wayback: "https://web.archive.org/web/*/https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      filmot: "https://filmot.com/video/dQw4w9WgXcQ",
      quiteAPlaylist:
        "https://quiteaplaylist.com/search?url=https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      google: "https://www.google.com/search?q=%22dQw4w9WgXcQ%22",
      reddit: "https://www.reddit.com/search/?q=%22dQw4w9WgXcQ%22",
      duckDuckGo: "https://duckduckgo.com/?q=%22dQw4w9WgXcQ%22",
    });
  });
});

describe("needsTitleRecovery", () => {
  it.each<[Availability, string, boolean]>([
    ["deleted", "Deleted video", true],
    ["private", "Private video", true],
    ["unavailable", "Unavailable video", true],
    ["deleted", "", true],
    ["deleted", "Artist - Track", false],
    ["unavailable", "Blocked Song", false],
    ["available", "Deleted video", false],
  ])("%s with title %j: %s", (availability, rawTitle, expected) => {
    expect(needsTitleRecovery({ availability, video: { rawTitle } })).toBe(expected);
  });
});
