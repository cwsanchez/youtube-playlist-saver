import { formatDistanceToNow } from "date-fns";
import { RefreshCw, Trash2 } from "lucide-react";
import { Thumbnail } from "@/components/thumbnail";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { PlaylistWithStats } from "@/lib/db";
import { DEMO_PLAYLIST_ID } from "@/lib/demo-data";
import { plural } from "@/lib/format";

interface PlaylistLibraryProps {
  playlists: PlaylistWithStats[];
  isSyncing: boolean;
  onSelect: (id: string) => void;
  onResync: (id: string) => void;
  onDelete: (id: string, title: string) => void;
}

export function PlaylistLibrary({ playlists, ...actions }: PlaylistLibraryProps) {
  if (playlists.length === 0) {
    return (
      <div className="rounded-xl border border-dashed px-6 py-16 text-center">
        <h2 className="font-medium">No playlists saved yet</h2>
        <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
          Sync a playlist to keep its titles and descriptions in this browser, even after videos
          disappear from YouTube. No API key yet? Load the demo playlist to look around.
        </p>
      </div>
    );
  }

  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">Saved playlists</h2>
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {playlists.map((playlist) => (
          <PlaylistCard key={playlist.id} playlist={playlist} {...actions} />
        ))}
      </ul>
    </section>
  );
}

function PlaylistCard({
  playlist,
  isSyncing,
  onSelect,
  onResync,
  onDelete,
}: Omit<PlaylistLibraryProps, "playlists"> & { playlist: PlaylistWithStats }) {
  const { id, title } = playlist;
  return (
    <li className="flex flex-col overflow-hidden rounded-xl border bg-card transition-colors hover:border-zinc-600">
      <button type="button" onClick={() => onSelect(id)} className="flex-1 text-left">
        <Thumbnail src={playlist.thumbnailUrl} className="w-full rounded-none" />
        <div className="space-y-1 p-4 pb-2">
          <h3 className="line-clamp-2 font-medium">{title}</h3>
          <p className="truncate text-sm text-muted-foreground">{playlist.channelTitle}</p>
          <p className="text-xs text-muted-foreground">
            {plural(playlist.totalItems, "video")} · {plural(playlist.snapshotCount, "snapshot")} ·
            synced {formatDistanceToNow(playlist.lastSyncedAt, { addSuffix: true })}
          </p>
        </div>
      </button>
      <div className="flex items-center gap-2 px-4 pb-3">
        <Badge className="bg-emerald-400/10 text-emerald-300">
          {playlist.availableCount} active
        </Badge>
        {playlist.unavailableCount > 0 && (
          <Badge className="bg-rose-400/10 text-rose-300">
            {playlist.unavailableCount} missing
          </Badge>
        )}
        <div className="ml-auto flex">
          {id !== DEMO_PLAYLIST_ID && (
            <Button variant="ghost" size="sm" disabled={isSyncing} onClick={() => onResync(id)}>
              <RefreshCw aria-hidden />
              Re-sync
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Delete ${title}`}
            onClick={() => onDelete(id, title)}
          >
            <Trash2 aria-hidden />
          </Button>
        </div>
      </div>
    </li>
  );
}
