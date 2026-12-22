import { saveWaybackRecovery } from "./db";
import { sleepWithSignal } from "./sync";
import type { RecoverResponse } from "./wayback";

const BATCH_DELAY_MS = 400;

export type RecoveryOutcome =
  | { status: "recovered" | "not-found" }
  | { status: "failed"; error: string; rateLimited: boolean };

export interface BatchProgress {
  checked: number;
  total: number;
  recovered: number;
  failed: number;
}

/** Looks up one title in the Wayback Machine and saves it when found. Rejects only on abort. */
export async function recoverFromWayback(
  videoId: string,
  signal: AbortSignal
): Promise<RecoveryOutcome> {
  try {
    const res = await fetch(`/api/youtube/recover?${new URLSearchParams({ videoId })}`, { signal });
    const body: RecoverResponse = await res.json();
    if (body.error) {
      return { status: "failed", error: body.error, rateLimited: res.status === 429 };
    }
    if (!body.found || !body.recoveredTitle) return { status: "not-found" };

    signal.throwIfAborted();
    await saveWaybackRecovery(videoId, {
      title: body.recoveredTitle,
      channelTitle: body.recoveredChannel,
      archiveUrl: body.waybackUrl,
    });
    return { status: "recovered" };
  } catch {
    signal.throwIfAborted();
    return { status: "failed", error: "Could not recover this title. Try again.", rateLimited: false };
  }
}

/**
 * Checks videos one at a time, pausing between requests. Stops early when the
 * archive asks for fewer requests, and resolves to the reason.
 */
export async function recoverBatch(
  videoIds: string[],
  signal: AbortSignal,
  onProgress: (progress: BatchProgress) => void,
  sleep = sleepWithSignal
): Promise<string | null> {
  const progress = { checked: 0, total: videoIds.length, recovered: 0, failed: 0 };
  onProgress({ ...progress });
  for (const videoId of videoIds) {
    if (progress.checked > 0) await sleep(BATCH_DELAY_MS, signal);
    const outcome = await recoverFromWayback(videoId, signal);
    if (outcome.status === "failed" && outcome.rateLimited) return outcome.error;
    progress.checked += 1;
    if (outcome.status === "recovered") progress.recovered += 1;
    if (outcome.status === "failed") progress.failed += 1;
    onProgress({ ...progress });
  }
  return null;
}
