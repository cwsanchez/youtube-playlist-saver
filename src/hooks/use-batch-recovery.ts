import { useEffect, useRef, useState } from "react";
import { whileLookingUp } from "@/lib/archive-gate";
import { recoverBatch, type BatchProgress } from "@/lib/recovery";

export interface BatchRecoveryState {
  running: boolean;
  progress: BatchProgress;
  /** Why the batch ended before checking everything. */
  stopped: string | null;
}

export function useBatchRecovery() {
  const [state, setState] = useState<BatchRecoveryState | null>(null);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  async function start(videoIds: string[]) {
    const { signal } = (controller.current = new AbortController());
    let progress: BatchProgress = { checked: 0, total: videoIds.length, recovered: 0, failed: 0 };
    let stopped: string | null;
    try {
      stopped = await whileLookingUp(() =>
        recoverBatch(videoIds, signal, (next) => {
          progress = next;
          setState({ running: true, progress, stopped: null });
        })
      );
    } catch {
      stopped = "Cancelled."; // Only an abort rejects.
    }
    setState({ running: false, progress, stopped });
  }

  return { state, start, cancel: () => controller.current?.abort() };
}
