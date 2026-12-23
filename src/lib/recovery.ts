import { getRetryAt, startCooldown } from "./archive-gate";
import { db, saveWaybackMiss, saveWaybackRecovery } from "./db";
import { sleepWithSignal } from "./sync";
import type { RecoverResponse } from "./wayback";
import { isStubTitle } from "./youtube/types";

export const BATCH_DELAY_MS = 8_000;
const DEFAULT_COOLDOWN_SECONDS = 60;
const GENERIC_ERROR = "Could not recover this title. Try again.";

export type RecoveryOutcome =
  /** "skipped" needed no request: the title is known, or known to be missing. */
  | { status: "recovered" | "not-found" | "skipped" }
  /** `archiveBusy` means a cooldown is active and no lookup should follow. */
  | { status: "failed"; error: string; archiveBusy: boolean };

export interface BatchProgress {
  checked: number;
  total: number;
  recovered: number;
  failed: number;
}

/** Looks up one title in the Wayback Machine and saves the answer. Rejects only on abort. */
export async function recoverFromWayback(
  videoId: string,
  signal: AbortSignal
): Promise<RecoveryOutcome> {
  try {
    const known = await db.videoCatalog.get(videoId);
    if (known && (!isStubTitle(known.rawTitle) || known.recoveryStatus === "none")) {
      return { status: "skipped" };
    }
    if (getRetryAt() !== null) {
      return { status: "failed", error: "The Wayback Machine needs a break.", archiveBusy: true };
    }

    const res = await fetch(`/api/youtube/recover?${new URLSearchParams({ videoId })}`, { signal });
    if (res.status === 429 || res.status === 503) {
      // The hosting platform can send these too, without our JSON body.
      const body: Partial<RecoverResponse> = await res.json().catch(() => ({}));
      startCooldown(body.retryAfterSeconds ?? DEFAULT_COOLDOWN_SECONDS);
      return {
        status: "failed",
        error: body.error ?? "The Wayback Machine is busy.",
        archiveBusy: true,
      };
    }

    const body: RecoverResponse = await res.json();
    signal.throwIfAborted();
    if (body.found && body.recoveredTitle) {
      await saveWaybackRecovery(videoId, {
        title: body.recoveredTitle,
        channelTitle: body.recoveredChannel,
        archiveUrl: body.waybackUrl,
      });
      return { status: "recovered" };
    }
    // Copies exist but none had a readable title: leave it unmarked so it can be tried again later.
    if (body.reason === "no-title") {
      return {
        status: "failed",
        error: "The Wayback Machine has copies, but none showed a readable title. You can try again later.",
        archiveBusy: false,
      };
    }
    if (body.reason === "no-capture") {
      await saveWaybackMiss(videoId);
      return { status: "not-found" };
    }
    return { status: "failed", error: body.error ?? GENERIC_ERROR, archiveBusy: false };
  } catch {
    signal.throwIfAborted();
    return { status: "failed", error: GENERIC_ERROR, archiveBusy: false };
  }
}

/**
 * Checks videos one at a time, pausing between requests. Stops early when the
 * archive is busy or limits requests, and resolves to the reason.
 */
export async function recoverBatch(
  videoIds: string[],
  signal: AbortSignal,
  onProgress: (progress: BatchProgress) => void,
  sleep = sleepWithSignal
): Promise<string | null> {
  const progress = { checked: 0, total: videoIds.length, recovered: 0, failed: 0 };
  let needsPause = false;
  onProgress({ ...progress });
  for (const videoId of videoIds) {
    if (needsPause) await sleep(BATCH_DELAY_MS, signal);
    const outcome = await recoverFromWayback(videoId, signal);
    if (outcome.status === "failed" && outcome.archiveBusy) return outcome.error;
    needsPause = outcome.status !== "skipped";
    progress.checked += 1;
    if (outcome.status === "recovered") progress.recovered += 1;
    if (outcome.status === "failed") progress.failed += 1;
    onProgress({ ...progress });
  }
  return null;
}
