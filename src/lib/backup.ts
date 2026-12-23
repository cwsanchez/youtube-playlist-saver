import {
  bulkPutCatalogChunked,
  db,
  keepManualEdits,
  loadCatalog,
  type CatalogVideo,
  type PlaylistRecord,
  type PlaylistWithSnapshots,
  type RecoveryMetadata,
  type Snapshot,
  type SnapshotEntry,
} from "./db";
import { parseMusic, type ParseConfidence, type ParseSource } from "./music-parser";
import { isStubTitle, type Availability } from "./youtube/types";

export const BACKUP_APP_ID = "youtube-playlist-saver" as const;
export const BACKUP_SCHEMA_VERSION = 1 as const;

export interface PlaylistBackupFile {
  app: typeof BACKUP_APP_ID;
  version: typeof BACKUP_SCHEMA_VERSION;
  exportedAt: string;
  playlist: PlaylistRecord;
  snapshots: Snapshot[];
  catalog: CatalogVideo[];
}

export interface ImportedComparison {
  sourceType: "json" | "csv";
  fileName: string;
  syncedAt: string | null;
  trackCount: number;
  snapshot: Snapshot;
  catalog: Map<string, CatalogVideo>;
  /** Present when imported from a .json backup so the user can also restore it into IndexedDB. */
  backup?: PlaylistBackupFile;
}

const VALID_AVAILABILITIES = new Set<Availability>([
  "available",
  "deleted",
  "private",
  "unavailable",
]);

const VALID_CONFIDENCES = new Set<ParseConfidence>(["high", "medium", "low"]);

const VALID_PARSE_SOURCES = new Set<ParseSource>([
  "topic-channel",
  "description-auto-generated",
  "description-credits",
  "title-separator",
  "title-fallback",
  "manual",
]);

// --- JSON Backup Export ------------------------------------------------------

export function buildPlaylistBackup(
  data: PlaylistWithSnapshots,
  exportedAt = new Date().toISOString()
): PlaylistBackupFile {
  return {
    app: BACKUP_APP_ID,
    version: BACKUP_SCHEMA_VERSION,
    exportedAt,
    playlist: data.playlist,
    snapshots: data.snapshots,
    catalog: [...data.catalog.values()],
  };
}

export function exportToBackupJson(
  data: PlaylistWithSnapshots,
  exportedAt = new Date().toISOString()
): string {
  return JSON.stringify(buildPlaylistBackup(data, exportedAt), null, 2);
}

// --- JSON Backup Validation & Parsing ---------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Undefined for entries without a recovery, including every backup made before they existed. */
function parseRecovery(value: unknown, fallbackDate: string): RecoveryMetadata | undefined {
  if (!isRecord(value) || (value.source !== "wayback" && value.source !== "manual")) {
    return undefined;
  }
  const archiveUrl = asString(value.archiveUrl);
  return {
    source: value.source,
    recoveredAt: asString(value.recoveredAt, fallbackDate),
    // Rendered as a link, so a crafted file must not be able to point it anywhere else.
    archiveUrl: archiveUrl.startsWith("https://web.archive.org/") ? archiveUrl : undefined,
    notes: asString(value.notes) || undefined,
    originalRawTitle: asString(value.originalRawTitle) || undefined,
  };
}

