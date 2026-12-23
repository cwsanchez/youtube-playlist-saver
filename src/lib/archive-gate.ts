/*
 * Decides when this browser may ask for an archive lookup. Hosted server processes share
 * no memory, so the browser is what remembers a cooldown between requests and reloads.
 */

const COOLDOWN_KEY = "archive-cooldown-until";
const listeners = new Set<() => void>();
let lookingUp = false;

export function notifyGate() {
  listeners.forEach((listener) => listener());
}

export function subscribeToGate(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener); // A cooldown started in another tab.
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function startCooldown(seconds: number) {
  localStorage.setItem(COOLDOWN_KEY, String(Date.now() + seconds * 1000));
  notifyGate();
}

/** When lookups may resume, in epoch milliseconds, or null when they may run now. */
export function getRetryAt(): number | null {
  const until = Number(localStorage.getItem(COOLDOWN_KEY));
  return until > Date.now() ? until : null;
}

export function isLookingUp(): boolean {
  return lookingUp;
}

/** Marks a lookup, or a whole batch, as running so no other can be started. */
export async function whileLookingUp<T>(task: () => Promise<T>): Promise<T> {
  lookingUp = true;
  notifyGate();
  try {
    return await task();
  } finally {
    lookingUp = false;
    notifyGate();
  }
}
