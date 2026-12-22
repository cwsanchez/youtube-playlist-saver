import { parseIsoDuration } from "@/lib/format";
import {
  isStubTitle,
  type Availability,
  type PlaylistMetadata,
  type PlaylistPage,
  type SyncedPageItem,
} from "./types";

const API_BASE = "https://www.googleapis.com/youtube/v3";
const PAGE_SIZE = 50;

export class YouTubeApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string
  ) {
    super(message);
  }
}

// The subset of YouTube Data API v3 responses this app reads.

type Thumbnails = Partial<
  Record<"default" | "medium" | "high" | "standard" | "maxres", { url: string }>
>;

interface PlaylistResource {
  id: string;
  snippet: {
    title: string;
    description: string;
    channelTitle: string;
    thumbnails?: Thumbnails;
  };
  contentDetails: { itemCount: number };
}

interface PlaylistItemResource {
  snippet: {
    title: string;
    description: string;
    position: number;
    publishedAt?: string;
    videoOwnerChannelTitle?: string;
    videoOwnerChannelId?: string;
    thumbnails?: Thumbnails;
  };
  contentDetails: { videoId: string; videoPublishedAt?: string };
  status?: { privacyStatus?: string };
}

interface VideoResource {
  id: string;
  snippet: {
    title: string;
    description: string;
    channelTitle: string;
    channelId: string;
    publishedAt: string;
    tags?: string[];
    thumbnails?: Thumbnails;
  };
  contentDetails?: { duration?: string };
  statistics?: { viewCount?: string; likeCount?: string };
}

interface ListResponse<T> {
  items?: T[];
  nextPageToken?: string;
  pageInfo?: { totalResults: number };
}

interface ErrorResponse {
  error?: {
    message?: string;
    errors?: { reason?: string }[];
    details?: { reason?: string }[];
  };
}

function toApiError(status: number, body: ErrorResponse | null): YouTubeApiError {
  const reasons = [...(body?.error?.errors ?? []), ...(body?.error?.details ?? [])]
    .map((e) => e.reason ?? "")
    .join(" ");

  if (/API_KEY_INVALID|keyInvalid|accessNotConfigured|SERVICE_DISABLED|API_KEY_\w+_BLOCKED/.test(reasons)) {
    return new YouTubeApiError(
      "YouTube rejected the server's API key. Check that YOUTUBE_API_KEY is correct and that YouTube Data API v3 is enabled for it.",
      503,
      "api_key_rejected"
    );
  }
  if (status === 429 || /quota|limitExceeded/i.test(reasons)) {
    return new YouTubeApiError(
      "The YouTube API quota is used up. It resets at midnight Pacific time, so try again later.",
      429,
      "quota_exceeded"
    );
  }
  if (status === 404) return playlistNotFound();
  if (status === 403) {
    return new YouTubeApiError(
      "YouTube refused access to this playlist. Only public and unlisted playlists can be synced.",
      403,
      "playlist_forbidden"
    );
  }
  if (/invalidPageToken/.test(reasons)) {
    return new YouTubeApiError(
      "The playlist page link is invalid or has expired. Start the sync again.",
      400,
      "invalid_page_token"
    );
  }
  return new YouTubeApiError(
    `YouTube returned an unexpected error: ${body?.error?.message ?? `HTTP ${status}`}`,
    502,
    "youtube_error"
  );
}

function playlistNotFound(): YouTubeApiError {
  return new YouTubeApiError(
    "Playlist not found. It may be private or deleted, or the link may be wrong. Private playlists must be set to unlisted first.",
    404,
    "playlist_not_found"
  );
}

