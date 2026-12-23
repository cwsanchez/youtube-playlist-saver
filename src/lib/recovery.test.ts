// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRetryAt, startCooldown } from "./archive-gate";
import { db, savePlaylistSyncResult, saveWaybackMiss } from "./db";
import { recoverBatch, recoverFromWayback } from "./recovery";
import { makeItem, makeStub, testPlaylist } from "./test-utils";

const { signal } = new AbortController();

function mockRecover(respond: () => Response) {
  const fetchMock = vi.fn(async (url: string) => {
    void url;
    return respond();
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
const miss = () => Response.json({ found: false, source: "none", reason: "no-capture" });

beforeEach(async () => {
  await savePlaylistSyncResult({
    playlist: testPlaylist,
    items: [makeStub("a", 0, "deleted"), makeStub("b", 1, "deleted"), makeStub("c", 2, "deleted")],
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  localStorage.clear();
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe("recoverFromWayback", () => {
  it("never repeats a lookup that found nothing", async () => {
    const fetchMock = mockRecover(miss);
    expect(await recoverFromWayback("a", signal)).toEqual({ status: "not-found" });
    expect(await recoverFromWayback("a", signal)).toEqual({ status: "skipped" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not mark a video whose copies had no readable title, so it can be retried", async () => {
    const fetchMock = mockRecover(() =>
      Response.json({ found: false, source: "none", reason: "no-title" })
    );
    expect(await recoverFromWayback("a", signal)).toMatchObject({ status: "failed", archiveBusy: false });
    expect((await db.videoCatalog.get("a"))?.recoveryStatus).toBeUndefined();
    await recoverFromWayback("a", signal);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("never looks up a video that has a real title", async () => {
    const fetchMock = mockRecover(miss);
    await savePlaylistSyncResult({ playlist: testPlaylist, items: [makeItem("a", 0)] });
    expect(await recoverFromWayback("a", signal)).toEqual({ status: "skipped" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not remember a failure as a miss", async () => {
    mockRecover(() => Response.json({ found: false, error: "Bad capture" }, { status: 502 }));
    expect(await recoverFromWayback("a", signal)).toEqual({
      status: "failed",
      error: "Bad capture",
      archiveBusy: false,
    });
    expect((await db.videoCatalog.get("a"))?.recoveryStatus).toBeUndefined();
    expect(getRetryAt()).toBeNull();
  });

  it("sends nothing while cooling down", async () => {
    const fetchMock = mockRecover(miss);
    startCooldown(60);
    expect(await recoverFromWayback("a", signal)).toMatchObject({ archiveBusy: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["the archive", Response.json({ error: "Busy", retryAfterSeconds: 300 }, { status: 503 }), 300],
    ["the hosting platform", new Response("<html>", { status: 429 }), 60],
  ])("starts a cooldown when limited by %s", async (_, response, seconds) => {
    mockRecover(() => response);
    const before = Date.now();
    expect(await recoverFromWayback("a", signal)).toMatchObject({ archiveBusy: true });
    expect(getRetryAt()).toBeGreaterThanOrEqual(before + seconds * 1000);
    expect(getRetryAt()).toBeLessThanOrEqual(Date.now() + seconds * 1000);
  });
});

describe("recoverBatch", () => {
  it("waits 8 seconds between lookups, but not for skipped videos", async () => {
    const fetchMock = mockRecover(miss);
    await saveWaybackMiss("a");
    const sleep = vi.fn(async () => {});
    const onProgress = vi.fn();
    expect(await recoverBatch(["a", "b", "c"], signal, onProgress, sleep)).toBeNull();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/youtube/recover?videoId=b",
      "/api/youtube/recover?videoId=c",
    ]);
    expect(sleep.mock.calls).toEqual([[8_000, signal]]);
    expect(onProgress).toHaveBeenLastCalledWith({ checked: 3, total: 3, recovered: 0, failed: 0 });
  });

  it.each([429, 503])("stops at the first %d", async (status) => {
    const fetchMock = mockRecover(() => Response.json({ error: "Busy" }, { status }));
    const sleep = vi.fn(async () => {});
    expect(await recoverBatch(["a", "b"], signal, vi.fn(), sleep)).toBe("Busy");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});
