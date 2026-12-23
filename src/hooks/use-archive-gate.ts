import { useEffect, useSyncExternalStore } from "react";
import { format } from "date-fns";
import { getRetryAt, isLookingUp, notifyGate, subscribeToGate } from "@/lib/archive-gate";

const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** Whether an archive lookup may start now, re-rendering when that changes. */
export function useArchiveGate() {
  const lookingUp = useSyncExternalStore(subscribeToGate, isLookingUp, () => false);
  const retryAt = useSyncExternalStore(subscribeToGate, getRetryAt, () => null);

  useEffect(() => {
    if (retryAt === null) return;
    // Slightly late, so the cooldown is certainly over when it is checked again.
    const delay = Math.min(retryAt - Date.now() + 100, MAX_TIMEOUT_MS);
    const timer = setTimeout(notifyGate, delay);
    return () => clearTimeout(timer);
  }, [retryAt]);

  return { isLookingUp: lookingUp, retryAt };
}

export function formatRetryTime(retryAt: number): string {
  return `Wayback lookups are paused until ${format(retryAt, "h:mm:ss a")}.`;
}