export function parsePlaylistBackup(text: string): PlaylistBackupFile {
  const cleaned = text.replace(/^\uFEFF/, "");
  let raw: unknown;
  try {
    raw = JSON.parse(cleaned);
  } catch {
    throw new Error("Invalid JSON file: could not parse backup.");
  }

  if (!isRecord(raw)) {
    throw new Error("Invalid backup file: expected a JSON object.");
  }

  if (raw.app !== BACKUP_APP_ID) {
    throw new Error("Invalid backup file: not a YouTube Playlist Saver backup.");
  }

  if (raw.version !== BACKUP_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported backup version (${String(raw.version)}). Expected version ${BACKUP_SCHEMA_VERSION}.`
    );
  }

  if (!isRecord(raw.playlist) || typeof raw.playlist.id !== "string" || !raw.playlist.id.trim()) {
    throw new Error("Invalid backup file: missing playlist metadata.");
  }
  const playlistId = raw.playlist.id;

  if (!Array.isArray(raw.snapshots) || raw.snapshots.length === 0) {
    throw new Error("Invalid backup file: expected at least one snapshot.");
  }

  if (!Array.isArray(raw.catalog)) {
    throw new Error("Invalid backup file: missing video catalog array.");
  }

  const exportedAt = asString(raw.exportedAt, new Date().toISOString());

  const snapshots: Snapshot[] = raw.snapshots.map((snap, snapIndex) => {
    if (!isRecord(snap) || typeof snap.syncedAt !== "string" || !Array.isArray(snap.entries)) {
      throw new Error(`Invalid backup file: malformed snapshot at index ${snapIndex}.`);
    }

    const entries: SnapshotEntry[] = snap.entries.map((entry, entryIndex) => {
      if (
        !isRecord(entry) ||
        typeof entry.videoId !== "string" ||
        !entry.videoId ||
        typeof entry.position !== "number" ||
        !VALID_AVAILABILITIES.has(entry.availability as Availability)
      ) {
        throw new Error(
          `Invalid backup file: malformed entry at snapshot ${snapIndex}, item ${entryIndex}.`
        );
      }
      return {
        position: entry.position,
        videoId: entry.videoId,
        availability: entry.availability as Availability,
        addedToPlaylistAt: asNullableString(entry.addedToPlaylistAt),
        stubTitle: asNullableString(entry.stubTitle),
      };
    });

    const availableCount = entries.filter((e) => e.availability === "available").length;
    return {
      id: typeof snap.id === "number" ? snap.id : snapIndex + 1,
      playlistId: asString(snap.playlistId, playlistId),
      syncedAt: snap.syncedAt,
      totalItems: entries.length,
      availableCount,
      unavailableCount: entries.length - availableCount,
      entries,
    };
  });

  const catalog: CatalogVideo[] = raw.catalog.map((video, index) => {
    if (!isRecord(video) || typeof video.videoId !== "string" || !video.videoId) {
      throw new Error(`Invalid backup file: malformed catalog entry at index ${index}.`);
    }
    const rawTitle = asString(video.rawTitle);
    const parseConfidence = VALID_CONFIDENCES.has(video.parseConfidence as ParseConfidence)
      ? (video.parseConfidence as ParseConfidence)
      : "low";
    const parseSource = VALID_PARSE_SOURCES.has(video.parseSource as ParseSource)
      ? (video.parseSource as ParseSource)
      : "title-fallback";

    return {
      videoId: video.videoId,
      rawTitle,
      description: asString(video.description),
      channelTitle: asString(video.channelTitle),
      channelId: asString(video.channelId),
      tags: Array.isArray(video.tags)
        ? video.tags.filter((t): t is string => typeof t === "string")
        : [],
      durationSeconds: asNullableNumber(video.durationSeconds),
      durationIso: asNullableString(video.durationIso),
      publishedAt: asNullableString(video.publishedAt),
      thumbnailUrl: asNullableString(video.thumbnailUrl),
      viewCount: asNullableNumber(video.viewCount),
      likeCount: asNullableNumber(video.likeCount),
      parsedArtist: asNullableString(video.parsedArtist),
      parsedTrack: asNullableString(video.parsedTrack),
      parseConfidence,
      parseSource,
      firstSeenAt: asString(video.firstSeenAt, exportedAt),
      lastSeenAt: asString(video.lastSeenAt, exportedAt),
      lastKnownAvailableAt: asNullableString(video.lastKnownAvailableAt),
      recovery: parseRecovery(video.recovery, exportedAt),
      ...(video.recoveryStatus === "none" && {
        recoveryStatus: "none",
        recoveryCheckedAt: asString(video.recoveryCheckedAt, exportedAt),
      }),
    };
  });

  const latestSyncedAt = snapshots.reduce(
    (latest, snap) => (snap.syncedAt > latest ? snap.syncedAt : latest),
    asString(raw.playlist.lastSyncedAt, snapshots[0].syncedAt)
  );

  const playlist: PlaylistRecord = {
    id: raw.playlist.id,
    title: asString(raw.playlist.title, "Untitled Playlist"),
    description: asString(raw.playlist.description),
    channelTitle: asString(raw.playlist.channelTitle),
    thumbnailUrl: asNullableString(raw.playlist.thumbnailUrl),
    itemCount: asNullableNumber(raw.playlist.itemCount) ?? snapshots[0].totalItems,
    lastSyncedAt: latestSyncedAt,
    snapshotCount: snapshots.length,
  };

  return {
    app: BACKUP_APP_ID,
    version: BACKUP_SCHEMA_VERSION,
    exportedAt,
    playlist,
    snapshots,
    catalog,
  };
}

// --- Catalog Merging (never clobber good metadata with stubs) ----------------

function minIso(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return a <= b ? a : b;
}

function maxIso(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}

function maxNullableIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}

/** Recovered titles rank below anything YouTube itself reported. */
function metadataFreshness(video: CatalogVideo): string {
  return video.lastKnownAvailableAt ?? (video.recovery ? "" : video.lastSeenAt);
}

/**
 * Merges two catalog entries for the same videoId without ever letting a stub
 * overwrite real metadata or letting an older backup clobber newer metadata.
 * The latest manual edit on either side wins over both.
 */
export function mergeCatalogRecords(
  existing: CatalogVideo | undefined,
  incoming: CatalogVideo
): CatalogVideo {
  if (!existing) return incoming;

  const merged = mergeMetadata(existing, incoming);
  const [edited] = [existing, incoming]
    .filter((video) => video.recovery?.source === "manual")
    .sort((a, b) => b.recovery!.recoveredAt.localeCompare(a.recovery!.recoveredAt));
  return edited ? keepManualEdits(edited, merged) : merged;
}

function mergeMetadata(existing: CatalogVideo, incoming: CatalogVideo): CatalogVideo {
  const existingGood = !isStubTitle(existing.rawTitle);
  const incomingGood = !isStubTitle(incoming.rawTitle);

  const firstSeenAt = minIso(existing.firstSeenAt, incoming.firstSeenAt);
  const lastSeenAt = maxIso(existing.lastSeenAt, incoming.lastSeenAt);
  const lastKnownAvailableAt = maxNullableIso(
    existing.lastKnownAvailableAt,
    incoming.lastKnownAvailableAt
  );

  if (existingGood && !incomingGood) {
    return { ...existing, firstSeenAt, lastSeenAt, lastKnownAvailableAt };
  }

  if (!existingGood && incomingGood) {
    return { ...incoming, firstSeenAt, lastSeenAt, lastKnownAvailableAt };
  }

  const preferIncoming = metadataFreshness(incoming) > metadataFreshness(existing);
  const primary = preferIncoming ? incoming : existing;
  const secondary = preferIncoming ? existing : incoming;

  return {
    ...primary,
    description: primary.description || secondary.description,
    channelTitle: primary.channelTitle || secondary.channelTitle,
    channelId: primary.channelId || secondary.channelId,
    tags: primary.tags.length > 0 ? primary.tags : secondary.tags,
    durationSeconds: primary.durationSeconds ?? secondary.durationSeconds,
    durationIso: primary.durationIso ?? secondary.durationIso,
    publishedAt: primary.publishedAt ?? secondary.publishedAt,
    thumbnailUrl: primary.thumbnailUrl ?? secondary.thumbnailUrl,
    viewCount: primary.viewCount ?? secondary.viewCount,
    likeCount: primary.likeCount ?? secondary.likeCount,
    parsedArtist: primary.parsedArtist ?? secondary.parsedArtist,
    parsedTrack: primary.parsedTrack ?? secondary.parsedTrack,
    recoveryStatus: primary.recoveryStatus ?? secondary.recoveryStatus,
    recoveryCheckedAt: primary.recoveryCheckedAt ?? secondary.recoveryCheckedAt,
    firstSeenAt,
    lastSeenAt,
    lastKnownAvailableAt,
  };
}

/** Merges current and imported catalogs so deleted tracks keep last-known good metadata from either side. */
export function mergeComparisonCatalogs(
  currentCatalog: Map<string, CatalogVideo>,
  importedCatalog: Map<string, CatalogVideo>
): Map<string, CatalogVideo> {
  const merged = new Map<string, CatalogVideo>(currentCatalog);
  for (const [videoId, incoming] of importedCatalog) {
    merged.set(videoId, mergeCatalogRecords(merged.get(videoId), incoming));
  }
  return merged;
}

// --- Restore Backup into IndexedDB ------------------------------------------

export function restorePlaylistBackup(backup: PlaylistBackupFile): Promise<PlaylistRecord> {
  return db.transaction("rw", db.playlists, db.videoCatalog, db.snapshots, async () => {
    const existingCatalog = await loadCatalog(backup.catalog.map((v) => v.videoId));
    const mergedCatalog = backup.catalog.map((incoming) =>
      mergeCatalogRecords(existingCatalog.get(incoming.videoId), incoming)
    );
    await bulkPutCatalogChunked(mergedCatalog);

    const existingSnapshots = await db.snapshots
      .where({ playlistId: backup.playlist.id })
      .toArray();
    const existingKeys = new Set(
      existingSnapshots.map((s) => `${s.syncedAt}::${s.totalItems}`)
    );

    const toInsert = backup.snapshots.filter(
      (s) => !existingKeys.has(`${s.syncedAt}::${s.totalItems}`)
    );

    for (const snap of toInsert) {
      await db.snapshots.add({
        playlistId: backup.playlist.id,
        syncedAt: snap.syncedAt,
        totalItems: snap.totalItems,
        availableCount: snap.availableCount,
        unavailableCount: snap.unavailableCount,
        entries: snap.entries,
      });
    }

    const allSnapshots = await db.snapshots.where({ playlistId: backup.playlist.id }).toArray();
    const latestSyncedAt = allSnapshots.reduce(
      (latest, snap) => (snap.syncedAt > latest ? snap.syncedAt : latest),
      backup.playlist.lastSyncedAt
    );

    const existingPlaylist = await db.playlists.get(backup.playlist.id);
    const playlistRecord: PlaylistRecord = {
      ...(existingPlaylist ?? backup.playlist),
      ...backup.playlist,
      lastSyncedAt: latestSyncedAt,
      snapshotCount: allSnapshots.length,
    };

    await db.playlists.put(playlistRecord);
    return playlistRecord;
  });
}

// --- RFC-4180 CSV Parser & Import-to-Diff ------------------------------------

/**
 * Parses RFC-4180 CSV text, preserving quoted multiline fields and escaped "" quotes.
 * Strips an optional leading UTF-8 BOM.
 */
export function parseCsv(text: string): string[][] {
  const input = text.replace(/^\uFEFF/, "");
  if (input.length === 0) return [];

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (field.length === 0) {
        inQuotes = true;
      } else {
        field += ch;
      }
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
      if (input[i + 1] === "\n") i += 1;
    } else if (ch === "\n") {
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new Error("Invalid CSV file: unclosed quoted field.");
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

function parseFormattedDuration(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "–" || trimmed === "-") return null;
  const parts = trimmed.split(":").map((part) => Number(part));
  if (parts.some((n) => !Number.isInteger(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function extractVideoIdFromUrl(url: string): string {
  const match = url.match(/[?&]v=([A-Za-z0-9_-]{6,})/);
  return match?.[1] ?? "";
}

function availabilityFromStatusLabel(status: string): Availability {
  const lower = status.toLowerCase();
  if (lower.includes("deleted")) return "deleted";
  if (lower.includes("private")) return "private";
  if (lower.includes("unavailable")) return "unavailable";
  return "available";
}

function normalizeHeader(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Parses a previously exported YouTube Playlist Saver .csv file into a synthetic snapshot + catalog. */
export function parseCsvExport(csvText: string, fileName: string): ImportedComparison {
  const rows = parseCsv(csvText);
  if (rows.length === 0) {
    throw new Error("CSV file is empty.");
  }

  const headerIndex = new Map<string, number>();
  rows[0].forEach((header, idx) => {
    headerIndex.set(normalizeHeader(header), idx);
  });

  const col = (...names: string[]): number => {
    for (const name of names) {
      const idx = headerIndex.get(name);
      if (idx !== undefined) return idx;
    }
    return -1;
  };

  const videoIdCol = col("video id", "videoid");
  const youtubeUrlCol = col("youtube url", "url");
  if (videoIdCol === -1 && youtubeUrlCol === -1) {
    throw new Error(
      "This CSV does not look like a YouTube Playlist Saver export (missing Video ID column)."
    );
  }

  const posCol = col("#", "position");
  const statusCol = col("status");
  const artistCol = col("artist", "parsed artist");
  const trackCol = col("track", "parsed track");
  const rawTitleCol = col("raw youtube title", "title", "raw title");
  const channelCol = col("channel", "channel title");
  const confidenceCol = col("parse confidence");
  const descriptionCol = col("full description", "description");
  const sourceCol = col("parse source");
  const tagsCol = col("tags");
  const durationCol = col("duration");
  const publishedCol = col("published at", "published");
  const addedCol = col("added to playlist", "added to playlist at");
  const lastKnownCol = col("last known available", "last seen available");
  const recoverySourceCol = col("recovery source");
  const recoveryNotesCol = col("recovery notes");
  const archiveUrlCol = col("archive url");

  const cell = (row: string[], idx: number): string => (idx >= 0 ? (row[idx] ?? "") : "");

  const entries: SnapshotEntry[] = [];
  const catalog = new Map<string, CatalogVideo>();
  let latestTimestamp = "";

  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    if (row.every((value) => value.trim() === "")) continue;

    const videoId = (
      cell(row, videoIdCol).trim() || extractVideoIdFromUrl(cell(row, youtubeUrlCol).trim())
    ).trim();
    if (!videoId) continue;

    const statusLabel = cell(row, statusCol).trim();
    const isRemoved = statusLabel.toLowerCase() === "removed";
    const availability = isRemoved ? "available" : availabilityFromStatusLabel(statusLabel);

    const parsedPos = Number.parseInt(cell(row, posCol).trim(), 10);
    const position = Number.isFinite(parsedPos) && parsedPos > 0 ? parsedPos - 1 : entries.length;

    const artistVal = cell(row, artistCol).trim() || null;
    const trackVal = cell(row, trackCol).trim() || null;
    const channelTitle = cell(row, channelCol).trim();
    const description = cell(row, descriptionCol);
    let rawTitle = cell(row, rawTitleCol).trim();
    if (!rawTitle) {
      rawTitle =
        artistVal && trackVal
          ? `${artistVal} - ${trackVal}`
          : trackVal ??
            (availability === "deleted"
              ? "Deleted video"
              : availability === "private"
                ? "Private video"
                : "");
    }

    const tagsRaw = cell(row, tagsCol).trim();
    const tags = tagsRaw
      ? tagsRaw
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
      : [];
    const durationSeconds = parseFormattedDuration(cell(row, durationCol));
    const publishedAt = cell(row, publishedCol).trim() || null;
    const addedToPlaylistAt = cell(row, addedCol).trim() || null;
    const lastKnownAvailableAt = cell(row, lastKnownCol).trim() || null;

    if (lastKnownAvailableAt && lastKnownAvailableAt > latestTimestamp) {
      latestTimestamp = lastKnownAvailableAt;
    } else if (!latestTimestamp && addedToPlaylistAt) {
      latestTimestamp = addedToPlaylistAt;
    }

    const stub = isStubTitle(rawTitle);
    const fallbackParsed =
      !stub && !artistVal && !trackVal
        ? parseMusic({ title: rawTitle, description, channelTitle, tags })
        : null;

    const rawConfidence = cell(row, confidenceCol).trim().toLowerCase() as ParseConfidence;
    const rawSource = cell(row, sourceCol).trim().toLowerCase() as ParseSource;

    const seenAt = lastKnownAvailableAt ?? addedToPlaylistAt ?? "";
    const catalogVideo: CatalogVideo = {
      videoId,
      rawTitle,
      description,
      channelTitle,
      channelId: "",
      tags,
      durationSeconds,
      durationIso: null,
      publishedAt,
      thumbnailUrl: null,
      viewCount: null,
      likeCount: null,
      parsedArtist: stub ? null : (artistVal ?? fallbackParsed?.artist ?? null),
      parsedTrack: stub ? null : (trackVal ?? fallbackParsed?.track ?? null),
      parseConfidence: VALID_CONFIDENCES.has(rawConfidence)
        ? rawConfidence
        : (fallbackParsed?.confidence ?? "low"),
      parseSource: VALID_PARSE_SOURCES.has(rawSource)
        ? rawSource
        : (fallbackParsed?.source ?? "title-fallback"),
      firstSeenAt: seenAt,
      lastSeenAt: seenAt,
      lastKnownAvailableAt: lastKnownAvailableAt ?? (availability === "available" ? seenAt || null : null),
      recovery: parseRecovery(
        {
          source: cell(row, recoverySourceCol).trim(),
          notes: cell(row, recoveryNotesCol).trim(),
          archiveUrl: cell(row, archiveUrlCol).trim(),
        },
        seenAt
      ),
    };

    catalog.set(videoId, mergeCatalogRecords(catalog.get(videoId), catalogVideo));

    // Rows labeled "Removed" in a previous diff export were not in that exported snapshot.
    if (!isRemoved) {
      entries.push({
        position,
        videoId,
        availability,
        addedToPlaylistAt,
        stubTitle: availability === "available" ? null : rawTitle,
      });
    }
  }

  if (entries.length === 0 && catalog.size === 0) {
    throw new Error("CSV file contains no track rows.");
  }

  const availableCount = entries.filter((e) => e.availability === "available").length;
  const syncedAt = latestTimestamp || null;

  const snapshot: Snapshot = {
    id: -1,
    playlistId: "imported-csv",
    syncedAt: syncedAt ?? new Date().toISOString(),
    totalItems: entries.length,
    availableCount,
    unavailableCount: entries.length - availableCount,
    entries,
  };

  return {
    sourceType: "csv",
    fileName,
    syncedAt,
    trackCount: entries.length,
    snapshot,
    catalog,
  };
}

// --- Unified File Import (JSON or CSV) ---------------------------------------

export function parseImportedFile(fileName: string, text: string): ImportedComparison {
  const lower = fileName.toLowerCase();
  const trimmed = text.replace(/^\uFEFF/, "").trimStart();

  if (lower.endsWith(".json") || (!lower.endsWith(".csv") && trimmed.startsWith("{"))) {
    const backup = parsePlaylistBackup(text);
    const newestSnapshot = [...backup.snapshots].sort((a, b) =>
      b.syncedAt.localeCompare(a.syncedAt)
    )[0];
    const catalog = new Map(backup.catalog.map((video) => [video.videoId, video]));
    return {
      sourceType: "json",
      fileName,
      syncedAt: newestSnapshot.syncedAt,
      trackCount: newestSnapshot.entries.length,
      snapshot: newestSnapshot,
      catalog,
      backup,
    };
  }

  if (lower.endsWith(".csv")) {
    return parseCsvExport(text, fileName);
  }

  throw new Error("Unsupported file type. Please choose a .json backup or .csv export.");
}
