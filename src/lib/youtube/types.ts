export type Availability = "available" | "deleted" | "private" | "unavailable";

export interface PlaylistMetadata {
  id: string;
  title: string;
  description: string;
  channelTitle: string;
  thumbnailUrl: string | null;
  itemCount: number;
}

/** One playlist entry merged with whatever video details YouTube still exposes. */
export interface SyncedPageItem {
  videoId: string;
  position: number;
  availability: Availability;
  privacyStatus: string | null;
  addedToPlaylistAt: string | null;
  /** Full video title, or YouTube's stub ("Deleted video") when details are gone. */
  title: string;
  description: string;
  channelTitle: string;
  channelId: string;
  tags: string[];
  durationIso: string | null;
  durationSeconds: number | null;
  publishedAt: string | null;
  thumbnailUrl: string | null;
  viewCount: number | null;
  likeCount: number | null;
}

export interface PlaylistPage {
  /** Only present on the first page. */
  playlist?: PlaylistMetadata;
  items: SyncedPageItem[];
  nextPageToken?: string;
  totalResults?: number;
}

export interface ApiErrorBody {
  error: string;
  code: string;
}

export type InputType = "playlist" | "video" | "unknown";

export interface ParsedInput {
  type: InputType;
  id: string;
}

/** Titles substituted once a video can no longer be viewed. */
export function isStubTitle(title: string): boolean {
  return /^\s*((deleted|private|unavailable) video)?\s*$/i.test(title);
}
