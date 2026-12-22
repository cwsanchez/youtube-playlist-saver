import type { CatalogVideo, Snapshot, SnapshotEntry } from "./db";
import type { Availability } from "./youtube/types";

export type DiffStatus =
  | "active"
  | "deleted_or_private"
  | "removed_from_playlist"
  | "newly_added";

export interface DiffTrackItem {
  videoId: string;
  /** Position in the current snapshot, or in the previous one for removed tracks. */
  position: number;
  status: DiffStatus;
  availability: Availability;
  /** Available in the previous snapshot, but not in the current one. */
  newlyUnavailable: boolean;
  addedToPlaylistAt: string | null;
  /** Last-known-good metadata. */
  video: CatalogVideo;
}

export interface DiffCounts {
  all: number;
  active: number;
  deletedOrPrivate: number;
  removed: number;
  newlyAdded: number;
}

export interface SnapshotDiff {
  counts: DiffCounts;
  /** Current entries in playlist order, followed by removed ones. */
  items: DiffTrackItem[];
}

export function diffSnapshots(
  current: Snapshot,
  previous: Snapshot | null,
  catalog: Map<string, CatalogVideo>
): SnapshotDiff {
  const previousById = new Map(previous?.entries.map((entry) => [entry.videoId, entry]));
  const currentIds = new Set(current.entries.map((entry) => entry.videoId));

  const toItem = (entry: SnapshotEntry, status: DiffStatus, syncedAt: string): DiffTrackItem => ({
    videoId: entry.videoId,
    position: entry.position,
    status,
    availability: entry.availability,
    newlyUnavailable:
      status === "deleted_or_private" &&
      previousById.get(entry.videoId)?.availability === "available",
    addedToPlaylistAt: entry.addedToPlaylistAt ?? null,
    video: catalog.get(entry.videoId) ?? fallbackCatalogVideo(entry, syncedAt),
  });

  const currentStatus = (entry: SnapshotEntry): DiffStatus => {
    if (entry.availability !== "available") return "deleted_or_private";
    return previous && !previousById.has(entry.videoId) ? "newly_added" : "active";
  };

  const items = [
    ...current.entries.map((entry) => toItem(entry, currentStatus(entry), current.syncedAt)),
    ...(previous?.entries ?? [])
      .filter((entry) => !currentIds.has(entry.videoId))
      .map((entry) => toItem(entry, "removed_from_playlist", previous!.syncedAt)),
  ];

  const count = (status: DiffStatus) => items.filter((item) => item.status === status).length;
  return {
    items,
    counts: {
      all: items.length,
      active: count("active"),
      deletedOrPrivate: count("deleted_or_private"),
      removed: count("removed_from_playlist"),
      newlyAdded: count("newly_added"),
    },
  };
}

function fallbackCatalogVideo(entry: SnapshotEntry, syncedAt: string): CatalogVideo {
  const rawTitle =
    entry.stubTitle ||
    (entry.availability === "deleted"
      ? "Deleted video"
      : entry.availability === "private"
        ? "Private video"
        : "Unavailable video");
  return {
    videoId: entry.videoId,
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
    firstSeenAt: syncedAt,
    lastSeenAt: syncedAt,
    lastKnownAvailableAt: null,
  };
}
