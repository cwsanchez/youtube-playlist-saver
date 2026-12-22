import { isStubTitle, type Availability } from "./youtube/types";

export interface RecoveryLinks {
  wayback: string;
  filmot: string;
  quiteAPlaylist: string;
  google: string;
  reddit: string;
  duckDuckGo: string;
}

/** Places that may still know a video by its ID alone. */
export function buildRecoveryLinks(videoId: string): RecoveryLinks {
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  return {
    wayback: `https://web.archive.org/web/*/${watchUrl}`,
    filmot: `https://filmot.com/video/${videoId}`,
    quiteAPlaylist: `https://quiteaplaylist.com/search?url=${watchUrl}`,
    google: `https://www.google.com/search?q=%22${videoId}%22`,
    reddit: `https://www.reddit.com/search/?q=%22${videoId}%22`,
    duckDuckGo: `https://duckduckgo.com/?q=%22${videoId}%22`,
  };
}

/** True when the video is gone and no real title was ever saved for it. */
export function needsTitleRecovery({
  availability,
  video,
}: {
  availability: Availability;
  video: { rawTitle: string };
}): boolean {
  return availability !== "available" && isStubTitle(video.rawTitle);
}
