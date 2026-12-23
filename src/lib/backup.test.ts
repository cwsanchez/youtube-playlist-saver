import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  BACKUP_APP_ID,
  BACKUP_SCHEMA_VERSION,
  exportToBackupJson,
  mergeComparisonCatalogs,
  parseCsvExport,
  parseImportedFile,
  parsePlaylistBackup,
  restorePlaylistBackup,
} from "./backup";
import {
  db,
  getPlaylistWithSnapshots,
  saveManualRecovery,
  savePlaylistSyncResult,
  saveWaybackMiss,
  saveWaybackRecovery,
} from "./db";
import { diffSnapshots } from "./diff";
import { exportToCsv } from "./export";
import { makeItem, makeStub, testPlaylist } from "./test-utils";

const T1 = "2026-01-01T00:00:00.000Z";
const T2 = "2026-02-01T00:00:00.000Z";

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe("JSON backup export and validation", () => {
  it("exports a versioned backup and parses it back cleanly", async () => {
    await savePlaylistSyncResult({
      playlist: testPlaylist,
      syncedAt: T1,
      items: [makeItem("a", 0), makeItem("b", 1)],
    });
    const saved = (await getPlaylistWithSnapshots(testPlaylist.id))!;
    const json = exportToBackupJson(saved, T2);
    const parsed = parsePlaylistBackup(json);

    expect(parsed.app).toBe(BACKUP_APP_ID);
    expect(parsed.version).toBe(BACKUP_SCHEMA_VERSION);
    expect(parsed.exportedAt).toBe(T2);
    expect(parsed.playlist.id).toBe(testPlaylist.id);
    expect(parsed.snapshots).toHaveLength(1);
    expect(parsed.catalog).toHaveLength(2);
  });

  it("rejects malformed JSON, wrong app, wrong version, and missing required fields", () => {
    expect(() => parsePlaylistBackup("{not valid")).toThrow(/Invalid JSON/i);
    expect(() => parsePlaylistBackup("[]")).toThrow(/expected a JSON object/i);
    expect(() => parsePlaylistBackup(JSON.stringify({ app: "other", version: 1 }))).toThrow(
      /not a YouTube Playlist Saver backup/i
    );
    expect(() =>
      parsePlaylistBackup(JSON.stringify({ app: BACKUP_APP_ID, version: 99 }))
    ).toThrow(/Unsupported backup version/i);
    expect(() =>
      parsePlaylistBackup(
        JSON.stringify({
          app: BACKUP_APP_ID,
          version: 1,
          playlist: {},
          snapshots: [],
          catalog: [],
        })
      )
    ).toThrow(/missing playlist metadata/i);
    expect(() =>
      parsePlaylistBackup(
        JSON.stringify({
          app: BACKUP_APP_ID,
          version: 1,
          playlist: { id: "PL-1", title: "Mix" },
          snapshots: [],
          catalog: [],
        })
      )
    ).toThrow(/at least one snapshot/i);
  });
});

describe("restorePlaylistBackup", () => {
  it("restores into IndexedDB without clobbering newer good catalog metadata with stubs", async () => {
    // Build an older backup where video "a" was already a stub and video "b" has real metadata.
    await savePlaylistSyncResult({
      playlist: testPlaylist,
      syncedAt: T1,
      items: [makeStub("a", 0, "deleted"), makeItem("b", 1)],
    });
    const backupJson = exportToBackupJson((await getPlaylistWithSnapshots(testPlaylist.id))!);

    // Clear DB and create a state where "a" has newer good metadata, and "b" is only a stub.
    await Promise.all(db.tables.map((table) => table.clear()));
    await savePlaylistSyncResult({
      playlist: { ...testPlaylist, id: "PL-other" },
      syncedAt: T2,
      items: [
        makeItem("a", 0, {
          title: "Recovered Artist - Recovered Song",
          description: "Full preserved description for a",
        }),
        makeStub("b", 1, "private"),
      ],
    });

    const restored = await restorePlaylistBackup(parsePlaylistBackup(backupJson));
    expect(restored.id).toBe(testPlaylist.id);
    expect(restored.snapshotCount).toBe(1);

    // "a" must keep its good metadata (never clobbered by backup's stub).
    const catA = (await db.videoCatalog.get("a"))!;
    expect(catA.rawTitle).toBe("Recovered Artist - Recovered Song");
    expect(catA.description).toBe("Full preserved description for a");

    // "b" must be upgraded from stub to real metadata from the backup.
    const catB = (await db.videoCatalog.get("b"))!;
    expect(catB.rawTitle).toBe("Artist b - Track b");
    expect(catB.description).toBe("Description of b");

    // Re-importing the same backup should not duplicate snapshots.
    const secondRestore = await restorePlaylistBackup(parsePlaylistBackup(backupJson));
    expect(secondRestore.snapshotCount).toBe(1);
  });

  it("handles chunked restores with more than 500 catalog videos", async () => {
    const items = Array.from({ length: 650 }, (_, i) => makeItem(`v-${i}`, i));
    await savePlaylistSyncResult({ playlist: testPlaylist, syncedAt: T1, items });
    const backupJson = exportToBackupJson((await getPlaylistWithSnapshots(testPlaylist.id))!);

    await Promise.all(db.tables.map((table) => table.clear()));
    await restorePlaylistBackup(parsePlaylistBackup(backupJson));

    expect(await db.videoCatalog.count()).toBe(650);
    const saved = (await getPlaylistWithSnapshots(testPlaylist.id))!;
    expect(saved.snapshots[0].totalItems).toBe(650);
  });
});

