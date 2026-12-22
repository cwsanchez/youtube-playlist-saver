import { describe, expect, it } from "vitest";
import type { CatalogVideo, Snapshot } from "./db";
import { diffSnapshots } from "./diff";
import type { Availability } from "./youtube/types";

const makeSnapshot = (...entries: [string, Availability][]): Snapshot => ({
  id: 1,
  playlistId: "PL-test",
  syncedAt: "2025-01-01T00:00:00Z",
  totalItems: entries.length,
  availableCount: 0,
  unavailableCount: 0,
  entries: entries.map(([videoId, availability], position) => ({
    videoId,
    availability,
    position,
  })),
});

const catalog = new Map(
  ["a", "b", "c", "d"].map((videoId) => [
    videoId,
    { videoId, rawTitle: `Real title ${videoId}`, description: `Notes ${videoId}` } as CatalogVideo,
  ])
);

const statuses = (diff: ReturnType<typeof diffSnapshots>) =>
  diff.items.map((item) => [item.videoId, item.status]);

describe("diffSnapshots", () => {
  it("handles a first sync that already contains stubs", () => {
    const diff = diffSnapshots(
      makeSnapshot(["a", "available"], ["b", "deleted"], ["c", "private"]),
      null,
      catalog
    );
    expect(statuses(diff)).toEqual([
      ["a", "active"],
      ["b", "deleted_or_private"],
      ["c", "deleted_or_private"],
    ]);
    expect(diff.items.some((item) => item.newlyUnavailable)).toBe(false);
    expect(diff.counts).toEqual({
      all: 3,
      active: 1,
      deletedOrPrivate: 2,
      removed: 0,
      newlyAdded: 0,
    });
  });

  it("flags newly lost videos and resolves them against the catalog", () => {
    const diff = diffSnapshots(
      makeSnapshot(["a", "deleted"], ["b", "private"]),
      makeSnapshot(["a", "available"], ["b", "private"]),
      catalog
    );
    expect(diff.items).toMatchObject([
      {
        availability: "deleted",
        newlyUnavailable: true,
        video: { rawTitle: "Real title a", description: "Notes a" },
      },
      { availability: "private", newlyUnavailable: false, video: { rawTitle: "Real title b" } },
    ]);
  });

  it("separates removed, added and unchanged tracks", () => {
    const diff = diffSnapshots(
      makeSnapshot(["b", "available"], ["d", "available"]),
      makeSnapshot(["a", "available"], ["b", "available"], ["c", "deleted"]),
      catalog
    );
    expect(statuses(diff)).toEqual([
      ["b", "active"],
      ["d", "newly_added"],
      ["a", "removed_from_playlist"],
      ["c", "removed_from_playlist"],
    ]);
    expect(diff.items[2].video.rawTitle).toBe("Real title a");
    expect(diff.counts).toEqual({
      all: 4,
      active: 1,
      deletedOrPrivate: 0,
      removed: 2,
      newlyAdded: 1,
    });
  });

  it("does not report moved or duplicated videos as changes", () => {
    const diff = diffSnapshots(
      makeSnapshot(["b", "available"], ["a", "available"]),
      makeSnapshot(["a", "available"], ["b", "available"], ["a", "available"]),
      catalog
    );
    expect(diff.counts).toMatchObject({ all: 2, active: 2 });
  });
});
