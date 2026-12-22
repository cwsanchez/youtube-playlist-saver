import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  db,
  deletePlaylist,
  getPlaylistWithSnapshots,
  listPlaylistsWithLatestStats,
  savePlaylistSyncResult,
} from "./db";
import { DEMO_PLAYLIST_ID, loadDemoPlaylist } from "./demo-data";
import { diffSnapshots } from "./diff";
import { searchTracks } from "./search";
import { makeItem, makeStub, testPlaylist } from "./test-utils";

const T1 = "2025-01-01T00:00:00.000Z";
const T2 = "2025-02-01T00:00:00.000Z";
const T3 = "2025-03-01T00:00:00.000Z";

const save = (syncedAt: string, items: Parameters<typeof savePlaylistSyncResult>[0]["items"]) =>
  savePlaylistSyncResult({ playlist: testPlaylist, items, syncedAt });

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe("videoCatalog preservation", () => {
  it.each(["deleted", "private"] as const)(
    "never overwrites saved metadata when a video becomes %s",
    async (availability) => {
      await save(T1, [makeItem("a", 0)]);
      const original = (await db.videoCatalog.get("a"))!;

      await save(T2, [makeStub("a", 0, availability)]);

      expect(original.rawTitle).toBe("Artist a - Track a");
      expect(original.description).toBe("Description of a");
      expect(await db.videoCatalog.get("a")).toEqual({ ...original, lastSeenAt: T2 });
    }
  );

  it("updates metadata while the video is available", async () => {
    await save(T1, [makeItem("a", 0)]);
    await save(T2, [makeItem("a", 0, { title: "New Artist - New Track" })]);

    expect(await db.videoCatalog.get("a")).toMatchObject({
      rawTitle: "New Artist - New Track",
      parsedArtist: "New Artist",
      parsedTrack: "New Track",
      firstSeenAt: T1,
      lastSeenAt: T2,
      lastKnownAvailableAt: T2,
    });
  });

  it("stores a stub on first sight and replaces it if the video comes back", async () => {
    await save(T1, [makeStub("a", 0, "private")]);
    expect(await db.videoCatalog.get("a")).toMatchObject({
      rawTitle: "Private video",
      parsedTrack: null,
      lastKnownAvailableAt: null,
    });

    await save(T2, [makeItem("a", 0)]);
    expect(await db.videoCatalog.get("a")).toMatchObject({
      rawTitle: "Artist a - Track a",
      firstSeenAt: T1,
      lastKnownAvailableAt: T2,
    });
  });
});

describe("playlists and snapshots", () => {
  it("records each sync as a snapshot, newest first", async () => {
    await save(T1, [makeItem("a", 0), makeItem("b", 1)]);
    await save(T3, [makeItem("a", 0)]);
    await save(T2, [makeItem("a", 0), makeStub("b", 1, "deleted")]);

    const saved = (await getPlaylistWithSnapshots(testPlaylist.id))!;
    expect(saved.playlist.snapshotCount).toBe(3);
    expect(saved.snapshots.map((s) => s.syncedAt)).toEqual([T3, T2, T1]);
    expect(saved.snapshots[1]).toMatchObject({
      totalItems: 2,
      availableCount: 1,
      unavailableCount: 1,
    });
    expect(saved.snapshots[1].entries[1]).toMatchObject({
      availability: "deleted",
      stubTitle: "Deleted video",
    });
    expect([...saved.catalog.keys()].sort()).toEqual(["a", "b"]);
  });

  it("lists playlists with counts from the latest snapshot", async () => {
    await save(T1, [makeItem("a", 0), makeItem("b", 1)]);
    await save(T2, [makeItem("a", 0), makeStub("b", 1, "deleted")]);

    expect(await listPlaylistsWithLatestStats()).toMatchObject([
      { id: testPlaylist.id, totalItems: 2, availableCount: 1, unavailableCount: 1 },
    ]);
  });

  it("saves nothing when any part of a sync fails", async () => {
    const broken = { ...makeItem("b", 1), videoId: undefined as unknown as string };
    await expect(save(T1, [makeItem("a", 0), broken])).rejects.toThrow();
    expect(await db.videoCatalog.count()).toBe(0);
    expect(await db.snapshots.count()).toBe(0);
    expect(await db.playlists.count()).toBe(0);
  });

  it("deletes a playlist and its snapshots but keeps the catalog", async () => {
    await save(T1, [makeItem("a", 0)]);
    await deletePlaylist(testPlaylist.id);

    expect(await getPlaylistWithSnapshots(testPlaylist.id)).toBeNull();
    expect(await db.snapshots.count()).toBe(0);
    expect(await db.videoCatalog.count()).toBe(1);
  });
});

describe("demo playlist", () => {
  it("shows every kind of change and keeps lost metadata searchable", async () => {
    await loadDemoPlaylist();
    await loadDemoPlaylist(); // Loading again must not pile up snapshots.

    const { snapshots, catalog } = (await getPlaylistWithSnapshots(DEMO_PLAYLIST_ID))!;
    expect(snapshots).toHaveLength(2);

    const diff = diffSnapshots(snapshots[0], snapshots[1], catalog);
    expect(diff.counts).toEqual({
      all: 14,
      active: 9,
      deletedOrPrivate: 2,
      removed: 1,
      newlyAdded: 2,
    });

    const [match, ...others] = searchTracks(diff.items, "velvet-cassette-master");
    expect(others).toEqual([]);
    expect(match.descriptionSnippet).toContain("velvet-cassette-master");
    expect(match.item).toMatchObject({
      availability: "deleted",
      newlyUnavailable: true,
      video: {
        rawTitle: "Session #42 (Unlisted Demo)",
        parsedArtist: "Neon Harbor",
        parsedTrack: "Velvet Static",
      },
    });
  });
});
