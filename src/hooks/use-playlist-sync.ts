import { useRef, useState } from "react";
import { toast } from "sonner";
import { syncPlaylist, type SyncProgress } from "@/lib/sync";
import type { PlaylistMetadata } from "@/lib/youtube/types";

export type SyncState =
  | { status: "idle"; error: string | null }
  /** Progress is null until the first page arrives. */
  | { status: "syncing"; progress: SyncProgress | null };

export function usePlaylistSync() {
  const [state, setState] = useState<SyncState>({ status: "idle", error: null });
  const controller = useRef<AbortController | null>(null);

  /** Resolves to null when the sync fails or is cancelled. */
  async function start(input: string): Promise<PlaylistMetadata | null> {
    const { signal } = (controller.current = new AbortController());
    setState({ status: "syncing", progress: null });
    try {
      const playlist = await syncPlaylist(input, signal, (progress) =>
        setState({ status: "syncing", progress })
      );
      setState({ status: "idle", error: null });
      toast.success(`Synced “${playlist.title}”`);
      return playlist;
    } catch (error) {
      if (signal.aborted) {
        setState({ status: "idle", error: null });
        toast("Sync cancelled. Nothing was saved.");
      } else {
        const message = error instanceof Error ? error.message : "The sync failed.";
        setState({ status: "idle", error: message });
      }
      return null;
    }
  }

  return { state, start, cancel: () => controller.current?.abort() };
}
