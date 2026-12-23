import type ExcelJS from "exceljs";
import type { DiffTrackItem } from "./diff";
import { formatDuration } from "./format";
import { buildSearchLinks } from "./music-parser";
import { isStubTitle, type Availability, type PlaylistMetadata } from "./youtube/types";

export const UTF8_BOM = "\uFEFF";

export const SHEET_NAMES = {
  tracks: "Tracks",
  missingAndChanges: "Missing & Changes",
  summary: "Summary",
} as const;

export const TRACK_COLUMNS = [
  { header: "#", width: 7 },
  { header: "Status", width: 16 },
  { header: "Artist", width: 24 },
  { header: "Track", width: 28 },
  { header: "Raw YouTube Title", width: 38 },
  { header: "Channel", width: 24 },
  { header: "Parse Confidence", width: 16 },
  { header: "Full Description", width: 56, wrapText: true },
  { header: "Parse Source", width: 24 },
  { header: "Tags", width: 28 },
  { header: "Duration", width: 11 },
  { header: "Video ID", width: 15 },
  { header: "YouTube URL", width: 44 },
  { header: "Published At", width: 22 },
  { header: "Added to Playlist", width: 22 },
  { header: "Last Known Available", width: 22 },
  { header: "Spotify Search", width: 40 },
  { header: "Apple Music Search", width: 40 },
  { header: "YouTube Search", width: 40 },
  { header: "SoundCloud Search", width: 40 },
  { header: "Recovery Source", width: 16 },
  { header: "Recovery Notes", width: 36 },
  { header: "Archive URL", width: 56 },
] as const;

export const TRACK_HEADERS: readonly string[] = TRACK_COLUMNS.map((col) => col.header);

export type ExportScope = "All tracks" | "Filtered view";

export interface ExportOptions {
  playlist: PlaylistMetadata;
  items: DiffTrackItem[];
  currentSnapshotSyncedAt: string;
  comparedAgainstSyncedAt: string | null;
  scope: ExportScope;
  exportedAt?: string;
}

const AVAILABILITY_LABEL: Record<Availability, string> = {
  available: "Active",
  deleted: "Deleted",
  private: "Private",
  unavailable: "Unavailable",
};

export function formatTrackStatus(item: DiffTrackItem): string {
  switch (item.status) {
    case "active":
      return "Active";
    case "newly_added":
      return "Newly Added";
    case "removed_from_playlist":
      return "Removed";
    case "deleted_or_private": {
      const base = AVAILABILITY_LABEL[item.availability];
      return item.newlyUnavailable ? `Newly ${base}` : base;
    }
  }
}

export function formatExportDuration(totalSeconds: number | null): string {
  if (!totalSeconds) return "";
  return formatDuration(totalSeconds);
}

export function buildTrackRowValues(item: DiffTrackItem): (string | number)[] {
  const { video } = item;
  const unknown = isStubTitle(video.rawTitle);
  const track = video.parsedTrack ?? video.rawTitle;
  const links = unknown ? null : buildSearchLinks(video.parsedArtist, track);

  return [
    item.position + 1,
    formatTrackStatus(item),
    video.parsedArtist ?? "",
    video.parsedTrack ?? "",
    video.rawTitle,
    video.channelTitle,
    unknown ? "" : video.parseConfidence,
    video.description,
    unknown ? "" : video.parseSource,
    video.tags.join(", "),
    formatExportDuration(video.durationSeconds),
    video.videoId,
    `https://www.youtube.com/watch?v=${video.videoId}`,
    video.publishedAt ?? "",
    item.addedToPlaylistAt ?? "",
    video.lastKnownAvailableAt ?? "",
    links?.spotify ?? "",
    links?.appleMusic ?? "",
    links?.youtube ?? "",
    links?.soundcloud ?? "",
    item.recovery?.source ?? "",
    item.recovery?.notes ?? "",
    item.recovery?.archiveUrl ?? "",
  ];
}

async function loadExcelJS(): Promise<typeof ExcelJS> {
  const mod = await import("exceljs");
  return (mod.default ?? mod) as unknown as typeof ExcelJS;
}

