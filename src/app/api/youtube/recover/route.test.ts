import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ID = "dQw4w9WgXcQ";
const OTHER_ID = "jNQXAC9IVRw";
const HEADER = ["urlkey", "timestamp", "original", "mimetype", "statuscode", "digest", "length"];
const watchUrl = (videoId: string) => `https://www.youtube.com/watch?v=${videoId}`;

let GET: typeof import("./route").GET;

const request = (videoId?: string) =>
  GET(
    new NextRequest(
      `http://localhost/api/youtube/recover?${new URLSearchParams(videoId === undefined ? {} : { videoId })}`
    )
  );

/** Runs the fake clock until the promise settles. */
async function settle<T>(promise: Promise<T>): Promise<T> {
  let settled = false;
  promise.catch(() => {}).finally(() => (settled = true));
  while (!settled) await vi.advanceTimersByTimeAsync(500);
  return promise;
}

const get = (videoId?: string) => settle(request(videoId));

/** A CDX index of [timestamp, length] captures of the requested video. */
const index =
  (...captures: [string, number][]) =>
  (url: string) => {
    const videoId = url.match(/watch\?v=([\w-]{11})/)![1];
    return Response.json([
      HEADER,
      ...captures.map(([t, length]) => ["k", t, watchUrl(videoId), "", "200", "", String(length)]),
    ]);
  };
const page = (html: string) => () => new Response(html);
const status =
  (code: number, headers: HeadersInit = {}) =>
  () =>
    new Response(null, { status: code, headers });
const timeout = () => {
  throw new DOMException("timed out", "TimeoutError");
};

type Responder = (url: string) => Response | Promise<Response>;

/** Stubs the archive: the CDX index, then a response for each snapshot timestamp. */
function mockArchive(cdx: Responder, pages: Record<string, Responder> = {}) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.redirect).toBe("manual");
    expect(new Headers(init?.headers).get("User-Agent")).toBe(
      "YouTubePlaylistSaver/1.0 (+https://github.com/cwsanchez/youtube-playlist-saver; AI agent run)"
    );
    if (url.includes("/cdx/")) return cdx(url);
    return pages[url.match(/\/web\/(\d+)id_\//)![1]](url);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(async () => {
  vi.useFakeTimers();
  // The queue, cache and cooldown live in the module, so each test needs a new one.
  vi.resetModules();
  ({ GET } = await import("./route"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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

  it("recovers a title and channel from the largest snapshot", async () => {
    const fetchMock = mockArchive(
      index(["20100101000000", 50], ["20150101000000", 900], ["20200101000000", 100]),
      {
        "20150101000000": page(
          `<meta property="og:title" content="Don&#39;t Stop - YouTube"><link itemprop="name" content="Rick">`
        ),
      }
    );
    const res = await get(ID);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      found: true,
      videoId: ID,
      recoveredTitle: "Don't Stop",
      recoveredChannel: "Rick",
      waybackUrl: `https://web.archive.org/web/20150101000000/${watchUrl(ID)}`,
      snapshotTimestamp: "20150101000000",
      source: "wayback",
    });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `https://web.archive.org/cdx/search/cdx?url=youtube.com/watch?v=${ID}&output=json&filter=statuscode:200&collapse=digest&limit=5000`,
      `https://web.archive.org/web/20150101000000id_/${watchUrl(ID)}`,
    ]);
  });

  it.each([
    ["generic title", page("<title>- YouTube</title>")],
    ["missing page", status(404)],
    ["redirect", status(302, { Location: "https://web.archive.org/elsewhere" })],
  ])("tries the second largest snapshot after a %s", async (_, first) => {
    mockArchive(index(["20100101000000", 1], ["20150101000000", 2]), {
      "20150101000000": first,
      "20100101000000": page("<title>Song - YouTube</title>"),
    });
    expect(await (await get(ID)).json()).toMatchObject({
      found: true,
      recoveredTitle: "Song",
      snapshotTimestamp: "20100101000000",
    });
  });

  it("gives up after two snapshots without a title", async () => {
    const generic = page("<title>YouTube</title>");
    const fetchMock = mockArchive(
      index(["20110101000000", 1], ["20120101000000", 2], ["20130101000000", 3]),
      { "20130101000000": generic, "20120101000000": generic }
    );
    const res = await get(ID);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      found: false,
      videoId: ID,
      source: "none",
      reason: "no-title",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("reports an ID the archive never captured as not found", async () => {
    mockArchive(() => Response.json([]));
    const res = await get(ID);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      found: false,
      videoId: ID,
      source: "none",
      reason: "no-capture",
    });
  });

  it("reports an unreadable snapshot as an error, and does not cache it", async () => {
    const fetchMock = mockArchive(index(["20100101000000", 1]), { "20100101000000": status(404) });
    const res = await get(ID);
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ found: false, error: expect.stringMatching(/404/) });
    await get(ID);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

