import Dexie, { type EntityTable } from "dexie";
import { parseMusic, type ParseConfidence, type ParseSource } from "./music-parser";
import {
  isStubTitle,
  type Availability,
  type PlaylistMetadata,
  type SyncedPageItem,
} from "./youtube/types";

export interface PlaylistRecord extends PlaylistMetadata {
  lastSyncedAt: string;
  snapshotCount: number;
}

/** Where a title came from when YouTube no longer provides it, or the user changed it. */
export interface RecoveryMetadata {
  source: "wayback" | "manual";
  recoveredAt: string;
  archiveUrl?: string;
  notes?: string;
  /** YouTube's title before the recovery or edit, usually "Deleted video". */
  originalRawTitle?: string;
}

/** Last-known-good metadata for a video, kept after YouTube drops it. */
export interface CatalogVideo {
  videoId: string;
  rawTitle: string;
  description: string;
  channelTitle: string;
  channelId: string;
  tags: string[];
  durationSeconds: number | null;
  durationIso: string | null;
  publishedAt: string | null;
  thumbnailUrl: string | null;
  viewCount: number | null;
  likeCount: number | null;
  parsedArtist: string | null;
  parsedTrack: string | null;
  parseConfidence: ParseConfidence;
  parseSource: ParseSource;
  firstSeenAt: string;
  lastSeenAt: string;
  lastKnownAvailableAt: string | null;
  recovery?: RecoveryMetadata;
  /** "none" when the Wayback Machine has no usable title, so it is not asked again. */
  recoveryStatus?: "none";
  recoveryCheckedAt?: string;
}

export interface SnapshotEntry {
  position: number;
  videoId: string;
  availability: Availability;
  addedToPlaylistAt?: string | null;
  /** YouTube's placeholder title, recorded only when the video was not available. */
  stubTitle?: string | null;
}

export interface Snapshot {
  id: number;
  playlistId: string;
  syncedAt: string;
  totalItems: number;
  availableCount: number;
  unavailableCount: number;
  entries: SnapshotEntry[];
}

export interface PlaylistWithStats extends PlaylistRecord {
  totalItems: number;
  availableCount: number;
  unavailableCount: number;
}

export interface PlaylistWithSnapshots {
  playlist: PlaylistRecord;
  /** Newest first. */
  snapshots: Snapshot[];
  /** Every video that appears in any of the snapshots. */
  catalog: Map<string, CatalogVideo>;
}

export const db = new Dexie("youtube-playlist-saver") as Dexie & {
  playlists: EntityTable<PlaylistRecord, "id">;
  videoCatalog: EntityTable<CatalogVideo, "videoId">;
  snapshots: EntityTable<Snapshot, "id">;
};

db.version(1).stores({
  playlists: "&id, title, lastSyncedAt",
  videoCatalog: "&videoId, parsedArtist, parsedTrack, lastSeenAt",
  snapshots: "++id, playlistId, syncedAt, [playlistId+syncedAt]",
});

export interface PlaylistSyncResult {
  playlist: PlaylistMetadata;
  items: SyncedPageItem[];
  /** ISO timestamp; defaults to now. */
  syncedAt?: string;
}

export const CATALOG_BATCH_SIZE = 500;

/** Stores one completed sync atomically and returns the new snapshot's ID. */
export function savePlaylistSyncResult({
  playlist,
  items,
  syncedAt = new Date().toISOString(),
}: PlaylistSyncResult): Promise<number> {
  return db.transaction("rw", db.playlists, db.videoCatalog, db.snapshots, async () => {
    const known = await loadCatalog(items.map((item) => item.videoId));
    await bulkPutCatalogChunked(
      items.map((item) => mergeCatalogVideo(known.get(item.videoId), item, syncedAt))
    );

    const availableCount = items.filter((item) => item.availability === "available").length;
    const snapshotId = await db.snapshots.add({
      playlistId: playlist.id,
      syncedAt,
      totalItems: items.length,
      availableCount,
      unavailableCount: items.length - availableCount,
      entries: items.map(toSnapshotEntry),
    });

    await db.playlists.put({
      ...playlist,
      lastSyncedAt: syncedAt,
      snapshotCount: await db.snapshots.where({ playlistId: playlist.id }).count(),
    });
    return snapshotId;
  });
}

/** Writes catalog entries in fixed-size batches to stay smooth at 2,000+ videos. */
export async function bulkPutCatalogChunked(
  videos: CatalogVideo[],
  batchSize = CATALOG_BATCH_SIZE
): Promise<void> {
  for (let i = 0; i < videos.length; i += batchSize) {
    await db.videoCatalog.bulkPut(videos.slice(i, i + batchSize));
  }
}

