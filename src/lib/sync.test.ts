import "fake-indexeddb/auto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db } from "./db";
import { syncPlaylist } from "./sync";
import { makeItem, testPlaylist } from "./test-utils";

const firstPage = {
  playlist: testPlaylist,
  items: [makeItem("a", 0), makeItem("b", 1)],
  nextPageToken: "P2",
  totalResults: 3,
};

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("reads every page, reports progress and saves one snapshot", async () => {
  vi.stubGlobal("fetch", async (url: string) =>
    Response.json(url.includes("pageToken=P2") ? { items: [makeItem("c", 2)] } : firstPage)
  );
  const onProgress = vi.fn();
  await syncPlaylist("PL-test", new AbortController().signal, onProgress);

  expect(onProgress.mock.calls.flat()).toEqual([
    { page: 1, loaded: 2, total: 3 },
    { page: 2, loaded: 3, total: 3 },
  ]);
  expect(await db.snapshots.toArray()).toMatchObject([{ totalItems: 3 }]);
});

it("saves nothing when cancelled part-way", async () => {
  vi.stubGlobal("fetch", async (_url: string, { signal }: RequestInit) => {
    signal!.throwIfAborted();
    return Response.json(firstPage);
  });
  const controller = new AbortController();
  await expect(
    syncPlaylist("PL-test", controller.signal, () => controller.abort())
  ).rejects.toThrow();
  expect(await db.snapshots.count()).toBe(0);
});

it("surfaces the server's error message", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({ error: "Playlist not found.", code: "playlist_not_found" }, { status: 404 })
  );
  await expect(
    syncPlaylist("PL-test", new AbortController().signal, () => {})
  ).rejects.toThrow("Playlist not found.");
});

it("retries HTTP 429 with exponential backoff and honors numeric Retry-After", async () => {
  const delays: number[] = [];
  let attempts = 0;
  vi.stubGlobal("fetch", async () => {
    attempts += 1;
    if (attempts === 1) {
      return new Response(JSON.stringify({ error: "Rate limited" }), {
        status: 429,
        headers: { "Retry-After": "2" },
      });
    }
    if (attempts === 2) {
      return new Response(JSON.stringify({ error: "Rate limited again" }), { status: 429 });
    }
    return Response.json({ playlist: testPlaylist, items: [makeItem("a", 0)], totalResults: 1 });
  });

  await syncPlaylist("PL-test", new AbortController().signal, () => {}, {
    baseDelayMs: 500,
    sleep: async (ms, signal) => {
      signal.throwIfAborted();
      delays.push(ms);
    },
  });

  expect(attempts).toBe(3);
  expect(delays).toEqual([2000, 1000]);
  expect(await db.snapshots.count()).toBe(1);
});

it("stops after 3 retries on persistent 5xx errors", async () => {
  const delays: number[] = [];
  let attempts = 0;
  vi.stubGlobal("fetch", async () => {
    attempts += 1;
    return Response.json({ error: "Upstream unavailable" }, { status: 503 });
  });

  await expect(
    syncPlaylist("PL-test", new AbortController().signal, () => {}, {
      baseDelayMs: 500,
      sleep: async (ms, signal) => {
        signal.throwIfAborted();
        delays.push(ms);
      },
    })
  ).rejects.toThrow("Upstream unavailable");
  expect(attempts).toBe(4); // 1 initial + 3 retries
  expect(delays).toEqual([500, 1000, 2000]);
  expect(await db.snapshots.count()).toBe(0);
});

it("aborts immediately while waiting to retry a 429 response", async () => {
  vi.stubGlobal("fetch", async () =>
    new Response(JSON.stringify({ error: "Rate limited" }), {
      status: 429,
      headers: { "Retry-After": "30" },
    })
  );

  const controller = new AbortController();
  const start = performance.now();
  const promise = syncPlaylist("PL-test", controller.signal, () => {});
  setTimeout(() => controller.abort(), 10);

  await expect(promise).rejects.toThrow();
  expect(performance.now() - start).toBeLessThan(1000);
  expect(await db.snapshots.count()).toBe(0);
});
