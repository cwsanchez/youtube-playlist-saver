import { describe, expect, it } from "vitest";
import { parseYouTubeInput } from "./parse-url";

const PLAYLIST_ID = "PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf";

describe("parseYouTubeInput", () => {
  it.each([
    `https://www.youtube.com/playlist?list=${PLAYLIST_ID}`,
    `https://music.youtube.com/playlist?list=${PLAYLIST_ID}&si=abc`,
    `https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=${PLAYLIST_ID}&index=2`,
    `https://youtu.be/dQw4w9WgXcQ?list=${PLAYLIST_ID}`,
    `  ${PLAYLIST_ID}\n`,
  ])("finds the playlist in %j", (input) => {
    expect(parseYouTubeInput(input)).toEqual({ type: "playlist", id: PLAYLIST_ID });
  });

  it("accepts bare album IDs", () => {
    const id = "OLAK5uy_l1m0thk3g31NmIIz_vMIbWtyv7eZixlH0";
    expect(parseYouTubeInput(id)).toEqual({ type: "playlist", id });
  });

  it.each([
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtu.be/dQw4w9WgXcQ",
    "https://www.youtube.com/shorts/dQw4w9WgXcQ",
    "dQw4w9WgXcQ",
  ])("reports %j as a video", (input) => {
    expect(parseYouTubeInput(input)).toEqual({ type: "video", id: "dQw4w9WgXcQ" });
  });

  it("treats an 11-character ID starting with PL as a video", () => {
    expect(parseYouTubeInput("PLw4w9WgXcQ").type).toBe("video");
  });

  it.each(["", "   ", "not a playlist", "https://example.com/"])("rejects %j", (input) => {
    expect(parseYouTubeInput(input).type).toBe("unknown");
  });
});
