import "fake-indexeddb/auto";
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it } from "vitest";
import { exportToBackupJson, parseCsv, parseCsvExport } from "./backup";
import {
  db,
  getPlaylistWithSnapshots,
  saveManualRecovery,
  savePlaylistSyncResult,
  saveWaybackRecovery,
} from "./db";
import { DEMO_PLAYLIST_ID, loadDemoPlaylist } from "./demo-data";
import { diffSnapshots } from "./diff";
import {
  exportToCsv,
  exportToXlsx,
  SHEET_NAMES,
  TRACK_HEADERS,
  UTF8_BOM,
} from "./export";
import { buildSearchLinks } from "./music-parser";
import { searchTracks } from "./search";
import { makeItem, makeStub, testPlaylist } from "./test-utils";

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe("exportToXlsx", () => {
  it("builds a 3-tab workbook with frozen headers, full multiline descriptions, changes tab, and accurate summary", async () => {
    await loadDemoPlaylist();
    const saved = (await getPlaylistWithSnapshots(DEMO_PLAYLIST_ID))!;
    const [current, previous] = saved.snapshots;
    const diff = diffSnapshots(current, previous, saved.catalog);

    const exportedAt = "2026-01-15T12:00:00.000Z";
    const bytes = await exportToXlsx({
      playlist: saved.playlist,
      items: diff.items,
      currentSnapshotSyncedAt: current.syncedAt,
      comparedAgainstSyncedAt: previous.syncedAt,
      scope: "All tracks",
      exportedAt,
    });

    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.byteLength).toBeGreaterThan(1000);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(bytes) as never);

    expect(workbook.worksheets.map((ws) => ws.name)).toEqual([
      SHEET_NAMES.tracks,
      SHEET_NAMES.missingAndChanges,
      SHEET_NAMES.summary,
    ]);

    const tracksSheet = workbook.getWorksheet(SHEET_NAMES.tracks)!;
    const headerRow = tracksSheet.getRow(1).values as (string | undefined)[];
    expect(headerRow.slice(1)).toEqual([...TRACK_HEADERS]);
    expect(tracksSheet.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(tracksSheet.autoFilter).toBeTruthy();
    expect(tracksSheet.rowCount).toBe(1 + diff.items.length);

    // Verify full multiline description is preserved without truncation on the deleted demo track.
    const deletedRowIndex =
      diff.items.findIndex((item) => item.video.rawTitle === "Session #42 (Unlisted Demo)") + 2;
    const deletedRow = tracksSheet.getRow(deletedRowIndex);
    const fullDescription = String(deletedRow.getCell(8).value);
    expect(fullDescription).toContain("Song: Velvet Static\nArtist: Neon Harbor");
    expect(fullDescription).toContain("velvet-cassette-master");
    expect(fullDescription).toContain("Gear: Juno-106, DR-110, borrowed Jazzmaster.");
    expect(deletedRow.getCell(2).value).toBe("Newly Deleted");
    expect(deletedRow.getCell(3).value).toBe("Neon Harbor");
    expect(deletedRow.getCell(4).value).toBe("Velvet Static");

    // Verify Missing & Changes tab contains only non-active tracks with recovery search URLs.
    const changesSheet = workbook.getWorksheet(SHEET_NAMES.missingAndChanges)!;
    expect(changesSheet.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(changesSheet.autoFilter).toBeTruthy();
    const expectedChanged = diff.items.filter((item) => item.status !== "active");
    expect(changesSheet.rowCount).toBe(1 + expectedChanged.length);

    const expectedLinks = buildSearchLinks("Neon Harbor", "Velvet Static");
    let foundVelvet = false;
    changesSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      expect(row.getCell(2).value).not.toBe("Active");
      if (row.getCell(4).value === "Velvet Static") {
        foundVelvet = true;
        expect(row.getCell(17).value).toBe(expectedLinks.spotify);
        expect(row.getCell(18).value).toBe(expectedLinks.appleMusic);
        expect(row.getCell(19).value).toBe(expectedLinks.youtube);
        expect(row.getCell(20).value).toBe(expectedLinks.soundcloud);
      }
    });
    expect(foundVelvet).toBe(true);

    // Verify Summary tab key/values.
    const summarySheet = workbook.getWorksheet(SHEET_NAMES.summary)!;
    expect(summarySheet.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    const summaryMap = new Map<string, unknown>();
    summarySheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      summaryMap.set(String(row.getCell(1).value), row.getCell(2).value);
    });

    expect(summaryMap.get("Playlist Title")).toBe(saved.playlist.title);
    expect(summaryMap.get("Playlist ID")).toBe(DEMO_PLAYLIST_ID);
    expect(summaryMap.get("Channel")).toBe("Demo Playlist");
    expect(summaryMap.get("Current Snapshot Synced At")).toBe(current.syncedAt);
    expect(summaryMap.get("Compared Against Snapshot Synced At")).toBe(previous.syncedAt);
    expect(summaryMap.get("Export Scope")).toBe("All tracks");
    expect(summaryMap.get("Total Rows Exported")).toBe(15);
    expect(summaryMap.get("Active Count")).toBe(9);
    expect(summaryMap.get("Deleted / Private Count")).toBe(3);
    expect(summaryMap.get("Removed Count")).toBe(1);
    expect(summaryMap.get("Newly Added Count")).toBe(2);
    expect(summaryMap.get("Exported At")).toBe(exportedAt);
  });
});

