"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { toast } from "sonner";
import { AppHeader } from "@/components/app-header";
import { PlaylistDetail } from "@/components/playlist-detail";
import { PlaylistLibrary } from "@/components/playlist-library";
import { SyncBar } from "@/components/sync-bar";
import { usePlaylistSync } from "@/hooks/use-playlist-sync";
import { useSelectedPlaylist } from "@/hooks/use-selected-playlist";
import { deletePlaylist, listPlaylistsWithLatestStats } from "@/lib/db";
import { DEMO_PLAYLIST_ID, loadDemoPlaylist } from "@/lib/demo-data";

export function PlaylistApp() {
  const playlists = useLiveQuery(listPlaylistsWithLatestStats);
  const { selectedId, select } = useSelectedPlaylist();
  const sync = usePlaylistSync();
  const isSyncing = sync.state.status === "syncing";

  async function syncNew(input: string) {
    const playlist = await sync.start(input);
    if (playlist) select(playlist.id);
    return playlist !== null;
  }

  async function loadDemo() {
    try {
      await loadDemoPlaylist();
      select(DEMO_PLAYLIST_ID);
    } catch {
      toast.error("Could not save the demo. Check that this browser allows site storage.");
    }
  }

  async function confirmDelete(id: string, title: string) {
    if (!window.confirm(`Delete “${title}” and all of its snapshots from this browser?`)) return;
    await deletePlaylist(id);
    if (id === selectedId) select(null);
  }

  return (
    <>
      <AppHeader onHome={() => select(null)} onLoadDemo={loadDemo} />
      <main className="mx-auto w-full max-w-6xl flex-1 space-y-8 px-4 py-6 sm:px-6">
        <SyncBar state={sync.state} onSync={syncNew} onCancel={sync.cancel} />
        {selectedId ? (
          <PlaylistDetail
            key={selectedId}
            playlistId={selectedId}
            playlists={playlists ?? []}
            isSyncing={isSyncing}
            onSelect={select}
            onResync={sync.start}
            onDelete={confirmDelete}
          />
        ) : (
          playlists && (
            <PlaylistLibrary
              playlists={playlists}
              isSyncing={isSyncing}
              onSelect={select}
              onResync={sync.start}
              onDelete={confirmDelete}
            />
          )
        )}
      </main>
    </>
  );
}