describe("recovered titles in backups", () => {
  const archiveUrl = "https://web.archive.org/web/20200101000000/https://www.youtube.com/watch?v=a";
  const clear = () => Promise.all(db.tables.map((table) => table.clear()));
  const saveItems = (syncedAt: string, items: Parameters<typeof savePlaylistSyncResult>[0]["items"]) =>
    savePlaylistSyncResult({ playlist: testPlaylist, syncedAt, items });
  const exportJson = async () =>
    exportToBackupJson((await getPlaylistWithSnapshots(testPlaylist.id))!, T2);

  it("round-trips Wayback and manual recoveries", async () => {
    await saveItems(T1, [makeStub("a", 0, "deleted"), makeStub("b", 1, "private")]);
    await saveWaybackRecovery("a", { title: "Kavinsky - Nightcall", archiveUrl });
    await saveManualRecovery("b", { artist: "HOME", track: "Resonance", notes: "Sure" });
    const before = await db.videoCatalog.toArray();
    const json = await exportJson();

    await clear();
    await restorePlaylistBackup(parsePlaylistBackup(json));
    expect(await db.videoCatalog.toArray()).toEqual(before);
  });

  it("restores a backup made before recoveries existed, keeping local ones", async () => {
    await saveItems(T1, [makeStub("a", 0, "deleted"), makeItem("b", 1)]);
    const json = await exportJson();
    expect(json).not.toContain('"recovery"');

    await saveManualRecovery("a", { artist: "HOME", track: "Resonance" });
    await saveManualRecovery("b", { artist: "Fixed", track: "Name" });
    const before = await db.videoCatalog.toArray();
    await restorePlaylistBackup(parsePlaylistBackup(json));
    expect(await db.videoCatalog.toArray()).toEqual(before);

    await clear();
    await restorePlaylistBackup(parsePlaylistBackup(json));
    expect((await db.videoCatalog.get("b"))?.recovery).toBeUndefined();
  });

  it("restores a Wayback miss, also over an entry that was never checked", async () => {
    await saveItems(T1, [makeStub("a", 0, "deleted")]);
    await saveWaybackMiss("a", T1);
    const json = await exportJson();
    const missed = { recoveryStatus: "none", recoveryCheckedAt: T1 };

    await clear();
    await restorePlaylistBackup(parsePlaylistBackup(json));
    expect(await db.videoCatalog.get("a")).toMatchObject(missed);

    await clear();
    await saveItems(T2, [makeStub("a", 0, "deleted")]);
    await restorePlaylistBackup(parsePlaylistBackup(json));
    expect(await db.videoCatalog.get("a")).toMatchObject(missed);
  });

  it("prefers metadata from YouTube over a recovered title, even when it is older", async () => {
    await saveItems(T1, [makeItem("a", 0)]);
    const json = await exportJson();
    await clear();
    await saveItems(T2, [makeStub("a", 0, "deleted")]);
    await saveWaybackRecovery("a", { title: "Kavinsky - Nightcall", archiveUrl });

    await restorePlaylistBackup(parsePlaylistBackup(json));
    const video = (await db.videoCatalog.get("a"))!;
    expect(video.rawTitle).toBe("Artist a - Track a");
    expect(video.recovery).toBeUndefined();
  });

  it("keeps the latest of two manual edits", async () => {
    await saveItems(T1, [makeStub("a", 0, "deleted")]);
    await saveManualRecovery("a", { artist: "Old", track: "Edit", recoveredAt: T1 });
    const json = await exportJson();
    await saveManualRecovery("a", {
      artist: "New",
      track: "Edit",
      rawTitle: "New - Edit",
      recoveredAt: T2,
    });
    await restorePlaylistBackup(parsePlaylistBackup(json));
    expect((await db.videoCatalog.get("a"))?.parsedArtist).toBe("New");
  });

  it("drops malformed recoveries and links that do not point to the archive", async () => {
    await saveItems(T1, [makeItem("a", 0), makeItem("b", 1)]);
    const backup = JSON.parse(await exportJson());
    backup.catalog[0].recovery = { source: "guess" };
    backup.catalog[1].recovery = { source: "wayback", archiveUrl: "javascript:alert(1)" };
    const { catalog } = parsePlaylistBackup(JSON.stringify(backup));
    expect(catalog[0].recovery).toBeUndefined();
    expect(catalog[1].recovery).toMatchObject({ source: "wayback", recoveredAt: T2 });
    expect(catalog[1].recovery?.archiveUrl).toBeUndefined();
  });
});