function populateTrackSheet(sheet: ExcelJS.Worksheet, items: DiffTrackItem[]): void {
  sheet.columns = TRACK_COLUMNS.map((col) => ({
    header: col.header,
    width: col.width,
    style: {
      alignment: {
        vertical: "top",
        wrapText: "wrapText" in col ? col.wrapText : false,
      },
    },
  }));

  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: TRACK_COLUMNS.length },
  };

  styleHeaderRow(sheet.getRow(1));

  if (items.length > 0) {
    sheet.addRows(items.map(buildTrackRowValues));
  }
}

function styleHeaderRow(row: ExcelJS.Row): void {
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF18181B" },
  };
  row.alignment = { vertical: "middle", horizontal: "left" };
  row.height = 22;
}

/** Builds a 3-tab Excel workbook: Tracks, Missing & Changes, Summary. */
export async function buildXlsxWorkbook(options: ExportOptions): Promise<ExcelJS.Workbook> {
  const Excel = await loadExcelJS();
  const workbook = new Excel.Workbook();
  const exportedAt = options.exportedAt ?? new Date().toISOString();

  workbook.creator = "YouTube Playlist Saver";
  workbook.created = new Date(exportedAt);

  const tracksSheet = workbook.addWorksheet(SHEET_NAMES.tracks);
  populateTrackSheet(tracksSheet, options.items);

  const changedItems = options.items.filter((item) => item.status !== "active");
  const changesSheet = workbook.addWorksheet(SHEET_NAMES.missingAndChanges);
  populateTrackSheet(changesSheet, changedItems);

  const summarySheet = workbook.addWorksheet(SHEET_NAMES.summary);
  summarySheet.columns = [
    { header: "Field", width: 34 },
    { header: "Value", width: 56 },
  ];
  summarySheet.views = [{ state: "frozen", ySplit: 1 }];
  styleHeaderRow(summarySheet.getRow(1));

  const count = (status: DiffTrackItem["status"]) =>
    options.items.filter((item) => item.status === status).length;

  summarySheet.addRows([
    ["Playlist Title", options.playlist.title],
    ["Playlist ID", options.playlist.id],
    ["Channel", options.playlist.channelTitle],
    ["Current Snapshot Synced At", options.currentSnapshotSyncedAt],
    ["Compared Against Snapshot Synced At", options.comparedAgainstSyncedAt ?? "None"],
    ["Export Scope", options.scope],
    ["Total Rows Exported", options.items.length],
    ["Active Count", count("active")],
    ["Deleted / Private Count", count("deleted_or_private")],
    ["Removed Count", count("removed_from_playlist")],
    ["Newly Added Count", count("newly_added")],
    ["Exported At", exportedAt],
  ]);

  return workbook;
}

/** Generates a 3-tab .xlsx binary payload suitable for download or testing. */
export async function exportToXlsx(options: ExportOptions): Promise<Uint8Array> {
  const workbook = await buildXlsxWorkbook(options);
  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}

/** Strict RFC-4180 field escaping. */
export function escapeCsvField(value: string | number): string {
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/** Generates a UTF-8 with BOM RFC-4180 CSV containing the same columns as Tracks. */
export function exportToCsv(items: DiffTrackItem[]): string {
  const lines: string[] = [TRACK_HEADERS.map(escapeCsvField).join(",")];
  for (const item of items) {
    lines.push(buildTrackRowValues(item).map(escapeCsvField).join(","));
  }
  return `${UTF8_BOM}${lines.join("\r\n")}\r\n`;
}

export function makeExportFilename(
  playlistTitle: string,
  extension: "xlsx" | "csv" | "json",
  suffix = "",
  date = new Date()
): string {
  const slug =
    playlistTitle
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "playlist";
  const day = date.toISOString().slice(0, 10);
  const tail = suffix ? `-${suffix}` : "";
  return `${slug}-${day}${tail}.${extension}`;
}

export const MIME_TYPES = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv;charset=utf-8",
  json: "application/json;charset=utf-8",
} as const;

/** Triggers a browser file download from an in-memory payload. */
export function downloadBlob(data: BlobPart, filename: string, mimeType: string): void {
  const blob = new Blob([data], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
