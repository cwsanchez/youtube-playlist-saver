import type { NextRequest } from "next/server";
import {
  cdxUrl,
  extractChannel,
  extractTitle,
  isVideoId,
  parseCdxSnapshots,
  parseRetryAfter,
  rawSnapshotUrl,
  readCapped,
  snapshotPageUrl,
  type RecoverResponse,
} from "@/lib/wayback";

/*
 * Worst case for one lookup: it waits behind one lookup already queued (3 archive requests),
 * then makes up to 3 of its own (the index and 2 pages). Each request can wait a 6 s gap and
 * take the 20 s timeout, so about 6 x 26 s = 156 s. 300 s is the Hobby plan's maximum.
 */
export const maxDuration = 300;

/*
 * A deliberately slow archive.org client. The Internet Archive asks automated clients to
 * identify themselves, pause between requests, cache, and honor 429 and Retry-After. It
 * publishes no Wayback limit; reports range from 30 to 60 index requests a minute, and
 * ignoring 429s leads to a firewall block. This stays at 10 requests a minute or fewer.
 */
const USER_AGENT =
  "YouTubePlaylistSaver/1.0 (+https://github.com/cwsanchez/youtube-playlist-saver; AI agent run)";
const MIN_GAP_MS = 6_000;
const TIMEOUT_MS = 20_000;
const DEFAULT_COOLDOWN_SECONDS = 60;
const MAX_CANDIDATES = 2;
const MAX_HTML_BYTES = 1024 * 1024;

class ArchiveError extends Error {
  constructor(
    readonly status: 429 | 502 | 503,
    message: string,
    readonly retryAfterSeconds?: number
  ) {
    super(message);
  }
}

// State shared by every request this server process handles.
/** Definite answers only, never failures. */
const results = new Map<string, RecoverResponse>();
let queue: Promise<unknown> = Promise.resolve();
let lastRequestEndedAt = -Infinity;
let cooldown: { status: 429 | 503; message: string; until: number } | null = null;

export async function GET(request: NextRequest) {
  const videoId = new URL(request.url).searchParams.get("videoId") ?? "";
  if (!isVideoId(videoId)) return failure(videoId, 400, "Invalid videoId");

  const cached = results.get(videoId);
  if (cached) return Response.json(cached);

  try {
    throwIfCoolingDown(); // Answers right away instead of after the queue.
    return Response.json(await enqueue(() => lookUp(videoId)));
  } catch (error) {
    if (!(error instanceof ArchiveError)) throw error;
    return failure(videoId, error.status, error.message, error.retryAfterSeconds);
  }
}

function failure(videoId: string, status: number, error: string, retryAfterSeconds?: number) {
  const body: RecoverResponse = {
    found: false,
    videoId,
    source: "none",
    error,
    retryAfterSeconds,
  };
  return Response.json(body, { status });
}

/** Runs lookups one at a time, so archive requests never overlap. */
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}

async function lookUp(videoId: string): Promise<RecoverResponse> {
  // The same video may have been answered while this lookup was queued.
  const result = results.get(videoId) ?? (await recoverTitle(videoId));
  results.set(videoId, result);
  return result;
}

async function recoverTitle(videoId: string): Promise<RecoverResponse> {
  const snapshots = await requestArchive(cdxUrl(videoId), async (response) =>
    parseCdxSnapshots(await response.json(), videoId)
  );

  let unreadable: ArchiveError | null = null;
  for (const snapshot of snapshots.slice(0, MAX_CANDIDATES)) {
    try {
      const html = await requestArchive(rawSnapshotUrl(snapshot), (response) =>
        readCapped(response, MAX_HTML_BYTES)
      );
      const title = extractTitle(html);
      if (!title) continue;
      return {
        found: true,
        videoId,
        recoveredTitle: title,
        recoveredChannel: extractChannel(html) ?? undefined,
        waybackUrl: snapshotPageUrl(videoId, snapshot.timestamp),
        snapshotTimestamp: snapshot.timestamp,
        source: "wayback",
      };
    } catch (error) {
      // Only a problem with this one capture (502) allows trying another.
      if (!(error instanceof ArchiveError) || error.status !== 502) throw error;
      unreadable = error;
    }
  }
  // An unreadable snapshot might have held the title, so this is not a "not found".
  if (unreadable) throw unreadable;
  return {
    found: false,
    videoId,
    source: "none",
    reason: snapshots.length === 0 ? "no-capture" : "no-title",
  };
}

/** The only place that contacts archive.org. Must run inside the queue. */
async function requestArchive<T>(
  url: string,
  read: (response: Response) => Promise<T>
): Promise<T> {
  throwIfCoolingDown();
  const wait = lastRequestEndedAt + MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));

  try {
    const response = await fetch(url, {
      headers: { "User-Agent": USER_AGENT },
      // Following a redirect would be a second request without the pause.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) return await read(response);

    await response.body?.cancel();
    const retryAfter = parseRetryAfter(response.headers.get("Retry-After"));
    if (response.status === 429) {
      throw startCooldown(
        429,
        "The Wayback Machine is limiting requests.",
        retryAfter ?? DEFAULT_COOLDOWN_SECONDS
      );
    }
    if (response.status >= 500) {
      throw startCooldown(
        503,
        `The Wayback Machine is busy or offline (HTTP ${response.status}).`,
        Math.max(DEFAULT_COOLDOWN_SECONDS, retryAfter ?? 0)
      );
    }
    throw new ArchiveError(502, `The Wayback Machine returned an error (HTTP ${response.status}).`);
  } catch (error) {
    if (error instanceof ArchiveError) throw error;
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    throw startCooldown(
      503,
      timedOut
        ? "The Wayback Machine took too long to answer."
        : "Could not read from the Wayback Machine.",
      DEFAULT_COOLDOWN_SECONDS
    );
  } finally {
    lastRequestEndedAt = Date.now();
  }
}

function startCooldown(status: 429 | 503, message: string, seconds: number): ArchiveError {
  cooldown = { status, message, until: Date.now() + seconds * 1000 };
  return new ArchiveError(status, message, seconds);
}

function throwIfCoolingDown() {
  const remainingMs = (cooldown?.until ?? 0) - Date.now();
  if (!cooldown || remainingMs <= 0) return;
  throw new ArchiveError(cooldown.status, cooldown.message, Math.ceil(remainingMs / 1000));
}