function toSnapshotEntry(item: SyncedPageItem): SnapshotEntry {
  return {
    position: item.position,
    videoId: item.videoId,
    availability: item.availability,
    addedToPlaylistAt: item.addedToPlaylistAt,
    stubTitle: item.availability === "available" ? null : item.title,
  };
}

/**
 * The rule this app exists for: once a video has a catalog entry, only a sync
 * that can still see the video may change its metadata. Manual edits outlast even that.
 */
function mergeCatalogVideo(
  known: CatalogVideo | undefined,
  item: SyncedPageItem,
  syncedAt: string
): CatalogVideo {
  const available = item.availability === "available";
  if (known && !available) return { ...known, lastSeenAt: syncedAt };

  const parsed = parseMusic(item);
  const isStub = isStubTitle(item.title);
  const fresh: CatalogVideo = {
    videoId: item.videoId,
    rawTitle: item.title,
    description: item.description,
    channelTitle: item.channelTitle,
    channelId: item.channelId,
    tags: item.tags,
    durationSeconds: item.durationSeconds,
    durationIso: item.durationIso,
    publishedAt: item.publishedAt,
    thumbnailUrl: item.thumbnailUrl,
    viewCount: item.viewCount,
    likeCount: item.likeCount,
    parsedArtist: isStub ? null : parsed.artist,
    parsedTrack: isStub ? null : parsed.track,
    parseConfidence: parsed.confidence,
    parseSource: parsed.source,
    firstSeenAt: known?.firstSeenAt ?? syncedAt,
    lastSeenAt: syncedAt,
    lastKnownAvailableAt: available ? syncedAt : null,
  };
  return known?.recovery?.source === "manual" ? keepManualEdits(known, fresh) : fresh;
}

/** Applies the user's edits in `edited` on top of other metadata for the same video. */
export function keepManualEdits(edited: CatalogVideo, fresh: CatalogVideo): CatalogVideo {
  const titleEdited =
    !isStubTitle(edited.rawTitle) && edited.rawTitle !== edited.recovery?.originalRawTitle;
  const result: CatalogVideo = {
    ...fresh,
    rawTitle: titleEdited ? edited.rawTitle : fresh.rawTitle,
    recovery: edited.recovery && {
      ...edited.recovery,
      // Follow YouTube's title, so an unedited one never looks edited.
      ...(!titleEdited && { originalRawTitle: fresh.rawTitle }),
    },
  };
  // A notes-only edit names neither, so it has nothing to override.
  if (edited.parsedArtist === null && edited.parsedTrack === null) return result;
  return {
    ...result,
    parsedArtist: edited.parsedArtist,
    parsedTrack: edited.parsedTrack ?? fresh.parsedTrack,
    parseConfidence: edited.parseConfidence,
    parseSource: edited.parseSource,
  };
}

/** A catalog entry for a video nothing is known about. */
export function unknownCatalogVideo(
  videoId: string,
  rawTitle: string,
  seenAt: string
): CatalogVideo {
  return {
    videoId,
    rawTitle,
    description: "",
    channelTitle: "",
    channelId: "",
    tags: [],
    durationSeconds: null,
    durationIso: null,
    publishedAt: null,
    thumbnailUrl: null,
    viewCount: null,
    likeCount: null,
    parsedArtist: null,
    parsedTrack: null,
    parseConfidence: "low",
    parseSource: "title-fallback",
    firstSeenAt: seenAt,
    lastSeenAt: seenAt,
    lastKnownAvailableAt: null,
  };
}

export interface WaybackRecovery {
  title: string;
  channelTitle?: string;
  archiveUrl?: string;
  /** ISO timestamp; defaults to now. */
  recoveredAt?: string;
}

/** Fills in a missing title. A real title, from YouTube or the user, is left alone. */
export function saveWaybackRecovery(
  videoId: string,
  { title, channelTitle, archiveUrl, recoveredAt = new Date().toISOString() }: WaybackRecovery
): Promise<void> {
  return db.transaction("rw", db.videoCatalog, async () => {
    const known =
      (await db.videoCatalog.get(videoId)) ?? unknownCatalogVideo(videoId, "", recoveredAt);
    if (!isStubTitle(known.rawTitle) && known.recovery?.source !== "wayback") return;

    const channel = channelTitle || known.channelTitle;
    const parsed = parseMusic({ title, channelTitle: channel });
    await db.videoCatalog.put({
      ...known,
      rawTitle: title,
      channelTitle: channel,
      parsedArtist: parsed.artist,
      parsedTrack: parsed.track,
      parseConfidence: parsed.confidence,
      parseSource: parsed.source,
      recovery: {
        source: "wayback",
        recoveredAt,
        archiveUrl,
        notes: known.recovery?.notes,
        originalRawTitle: known.recovery?.originalRawTitle ?? known.rawTitle,
      },
    });
  });
}

