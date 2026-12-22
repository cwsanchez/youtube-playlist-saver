import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { SyncState } from "@/hooks/use-playlist-sync";
import type { SyncProgress } from "@/lib/sync";

interface SyncBarProps {
  state: SyncState;
  /** Resolves to true when the playlist was saved. */
  onSync: (input: string) => Promise<boolean>;
  onCancel: () => void;
}

export function SyncBar({ state, onSync, onCancel }: SyncBarProps) {
  const [input, setInput] = useState("");
  const isSyncing = state.status === "syncing";

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (await onSync(input)) setInput("");
  }

  return (
    <section aria-label="Sync a playlist" className="space-y-3">
      <form onSubmit={handleSubmit} className="flex flex-col gap-2 sm:flex-row">
        <Input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="Paste a public or unlisted playlist link or ID"
          aria-label="Playlist link or ID"
          disabled={isSyncing}
          required
          className="h-10"
        />
        <Button type="submit" disabled={isSyncing} className="h-10 px-4">
          Sync Playlist
        </Button>
      </form>
      {state.status === "syncing" && (
        <ProgressPanel progress={state.progress} onCancel={onCancel} />
      )}
      {state.status === "idle" && state.error && (
        <p role="alert" className="text-sm text-rose-300">
          {state.error}
        </p>
      )}
    </section>
  );
}

function ProgressPanel({
  progress,
  onCancel,
}: {
  progress: SyncProgress | null;
  onCancel: () => void;
}) {
  const percent = progress?.total
    ? Math.min(100, Math.round((progress.loaded / progress.total) * 100))
    : 0;
  return (
    <div className="flex items-center gap-4">
      <div className="flex-1 space-y-2">
        <p className="text-sm text-muted-foreground tabular-nums">
          {progress
            ? progress.total > 0
              ? `Syncing page ${progress.page} · ${progress.loaded.toLocaleString("en-US")} / ${progress.total.toLocaleString("en-US")} videos (${percent}%)…`
              : `Syncing page ${progress.page} · ${progress.loaded.toLocaleString("en-US")} videos…`
            : "Contacting YouTube…"}
        </p>
        <div
          role="progressbar"
          aria-label="Sync progress"
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-1.5 overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full rounded-full bg-emerald-400 transition-[width]"
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>
      <Button variant="outline" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}