describe("exportToCsv", () => {
  it("starts with UTF-8 BOM, escapes RFC-4180 fields, and round-trips multiline descriptions", async () => {
    const trickyDescription = 'Line 1 with "quoted", commas,\nand Line 2\r\nLine 3';
    await savePlaylistSyncResult({
      playlist: testPlaylist,
      syncedAt: "2026-01-01T00:00:00.000Z",
      items: [
        makeItem("vid-tricky", 0, {
          title: 'Artist, "The" - Track "One"',
          description: trickyDescription,
          tags: ["indie, rock", 'synth "pop"'],
        }),
      ],
    });

    const saved = (await getPlaylistWithSnapshots(testPlaylist.id))!;
    const diff = diffSnapshots(saved.snapshots[0], null, saved.catalog);

    const csv = exportToCsv(diff.items);
    expect(csv.startsWith(UTF8_BOM)).toBe(true);
    expect(csv).toContain('""quoted""');

    const rows = parseCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual([...TRACK_HEADERS]);
    expect(rows[1][4]).toBe('Artist, "The" - Track "One"');
    expect(rows[1][7]).toBe(trickyDescription);
    expect(rows[1][11]).toBe("vid-tricky");

    const parsed = parseCsvExport(csv, "tricky.csv");
    expect(parsed.trackCount).toBe(1);
    expect(parsed.catalog.get("vid-tricky")?.description).toBe(trickyDescription);
  });
});