/** Remembers that the Wayback Machine has no usable title for a video. */
export function saveWaybackMiss(
  videoId: string,
  checkedAt = new Date().toISOString()
): Promise<void> {
  return db.transaction("rw", db.videoCatalog, async () => {
    const known =
      (await db.videoCatalog.get(videoId)) ??
      unknownCatalogVideo(videoId, "Unavailable video", checkedAt);
    if (!isStubTitle(known.rawTitle)) return;
    await db.videoCatalog.put({ ...known, recoveryStatus: "none", recoveryCheckedAt: checkedAt });
  });
}

export interface ManualRecovery {
  artist: string;
  track: string;
  rawTitle?: string;
  channelTitle?: string;
  notes?: string;
  /** ISO timestamp; defaults to now. */
  recoveredAt?: string;
}

/** Saves the user's own artist, track, title and notes for a video. */
export function saveManualRecovery(
  videoId: string,
  { recoveredAt = new Date().toISOString(), ...edit }: ManualRecovery
): Promise<void> {
  return db.transaction("rw", db.videoCatalog, async () => {
    const known =
      (await db.videoCatalog.get(videoId)) ?? unknownCatalogVideo(videoId, "", recoveredAt);
    const channelTitle = edit.channelTitle?.trim() || known.channelTitle;
    let artist = edit.artist.trim() || null;
    let track = edit.track.trim() || null;

    // A track name is enough to replace a stub title; an artist alone is not.
    let rawTitle = edit.rawTitle?.trim() ?? "";
    if (isStubTitle(rawTitle)) rawTitle = known.rawTitle;
    if (isStubTitle(rawTitle) && track) rawTitle = artist ? `${artist} - ${track}` : track;

    if (!artist && !track && !isStubTitle(rawTitle)) {
      ({ artist, track } = parseMusic({ title: rawTitle, channelTitle }));
    }

    await db.videoCatalog.put({
      ...known,
      rawTitle,
      channelTitle,
      parsedArtist: artist,
      parsedTrack: track,
      parseConfidence: "high",
      parseSource: "manual",
      recovery: {
        source: "manual",
        recoveredAt,
        archiveUrl: known.recovery?.archiveUrl,
        notes: edit.notes?.trim() || undefined,
        originalRawTitle: known.recovery?.originalRawTitle ?? known.rawTitle,
      },
    });
  });
}

export async function loadCatalog(videoIds: string[]): Promise<Map<string, CatalogVideo>> {
  const uniqueIds = [...new Set(videoIds)];
  const map = new Map<string, CatalogVideo>();
  for (let i = 0; i < uniqueIds.length; i += CATALOG_BATCH_SIZE) {
    const chunk = await db.videoCatalog.bulkGet(uniqueIds.slice(i, i + CATALOG_BATCH_SIZE));
    for (const video of chunk) {
      if (video !== undefined) map.set(video.videoId, video);
    }
  }
  return map;
}

function snapshotsNewestFirst(playlistId: string) {
  return db.snapshots
    .where("[playlistId+syncedAt]")
    .between([playlistId, Dexie.minKey], [playlistId, Dexie.maxKey])
    .reverse();
}

/** Resolves to null when the playlist is not saved. */
export async function getPlaylistWithSnapshots(
  playlistId: string
): Promise<PlaylistWithSnapshots | null> {
  const playlist = await db.playlists.get(playlistId);
  if (!playlist) return null;
  const snapshots = await snapshotsNewestFirst(playlistId).toArray();
  const catalog = await loadCatalog(
    snapshots.flatMap((snapshot) => snapshot.entries.map((entry) => entry.videoId))
  );
  return { playlist, snapshots, catalog };
}

/** All saved playlists, most recently synced first. */
export async function listPlaylistsWithLatestStats(): Promise<PlaylistWithStats[]> {
  const playlists = await db.playlists.orderBy("lastSyncedAt").reverse().toArray();
  return Promise.all(
    playlists.map(async (playlist) => {
      const latest = await snapshotsNewestFirst(playlist.id).first();
      return {
        ...playlist,
        totalItems: latest?.totalItems ?? 0,
        availableCount: latest?.availableCount ?? 0,
        unavailableCount: latest?.unavailableCount ?? 0,
      };
    })
  );
}

/**
 * Deletes a playlist and its snapshots. Catalog entries stay: other playlists may
 * share them, and re-adding the playlist later can still name its lost videos.
 */
export function deletePlaylist(playlistId: string): Promise<void> {
  return db.transaction("rw", db.playlists, db.snapshots, async () => {
    await db.snapshots.where({ playlistId }).delete();
    await db.playlists.delete(playlistId);
  });
}
