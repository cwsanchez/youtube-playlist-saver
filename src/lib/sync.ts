import { savePlaylistSyncResult } from "./db";
import type {
  ApiErrorBody,
  PlaylistMetadata,
  PlaylistPage,
  SyncedPageItem,
} from "./youtube/types";

export interface SyncProgress {
  page: number;
  loaded: number;
  total: number;
}

/**
 * Reads every page of a playlist, then saves the result in one transaction.
 * An aborted or failed sync writes nothing.
 */
export async function syncPlaylist(
  input: string,
  signal: AbortSignal,
  onProgress: (progress: SyncProgress) => void
): Promise<PlaylistMetadata> {
  const first = await fetchPage(input, undefined, signal);
  const playlist = first.playlist!; // The API always sends it on the first page.
  const items: SyncedPageItem[] = [...first.items];
  const total = first.totalResults ?? playlist.itemCount;

  let page = 1;
  let { nextPageToken } = first;
  onProgress({ page, loaded: items.length, total });

  while (nextPageToken) {
    const next = await fetchPage(input, nextPageToken, signal);
    items.push(...next.items);
    nextPageToken = next.nextPageToken;
    page += 1;
    onProgress({ page, loaded: items.length, total });
  }

  signal.throwIfAborted();
  await savePlaylistSyncResult({ playlist, items });
  return playlist;
}

async function fetchPage(
  input: string,
  pageToken: string | undefined,
  signal: AbortSignal
): Promise<PlaylistPage> {
  const params = new URLSearchParams({ input, ...(pageToken && { pageToken }) });
  const res = await fetch(`/api/youtube/playlist?${params}`, { signal });
  if (!res.ok) {
    const body: ApiErrorBody | null = await res.json().catch(() => null);
    throw new Error(body?.error ?? `The server returned an error (HTTP ${res.status}).`);
  }
  return res.json();
}