describe("recovered titles", () => {
  it("exports titles, sources, notes and archive URLs to .xlsx and .csv, and reads them back", async () => {
    const archiveUrl =
      "https://web.archive.org/web/20200101000000/https://www.youtube.com/watch?v=wb";
    await savePlaylistSyncResult({
      playlist: testPlaylist,
      items: [makeStub("wb", 0, "deleted"), makeStub("me", 1, "private"), makeItem("ok", 2)],
    });
    await saveWaybackRecovery("wb", { title: "Kavinsky - Nightcall", archiveUrl });
    await saveManualRecovery("me", { artist: "HOME", track: "Resonance", notes: "Sure, 100%" });

    const saved = (await getPlaylistWithSnapshots(testPlaylist.id))!;
    const { items } = diffSnapshots(saved.snapshots[0], null, saved.catalog);
    expect(items.map((item) => item.recovery?.source)).toEqual(["wayback", "manual", undefined]);

    const expected = [
      ["Kavinsky", "Nightcall", "Kavinsky - Nightcall", "wayback", "", archiveUrl],
      ["HOME", "Resonance", "HOME - Resonance", "manual", "Sure, 100%", ""],
    ];
    const columns = [
      "Artist",
      "Track",
      "Raw YouTube Title",
      "Recovery Source",
      "Recovery Notes",
      "Archive URL",
    ].map((header) => TRACK_HEADERS.indexOf(header));

    const csv = exportToCsv(items);
    const csvRows = parseCsv(csv).slice(1);
    expect(csvRows.slice(0, 2).map((row) => columns.map((col) => row[col]))).toEqual(expected);
    expect(columns.slice(3).map((col) => csvRows[2][col])).toEqual(["", "", ""]);

    const { catalog } = parseCsvExport(csv, "export.csv");
    expect(catalog.get("wb")?.recovery).toMatchObject({ source: "wayback", archiveUrl });
    expect(catalog.get("me")?.recovery).toMatchObject({ source: "manual", notes: "Sure, 100%" });
    expect(catalog.get("ok")?.recovery).toBeUndefined();

    const bytes = await exportToXlsx({
      playlist: saved.playlist,
      items,
      currentSnapshotSyncedAt: saved.snapshots[0].syncedAt,
      comparedAgainstSyncedAt: null,
      scope: "All tracks",
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(bytes) as never);
    for (const name of [SHEET_NAMES.tracks, SHEET_NAMES.missingAndChanges]) {
      const sheet = workbook.getWorksheet(name)!;
      const cells = [2, 3].map((row) =>
        columns.map((col) => String(sheet.getRow(row).getCell(col + 1).value ?? ""))
      );
      expect(cells).toEqual(expected);
    }
  });
});

describe("2,000-track scale test", () => {
  it(
    "diffs, searches, and exports 2,000 tracks to .xlsx, .csv, and .json accurately and quickly",
    async () => {
      const T1 = "2026-01-01T00:00:00.000Z";
      const T2 = "2026-02-01T00:00:00.000Z";
      const TOTAL = 2000;

      // Snapshot 1: 1,950 tracks (0..1949), including tracks that will be deleted/private/removed.
      const snap1Items = Array.from({ length: 1950 }, (_, i) =>
        makeItem(`vid-${String(i).padStart(4, "0")}`, i, {
          title: `Band ${i} - Song ${i}`,
          description: `Line 1 for track ${i}\nCatalog note: needle-${i}, "quoted"`,
          tags: ["scale-test", `batch-${i % 10}`],
        })
      );

      // Snapshot 2: 1,900 kept (25 deleted, 25 private), 50 removed (1900..1949), 50 newly added (1950..1999)
      // Total diff items = 1950 (current) + 50 (removed) = 2000!
      const snap2Items = [
        ...Array.from({ length: 1900 }, (_, i) => {
          const id = `vid-${String(i).padStart(4, "0")}`;
          if (i < 25) return makeStub(id, i, "deleted");
          if (i < 50) return makeStub(id, i, "private");
          return snap1Items[i];
        }),
        ...Array.from({ length: 50 }, (_, offset) => {
          const i = 1950 + offset;
          return makeItem(`vid-${String(i).padStart(4, "0")}`, 1900 + offset, {
            title: `New Artist ${i} - Fresh Track ${i}`,
            description: `Newly added track ${i}\nLine 2`,
          });
        }),
      ];

      await savePlaylistSyncResult({ playlist: testPlaylist, items: snap1Items, syncedAt: T1 });
      await savePlaylistSyncResult({ playlist: testPlaylist, items: snap2Items, syncedAt: T2 });

      const saved = (await getPlaylistWithSnapshots(testPlaylist.id))!;
      expect(saved.catalog.size).toBe(TOTAL);

      const start = performance.now();
      const diff = diffSnapshots(saved.snapshots[0], saved.snapshots[1], saved.catalog);
      expect(diff.counts).toEqual({
        all: 2000,
        active: 1850,
        deletedOrPrivate: 50,
        removed: 50,
        newlyAdded: 50,
      });

      const foundDeleted = searchTracks(diff.items, "needle-10,");
      expect(foundDeleted).toHaveLength(1);
      expect(foundDeleted[0].item.status).toBe("deleted_or_private");
      expect(foundDeleted[0].item.video.rawTitle).toBe("Band 10 - Song 10");

      const csv = exportToCsv(diff.items);
      const csvRows = parseCsv(csv);
      expect(csvRows).toHaveLength(1 + TOTAL);

      const json = exportToBackupJson(saved);
      expect(JSON.parse(json).catalog).toHaveLength(TOTAL);

      const xlsxBytes = await exportToXlsx({
        playlist: saved.playlist,
        items: diff.items,
        currentSnapshotSyncedAt: saved.snapshots[0].syncedAt,
        comparedAgainstSyncedAt: saved.snapshots[1].syncedAt,
        scope: "All tracks",
      });
      const elapsedMs = performance.now() - start;

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(Buffer.from(xlsxBytes) as never);
      expect(wb.getWorksheet(SHEET_NAMES.tracks)!.rowCount).toBe(1 + TOTAL);
      expect(wb.getWorksheet(SHEET_NAMES.missingAndChanges)!.rowCount).toBe(1 + 150);
      expect(elapsedMs).toBeLessThan(15_000);
    },
    20_000
  );
});