describe("import-to-diff (.json and .csv)", () => {
  async function createOldAndCurrentStates() {
    // Old browser state (T1): a, b, c, d all available with rich descriptions.
    await savePlaylistSyncResult({
      playlist: testPlaylist,
      syncedAt: T1,
      items: [
        makeItem("a", 0, {
          title: "M83 - Midnight City",
          description: "Keep me\nMultiline note A",
        }),
        makeItem("b", 1, {
          title: "Lost Band - Lost Track",
          description: "Rare tape recording\nLine 2 for B",
        }),
        makeItem("c", 2, {
          title: "Hidden Artist - Secret Track",
          description: "Private upload notes",
        }),
        makeItem("d", 3, {
          title: "Removed Artist - Removed Track",
          description: "Was removed later",
        }),
      ],
    });
    const oldSaved = (await getPlaylistWithSnapshots(testPlaylist.id))!;
    const oldDiff = diffSnapshots(oldSaved.snapshots[0], null, oldSaved.catalog);
    const oldJson = exportToBackupJson(oldSaved);
    const oldCsv = exportToCsv(oldDiff.items);

    // Fresh browser state (T2): only knows current playlist where b is deleted (stub),
    // c is private (stub), d was removed, and e was newly added.
    await Promise.all(db.tables.map((table) => table.clear()));
    await savePlaylistSyncResult({
      playlist: testPlaylist,
      syncedAt: T2,
      items: [
        makeItem("a", 0, { title: "M83 - Midnight City" }),
        makeStub("b", 1, "deleted"),
        makeStub("c", 2, "private"),
        makeItem("e", 3, { title: "Newcomer - Brand New Song" }),
      ],
    });
    const currentSaved = (await getPlaylistWithSnapshots(testPlaylist.id))!;

    return { oldJson, oldCsv, currentSaved };
  }

  it.each(["json", "csv"] as const)(
    "diffs current snapshot against imported %s export and preserves old titles & descriptions",
    async (format) => {
      const { oldJson, oldCsv, currentSaved } = await createOldAndCurrentStates();
      const imported =
        format === "json"
          ? parseImportedFile("old-backup.json", oldJson)
          : parseImportedFile("old-export.csv", oldCsv);

      const mergedCatalog = mergeComparisonCatalogs(currentSaved.catalog, imported.catalog);
      const diff = diffSnapshots(currentSaved.snapshots[0], imported.snapshot, mergedCatalog);

      expect(diff.counts).toEqual({
        all: 5,
        active: 1,
        deletedOrPrivate: 2,
        removed: 1,
        newlyAdded: 1,
      });

      const deletedItem = diff.items.find((item) => item.videoId === "b")!;
      expect(deletedItem.status).toBe("deleted_or_private");
      expect(deletedItem.newlyUnavailable).toBe(true);
      expect(deletedItem.video.rawTitle).toBe("Lost Band - Lost Track");
      expect(deletedItem.video.description).toBe("Rare tape recording\nLine 2 for B");

      const privateItem = diff.items.find((item) => item.videoId === "c")!;
      expect(privateItem.status).toBe("deleted_or_private");
      expect(privateItem.newlyUnavailable).toBe(true);
      expect(privateItem.video.rawTitle).toBe("Hidden Artist - Secret Track");

      const removedItem = diff.items.find((item) => item.videoId === "d")!;
      expect(removedItem.status).toBe("removed_from_playlist");
      expect(removedItem.video.rawTitle).toBe("Removed Artist - Removed Track");

      const addedItem = diff.items.find((item) => item.videoId === "e")!;
      expect(addedItem.status).toBe("newly_added");
      expect(addedItem.video.rawTitle).toBe("Newcomer - Brand New Song");
    }
  );

  it("rejects CSV files missing Video ID column", () => {
    expect(() => parseCsvExport("Name,Artist\nFoo,Bar\n", "bad.csv")).toThrow(
      /missing Video ID column/i
    );
  });

  it("diffSnapshots never throws even when a catalog entry is missing", () => {
    const diff = diffSnapshots(
      {
        id: 1,
        playlistId: "PL-x",
        syncedAt: T1,
        totalItems: 1,
        availableCount: 0,
        unavailableCount: 1,
        entries: [{ videoId: "missing-id", position: 0, availability: "deleted" }],
      },
      null,
      new Map()
    );
    expect(diff.items).toHaveLength(1);
    expect(diff.items[0].video.rawTitle).toBe("Deleted video");
  });
});
