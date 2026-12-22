import type { NextRequest } from "next/server";
import {
  cdxUrl,
  extractChannel,
  extractTitle,
  isVideoId,
  parseCdxSnapshots,
  rawSnapshotUrl,
  readCapped,
  snapshotPageUrl,
  type RecoverResponse,
} from "@/lib/wayback";

const USER_AGENT =
  "YouTubePlaylistSaver/1.0 (+https://github.com/cwsanchez/youtube-playlist-saver)";
const TIMEOUT_MS = 15_000;
const MAX_CANDIDATES = 3;
const MAX_HTML_BYTES = 1024 * 1024;

class ArchiveError extends Error {
  constructor(
    readonly status: 429 | 502,
    message: string
  ) {
    super(message);
  }
}

function notFound(videoId: string, status = 200, error?: string) {
  const body: RecoverResponse = { found: false, videoId, source: "none", error };
  return Response.json(body, { status });
}

export async function GET(request: NextRequest) {
  const videoId = new URL(request.url).searchParams.get("videoId") ?? "";
  if (!isVideoId(videoId)) return notFound(videoId, 400, "Invalid videoId");

  try {
    const recovered = await recoverTitle(videoId);
    return recovered ? Response.json(recovered) : notFound(videoId);
  } catch (error) {
    const { status, message } = toArchiveError(error);
    return notFound(videoId, status, message);
  }
}

/** Resolves to null when the archive answered but has no usable title. */
async function recoverTitle(videoId: string): Promise<RecoverResponse | null> {
  const index = await fetchArchive(cdxUrl(videoId));
  const snapshots = parseCdxSnapshots(await index.json(), videoId);

  let failure: ArchiveError | null = null;
  for (const snapshot of snapshots.slice(0, MAX_CANDIDATES)) {
    try {
      const page = await fetchArchive(rawSnapshotUrl(snapshot));
      const html = await readCapped(page, MAX_HTML_BYTES);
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
      failure = toArchiveError(error);
      if (failure.status === 429) break;
    }
  }
  // An unreadable snapshot might have held the title, so this is not a "not found".
  if (failure) throw failure;
  return null;
}

async function fetchArchive(url: string): Promise<Response> {
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.ok) return response;
  await response.body?.cancel();
  throw response.status === 429
    ? new ArchiveError(429, "The Wayback Machine is limiting requests. Try again in a few minutes.")
    : new ArchiveError(502, `The Wayback Machine returned an error (HTTP ${response.status}).`);
}

function toArchiveError(error: unknown): ArchiveError {
  if (error instanceof ArchiveError) return error;
  return error instanceof Error && error.name === "TimeoutError"
    ? new ArchiveError(502, "The Wayback Machine took too long to answer.")
    : new ArchiveError(502, "Could not read from the Wayback Machine.");
}
