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
afterEach(() => vi.unstubAllGlobals());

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
