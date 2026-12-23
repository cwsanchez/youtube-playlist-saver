import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  db,
  deletePlaylist,
  getPlaylistWithSnapshots,
  listPlaylistsWithLatestStats,
  saveManualRecovery,
  savePlaylistSyncResult,
  saveWaybackMiss,
  saveWaybackRecovery,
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

describe("title recovery", () => {
  const archiveUrl = "https://web.archive.org/web/20200101000000/https://www.youtube.com/watch?v=a";
  const recoverA = () =>
    saveWaybackRecovery("a", {
      title: "Kavinsky - Nightcall (Official Video)",
      channelTitle: "Kavinsky",
      archiveUrl,
      recoveredAt: T2,
    });

  it("keeps a Wayback title through later stub syncs", async () => {
    await save(T1, [makeStub("a", 0, "deleted")]);
    await recoverA();
    await save(T3, [makeStub("a", 0, "private")]);

    expect(await db.videoCatalog.get("a")).toMatchObject({
      rawTitle: "Kavinsky - Nightcall (Official Video)",
      channelTitle: "Kavinsky",
      parsedArtist: "Kavinsky",
      parsedTrack: "Nightcall",
      firstSeenAt: T1,
      lastSeenAt: T3,
      recovery: {
        source: "wayback",
        recoveredAt: T2,
        archiveUrl,
        originalRawTitle: "Deleted video",
      },
    });
  });

  it("replaces a Wayback title once YouTube shows the video again", async () => {
    await save(T1, [makeStub("a", 0, "private")]);
    await recoverA();
    await save(T3, [makeItem("a", 0)]);

    const video = (await db.videoCatalog.get("a"))!;
    expect(video.rawTitle).toBe("Artist a - Track a");
    expect(video.recovery).toBeUndefined();
  });

  it("never replaces a title from YouTube or the user with a Wayback one", async () => {
    await save(T1, [makeItem("a", 0), makeStub("b", 1, "deleted")]);
    await saveManualRecovery("b", { artist: "Mine", track: "Song" });
    const before = await db.videoCatalog.toArray();
    await recoverA();
    await saveWaybackRecovery("b", { title: "Other - Title" });
    expect(await db.videoCatalog.toArray()).toEqual(before);
  });

  it("keeps a manual edit through stub syncs and the video coming back", async () => {
    await save(T1, [makeStub("a", 0, "deleted")]);
    await saveManualRecovery("a", {
      artist: " Neon Harbor ",
      track: "Velvet Static",
      notes: "From memory",
      recoveredAt: T2,
    });
    const edited = {
      rawTitle: "Neon Harbor - Velvet Static",
      parsedArtist: "Neon Harbor",
      parsedTrack: "Velvet Static",
      parseSource: "manual",
      firstSeenAt: T1,
      lastSeenAt: T3,
      recovery: {
        source: "manual",
        recoveredAt: T2,
        notes: "From memory",
        originalRawTitle: "Deleted video",
      },
    };
    await save(T3, [makeStub("a", 0, "deleted")]);
    expect(await db.videoCatalog.get("a")).toMatchObject(edited);

    await save(T3, [makeItem("a", 0)]);
    expect(await db.videoCatalog.get("a")).toMatchObject({
      ...edited,
      description: "Description of a",
      lastKnownAvailableAt: T3,
    });
  });

  it("follows YouTube's title when only the artist and track were edited", async () => {
    await save(T1, [makeItem("a", 0, { title: "First" })]);
    await saveManualRecovery("a", { artist: "", track: "My Track", rawTitle: "First" });
    await save(T2, [makeItem("a", 0, { title: "Second" })]);
    await save(T3, [makeItem("a", 0, { title: "Third" })]);
    expect(await db.videoCatalog.get("a")).toMatchObject({
      rawTitle: "Third",
      parsedArtist: null,
      parsedTrack: "My Track",
    });
  });

  it("parses a raw title entered on its own, and lets a second edit replace the first", async () => {
    await save(T1, [makeStub("a", 0, "deleted")]);
    await saveManualRecovery("a", { artist: "", track: "", rawTitle: "Kavinsky - Nightcall" });
    expect(await db.videoCatalog.get("a")).toMatchObject({
      parsedArtist: "Kavinsky",
      parsedTrack: "Nightcall",
    });
    await saveManualRecovery("a", { artist: "Other", track: "Song", rawTitle: "Other - Song" });
    expect(await db.videoCatalog.get("a")).toMatchObject({
      rawTitle: "Other - Song",
      parsedArtist: "Other",
      recovery: { originalRawTitle: "Deleted video" },
    });
  });

  it("keeps notes on an unknown title when Wayback finds it later", async () => {
    await save(T1, [makeStub("a", 0, "deleted")]);
    await saveManualRecovery("a", { artist: "", track: "", notes: "Synth, maybe 2010" });
    expect((await db.videoCatalog.get("a"))?.rawTitle).toBe("Deleted video");
    await recoverA();
    expect(await db.videoCatalog.get("a")).toMatchObject({
      parsedTrack: "Nightcall",
      recovery: { source: "wayback", notes: "Synth, maybe 2010" },
    });
  });

  it("remembers a miss through stub syncs until the video comes back", async () => {
    await save(T1, [makeStub("a", 0, "deleted")]);
    await saveWaybackMiss("a", T2);
    await save(T3, [makeStub("a", 0, "deleted")]);
    expect(await db.videoCatalog.get("a")).toMatchObject({
      rawTitle: "Deleted video",
      recoveryStatus: "none",
      recoveryCheckedAt: T2,
    });
    await save(T3, [makeItem("a", 0)]);
    expect((await db.videoCatalog.get("a"))?.recoveryStatus).toBeUndefined();
  });

  it("does not mark a video with a real title as missing", async () => {
    await save(T1, [makeItem("a", 0)]);
    await saveWaybackMiss("a", T2);
    expect((await db.videoCatalog.get("a"))?.recoveryStatus).toBeUndefined();
  });

  it("creates an entry for a video that was never cataloged", async () => {
    await recoverA();
    expect(await db.videoCatalog.get("a")).toMatchObject({
      parsedTrack: "Nightcall",
      firstSeenAt: T2,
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
      all: 15,
      active: 9,
      deletedOrPrivate: 3,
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