async function ytList<T>(
  apiKey: string,
  resource: string,
  params: Record<string, string>
): Promise<ListResponse<T>> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/${resource}?${new URLSearchParams(params)}`, {
      headers: { "X-Goog-Api-Key": apiKey },
      cache: "no-store",
    });
  } catch {
    throw new YouTubeApiError(
      "Could not reach YouTube. Check the server's internet connection and try again.",
      502,
      "youtube_unreachable"
    );
  }
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) throw toApiError(res.status, body);
  return body;
}

async function fetchPlaylist(apiKey: string, id: string): Promise<PlaylistMetadata> {
  const { items = [] } = await ytList<PlaylistResource>(apiKey, "playlists", {
    part: "snippet,contentDetails",
    id,
  });
  if (items.length === 0) throw playlistNotFound();
  const [{ snippet, contentDetails }] = items;
  return {
    id,
    title: snippet.title,
    description: snippet.description,
    channelTitle: snippet.channelTitle,
    thumbnailUrl: pickThumbnail(snippet.thumbnails),
    itemCount: contentDetails.itemCount,
  };
}

async function fetchVideos(
  apiKey: string,
  videoIds: string[]
): Promise<Map<string, VideoResource>> {
  if (videoIds.length === 0) return new Map();
  const { items = [] } = await ytList<VideoResource>(apiKey, "videos", {
    part: "snippet,contentDetails,statistics",
    id: videoIds.join(","),
  });
  return new Map(items.map((v) => [v.id, v]));
}

export async function fetchPlaylistPage(
  apiKey: string,
  playlistId: string,
  pageToken?: string
): Promise<PlaylistPage> {
  const [playlist, page] = await Promise.all([
    pageToken ? undefined : fetchPlaylist(apiKey, playlistId),
    ytList<PlaylistItemResource>(apiKey, "playlistItems", {
      part: "snippet,contentDetails,status",
      playlistId,
      maxResults: String(PAGE_SIZE),
      ...(pageToken && { pageToken }),
    }),
  ]);

  const items = page.items ?? [];
  const videos = await fetchVideos(apiKey, [
    ...new Set(items.map((i) => i.contentDetails.videoId)),
  ]);

  return {
    playlist,
    items: items.map((i) => mergeItem(i, videos.get(i.contentDetails.videoId))),
    nextPageToken: page.nextPageToken,
    totalResults: page.pageInfo?.totalResults,
  };
}

function classify(item: PlaylistItemResource, video?: VideoResource): Availability {
  if (video && !isStubTitle(video.snippet.title)) return "available";
  const { title } = item.snippet;
  const privacyStatus = item.status?.privacyStatus;
  if (title === "Deleted video" || privacyStatus === "privacyStatusUnspecified") return "deleted";
  if (title === "Private video" || privacyStatus === "private") return "private";
  return "unavailable";
}

function mergeItem(item: PlaylistItemResource, video?: VideoResource): SyncedPageItem {
  const { snippet, contentDetails, status } = item;
  const durationIso = video?.contentDetails?.duration ?? null;
  return {
    videoId: contentDetails.videoId,
    position: snippet.position,
    availability: classify(item, video),
    privacyStatus: status?.privacyStatus ?? null,
    addedToPlaylistAt: snippet.publishedAt ?? null,
    title: video?.snippet.title ?? snippet.title,
    description: video?.snippet.description ?? snippet.description,
    channelTitle: video?.snippet.channelTitle ?? snippet.videoOwnerChannelTitle ?? "",
    channelId: video?.snippet.channelId ?? snippet.videoOwnerChannelId ?? "",
    tags: video?.snippet.tags ?? [],
    durationIso,
    durationSeconds: durationIso ? parseIsoDuration(durationIso) : null,
    publishedAt: video?.snippet.publishedAt ?? contentDetails.videoPublishedAt ?? null,
    thumbnailUrl: pickThumbnail(video?.snippet.thumbnails ?? snippet.thumbnails),
    viewCount: toCount(video?.statistics?.viewCount),
    likeCount: toCount(video?.statistics?.likeCount),
  };
}

/** Prefers the 320x180 image: sharp enough for lists, and never letterboxed. */
function pickThumbnail(thumbnails: Thumbnails = {}): string | null {
  const { medium, high, standard, maxres } = thumbnails;
  return (medium ?? high ?? standard ?? maxres ?? thumbnails.default)?.url ?? null;
}

function toCount(value?: string): number | null {
  return value === undefined ? null : Number(value);
}