describe("archive.org pacing", () => {
  it("sends one request at a time, 6 seconds after the previous one ended", async () => {
    let active = 0;
    const spans: { start: number; end: number }[] = [];
    const slow = (respond: Responder) => async (url: string) => {
      expect(++active).toBe(1);
      const start = Date.now();
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      spans.push({ start, end: Date.now() });
      active -= 1;
      return respond(url);
    };
    mockArchive(slow(index(["20100101000000", 1])), {
      "20100101000000": slow(page("<title>Song</title>")),
    });

    await settle(Promise.all([request(ID), request(OTHER_ID)]));
    expect(spans).toHaveLength(4);
    for (const [i, { start }] of spans.slice(1).entries()) {
      expect(start - spans[i].end).toBe(6_000);
    }
  });

  it.each([
    ["title", index(["20100101000000", 1]), 2],
    ["miss", index(), 1],
  ])("answers a repeated %s from the cache", async (_, cdx, requests) => {
    const fetchMock = mockArchive(cdx, { "20100101000000": page("<title>Song</title>") });
    // The second lookup is queued before the first one has an answer.
    const [first, queued] = await settle(Promise.all([request(ID), request(ID)]));
    const body = await first.json();
    expect(await queued.json()).toEqual(body);
    expect(await (await get(ID)).json()).toEqual(body);
    expect(fetchMock).toHaveBeenCalledTimes(requests);
  });

  it.each([
    ["429 without Retry-After", status(429), 429, 60, /limiting requests/],
    ["429 in seconds", status(429, { "Retry-After": "120" }), 429, 120, /limiting requests/],
    ["503", status(503), 503, 60, /HTTP 503/],
    ["503 with a short Retry-After", status(503, { "Retry-After": "5" }), 503, 60, /HTTP 503/],
    ["503 with a long Retry-After", status(503, { "Retry-After": "300" }), 503, 300, /HTTP 503/],
    ["timeout", timeout, 503, 60, /too long/],
    ["page that is not an index", page("<html>Down</html>"), 503, 60, /Could not read/],
  ])("cools down after a %s", async (_, cdx, expectedStatus, seconds, error) => {
    const fetchMock = mockArchive(cdx);
    // A lookup that was already queued must not go out either.
    const [res, queued] = await settle(Promise.all([request(ID), request(OTHER_ID)]));
    expect(res.status).toBe(expectedStatus);
    expect(await res.json()).toEqual({
      found: false,
      videoId: ID,
      source: "none",
      error: expect.stringMatching(error),
      retryAfterSeconds: seconds,
    });
    expect(queued.status).toBe(expectedStatus);

    await vi.advanceTimersByTimeAsync(10_000);
    const cooling = await request(OTHER_ID);
    expect(cooling.status).toBe(expectedStatus);
    const { retryAfterSeconds } = await cooling.json();
    expect(retryAfterSeconds).toBeGreaterThan(seconds - 12);
    expect(retryAfterSeconds).toBeLessThanOrEqual(seconds - 10);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(seconds * 1000);
    mockArchive(index());
    expect((await get(ID)).status).toBe(200);
  });

  it.each([429, 503])("tries no other snapshot after a %d", async (code) => {
    const fetchMock = mockArchive(index(["20100101000000", 1], ["20150101000000", 2]), {
      "20150101000000": status(code),
    });
    expect((await get(ID)).status).toBe(code);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("still answers cached videos while cooling down", async () => {
    mockArchive(index());
    await get(ID);
    mockArchive(status(429));
    await get(OTHER_ID);
    expect((await get(ID)).status).toBe(200);
  });
});

describe("route config", () => {
  it("allows up to the Hobby plan maximum of 300 s", async () => {
    const route = await import("./route");
    expect(route.maxDuration).toBe(300);
  });
});
