import type { SyncedPageItem } from "./youtube/types";

export function makeItem(
  videoId: string,
  position: number,
  overrides: Partial<SyncedPageItem> = {}
): SyncedPageItem {
  return {
    videoId,
    position,
    availability: "available",
    privacyStatus: "public",
    addedToPlaylistAt: "2025-01-01T00:00:00Z",
    title: `Artist ${videoId} - Track ${videoId}`,
    description: `Description of ${videoId}`,
    channelTitle: `Channel ${videoId}`,
    channelId: `channel-${videoId}`,
    tags: ["tag"],
    durationIso: "PT3M20S",
    durationSeconds: 200,
    publishedAt: "2024-01-01T00:00:00Z",
    thumbnailUrl: "https://i.ytimg.com/vi/x/mqdefault.jpg",
    viewCount: 100,
    likeCount: 10,
    ...overrides,
  };
}

/** The shape the API returns once a video is gone. */
export function makeStub(
  videoId: string,
  position: number,
  availability: "deleted" | "private"
): SyncedPageItem {
  return makeItem(videoId, position, {
    availability,
    title: availability === "deleted" ? "Deleted video" : "Private video",
    description: "This video is unavailable.",
    channelTitle: "",
    channelId: "",
    tags: [],
    durationIso: null,
    durationSeconds: null,
    publishedAt: null,
    thumbnailUrl: null,
    viewCount: null,
    likeCount: null,
  });
}

export const testPlaylist = {
  id: "PL-test",
  title: "Test playlist",
  description: "",
  channelTitle: "Tester",
  thumbnailUrl: null,
  itemCount: 0,
};
