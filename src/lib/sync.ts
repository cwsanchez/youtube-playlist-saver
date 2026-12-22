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

export interface SyncOptions {
  /** Base delay in ms for exponential backoff on 429/5xx retries. Defaults to 500ms. */
  baseDelayMs?: number;
  /** Custom delay implementation (primarily for deterministic tests). */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const MAX_RETRIES = 3;
const DEFAULT_BASE_DELAY_MS = 500;

/**
 * Reads every page of a playlist, then saves the result in one transaction.
 * An aborted or failed sync writes nothing.
 */
export async function syncPlaylist(
  input: string,
  signal: AbortSignal,
  onProgress: (progress: SyncProgress) => void,
  options: SyncOptions = {}
): Promise<PlaylistMetadata> {
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const sleep = options.sleep ?? sleepWithSignal;
  const first = await fetchPage(input, undefined, signal, baseDelayMs, sleep);
  const playlist = first.playlist!; // The API always sends it on the first page.
  const items: SyncedPageItem[] = [...first.items];
  const total = first.totalResults ?? playlist.itemCount;

  let page = 1;
  let { nextPageToken } = first;
  onProgress({ page, loaded: items.length, total });

  while (nextPageToken) {
    const next = await fetchPage(input, nextPageToken, signal, baseDelayMs, sleep);
    items.push(...next.items);
    nextPageToken = next.nextPageToken;
    page += 1;
    onProgress({ page, loaded: items.length, total });
  }

  signal.throwIfAborted();
  await savePlaylistSyncResult({ playlist, items });
  return playlist;
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status < 600);
}

function retryDelayMs(res: Response, attempt: number, baseDelayMs: number): number {
  const retryAfter = res.headers.get("Retry-After")?.trim();
  if (retryAfter && /^\d+(?:\.\d+)?$/.test(retryAfter)) {
    return Math.max(0, Number(retryAfter) * 1000);
  }
  return baseDelayMs * 2 ** attempt;
}

export function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchPage(
  input: string,
  pageToken: string | undefined,
  signal: AbortSignal,
  baseDelayMs: number,
  sleep: (ms: number, signal: AbortSignal) => Promise<void>
): Promise<PlaylistPage> {
  const params = new URLSearchParams({ input, ...(pageToken && { pageToken }) });
  for (let attempt = 0; ; attempt += 1) {
    signal.throwIfAborted();
    const res = await fetch(`/api/youtube/playlist?${params}`, { signal });
    if (res.ok) return res.json();

    if (isRetryableStatus(res.status) && attempt < MAX_RETRIES) {
      await sleep(retryDelayMs(res, attempt, baseDelayMs), signal);
      continue;
    }

    const body: ApiErrorBody | null = await res.json().catch(() => null);
    throw new Error(body?.error ?? `The server returned an error (HTTP ${res.status}).`);
  }
}
