import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const ID = "dQw4w9WgXcQ";
const WATCH_URL = `https://www.youtube.com/watch?v=${ID}`;
const HEADER = ["urlkey", "timestamp", "original", "mimetype", "statuscode", "digest", "length"];

const get = (videoId?: string) =>
  GET(
    new NextRequest(
      `http://localhost/api/youtube/recover?${new URLSearchParams(videoId === undefined ? {} : { videoId })}`
    )
  );

const index = (...timestamps: string[]) => () =>
  Response.json([HEADER, ...timestamps.map((t) => ["k", t, WATCH_URL, "", "200", "", ""])]);
const page = (html: string) => () => new Response(html);
const status = (code: number) => () => new Response("", { status: code });
const timeout = () => {
  throw new DOMException("timed out", "TimeoutError");
};

/** Stubs the archive: the CDX index, then a response for each snapshot timestamp. */
function mockArchive(cdx: () => Response, pages: Record<string, () => Response> = {}) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init?.headers).get("User-Agent")).toContain("YouTubePlaylistSaver/1.0");
    if (url.includes("/cdx/")) return cdx();
    return pages[url.match(/\/web\/(\d+)id_\//)![1]]();
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => vi.unstubAllGlobals());

describe("GET /api/youtube/recover", () => {
  it.each([undefined, "", "short", `${ID}&x=1`])("rejects the ID %j with 400", async (videoId) => {
    const fetchMock = mockArchive(index());
    const res = await get(videoId);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      found: false,
      videoId: videoId ?? "",
      source: "none",
      error: "Invalid videoId",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("recovers a title and channel from the newest snapshot", async () => {
    const fetchMock = mockArchive(index("20100101000000", "20150101000000"), {
      "20150101000000": page(
        `<meta property="og:title" content="Don&#39;t Stop - YouTube"><link itemprop="name" content="Rick">`
      ),
    });
    const res = await get(ID);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      found: true,
      videoId: ID,
      recoveredTitle: "Don't Stop",
      recoveredChannel: "Rick",
      waybackUrl: `https://web.archive.org/web/20150101000000/${WATCH_URL}`,
      snapshotTimestamp: "20150101000000",
      source: "wayback",
    });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `https://web.archive.org/cdx/search/cdx?url=youtube.com/watch?v=${ID}&output=json&filter=statuscode:200&collapse=digest&limit=5`,
      `https://web.archive.org/web/20150101000000id_/${WATCH_URL}`,
    ]);
  });

  it("falls back to older snapshots past generic titles and failures", async () => {
    mockArchive(index("20100101000000", "20150101000000", "20200101000000"), {
      "20200101000000": page("<title>Video unavailable - YouTube</title>"),
      "20150101000000": status(503),
      "20100101000000": page("<title>Song - YouTube</title>"),
    });
    expect(await (await get(ID)).json()).toMatchObject({
      found: true,
      recoveredTitle: "Song",
      snapshotTimestamp: "20100101000000",
    });
  });

  it("gives up after three generic snapshots", async () => {
    const generic = page("<title>YouTube</title>");
    const fetchMock = mockArchive(index("20110101000000", "20120101000000", "20130101000000", "20140101000000"), {
      "20140101000000": generic,
      "20130101000000": generic,
      "20120101000000": generic,
    });
    const res = await get(ID);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ found: false, videoId: ID, source: "none" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("reports an ID the archive never captured as not found", async () => {
    mockArchive(() => Response.json([]));
    const res = await get(ID);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ found: false, videoId: ID, source: "none" });
  });

  it.each([
    ["index 429", status(429), 429, /limiting requests/],
    ["index 503", status(503), 502, /HTTP 503/],
    ["index timeout", timeout, 502, /too long/],
    ["index HTML", page("<html>Down</html>"), 502, /Could not read/],
  ])("maps %s to a clean error", async (_, cdx, expectedStatus, error) => {
    mockArchive(cdx);
    const res = await get(ID);
    expect(res.status).toBe(expectedStatus);
    expect(await res.json()).toMatchObject({
      found: false,
      videoId: ID,
      source: "none",
      error: expect.stringMatching(error),
    });
  });

  it("reports an unreadable snapshot as an error, not as a miss", async () => {
    mockArchive(index("20100101000000"), { "20100101000000": timeout });
    expect((await get(ID)).status).toBe(502);
  });

  it("stops asking for snapshots once rate limited", async () => {
    const fetchMock = mockArchive(index("20100101000000", "20150101000000"), {
      "20150101000000": status(429),
    });
    expect((await get(ID)).status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
