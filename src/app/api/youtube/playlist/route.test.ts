import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getStatus } from "../status/route";
import { GET } from "./route";

const get = (params: Record<string, string>) =>
  GET(new NextRequest(`http://localhost/api/youtube/playlist?${new URLSearchParams(params)}`));

const playlist = {
  id: "PLabc",
  snippet: { title: "Mix", description: "", channelTitle: "Me" },
  contentDetails: { itemCount: 5 },
};

const playlistItem = (videoId: string, position: number, title: string, privacyStatus: string) => ({
  snippet: { title, description: "", position, publishedAt: "2024-01-01T00:00:00Z" },
  contentDetails: { videoId },
  status: { privacyStatus },
});

/** Stubs YouTube: each resource maps to a response body, or [status, body]. */
function mockYouTube(responses: Record<string, unknown>) {
  const fetchMock = vi.fn(async (url: string) => {
    const response = responses[new URL(url).pathname.split("/").pop()!];
    const [status, body] = Array.isArray(response) ? response : [200, response];
    return Response.json(body, { status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => vi.stubEnv("YOUTUBE_API_KEY", "secret-key"));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("GET /api/youtube/playlist", () => {
  it("merges full video details and classifies stubs", async () => {
    const fetchMock = mockYouTube({
      playlists: { items: [playlist] },
      playlistItems: {
        items: [
          playlistItem("ok", 0, "Short", "public"),
          playlistItem("del", 1, "Deleted video", "privacyStatusUnspecified"),
          playlistItem("prv", 2, "Private video", "private"),
          playlistItem("odd", 3, "Blocked", "public"),
        ],
        nextPageToken: "NEXT",
        pageInfo: { totalResults: 120 },
      },
      videos: {
        items: [
          {
            id: "ok",
            snippet: {
              title: "Full title",
              description: "Full description",
              channelTitle: "Artist",
              channelId: "UC1",
              publishedAt: "2020-01-01T00:00:00Z",
              tags: ["x"],
            },
            contentDetails: { duration: "PT1H2M3S" },
            statistics: { viewCount: "42" },
          },
        ],
      },
    });

    const res = await get({ input: "https://www.youtube.com/playlist?list=PLabc" });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      playlist: { id: "PLabc", title: "Mix", itemCount: 5 },
      nextPageToken: "NEXT",
      totalResults: 120,
    });
    expect(body.items).toMatchObject([
      {
        availability: "available",
        title: "Full title",
        description: "Full description",
        durationSeconds: 3723,
        viewCount: 42,
        likeCount: null,
      },
      { videoId: "del", position: 1, availability: "deleted", title: "Deleted video" },
      { videoId: "prv", availability: "private", privacyStatus: "private" },
      { videoId: "odd", availability: "unavailable" },
    ]);
    expect(fetchMock.mock.calls.some(([url]) => url.includes("secret-key"))).toBe(false);
  });

  it("skips playlist metadata on later pages", async () => {
    const fetchMock = mockYouTube({ playlistItems: { items: [] } });
    const body = await (await get({ input: "PLabc", pageToken: "NEXT" })).json();
    expect(body).toEqual({ items: [] });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toContain("pageToken=NEXT");
  });

  it.each([
    ["", "invalid_input"],
    ["nonsense", "invalid_input"],
    ["https://youtu.be/dQw4w9WgXcQ", "video_not_playlist"],
  ])("rejects %j with 400", async (input, code) => {
    const res = await get({ input });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code, error: expect.any(String) });
  });

  it("returns 503 without an API key", async () => {
    vi.stubEnv("YOUTUBE_API_KEY", "");
    const res = await get({ input: "PLabc" });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "missing_api_key" });
  });

  it("returns 404 when YouTube does not know the playlist", async () => {
    mockYouTube({ playlists: { items: [] }, playlistItems: { items: [] } });
    expect((await get({ input: "PLabc" })).status).toBe(404);
  });

  it.each([
    [403, "quotaExceeded", 429, "quota_exceeded"],
    [403, "playlistItemsNotAccessible", 403, "playlist_forbidden"],
    [404, "playlistNotFound", 404, "playlist_not_found"],
    [400, "API_KEY_INVALID", 503, "api_key_rejected"],
    [500, "backendError", 502, "youtube_error"],
  ])("maps YouTube %i %s to %i", async (upstream, reason, status, code) => {
    const failure = [upstream, { error: { message: "upstream", errors: [{ reason }] } }];
    mockYouTube({ playlists: failure, playlistItems: failure });
    const res = await get({ input: "PLabc" });
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ code });
  });
});

describe("GET /api/youtube/status", () => {
  it.each([
    ["secret-key", true],
    ["  ", false],
  ])("reports whether a key is set (%j)", async (key, configured) => {
    vi.stubEnv("YOUTUBE_API_KEY", key);
    expect(await getStatus().json()).toEqual({ configured });
  });
});
