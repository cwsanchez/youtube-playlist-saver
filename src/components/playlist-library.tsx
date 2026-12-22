import { useState } from "react";
import { formatDistanceToNow } from "date-fns";
import { RefreshCw, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { ImportDropzone } from "@/components/import-dropzone";
import { Thumbnail } from "@/components/thumbnail";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { parsePlaylistBackup, restorePlaylistBackup } from "@/lib/backup";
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
  const [importOpen, setImportOpen] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);

  async function handleBackupImport(_fileName: string, content: string) {
    setImportError(null);
    setIsRestoring(true);
    try {
      const backup = parsePlaylistBackup(content);
      const restored = await restorePlaylistBackup(backup);
      setImportOpen(false);
      toast.success(
        `Restored “${restored.title}” (${plural(restored.snapshotCount, "snapshot")})`
      );
      actions.onSelect(restored.id);
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "Could not import backup.");
    } finally {
      setIsRestoring(false);
    }
  }

  const importPanel = importOpen && (
    <div className="rounded-xl border bg-card p-4">
      <ImportDropzone
        accept=".json"
        title="Restore a .json playlist backup"
        description="Drop a YouTube Playlist Saver .json backup here, or choose a file to import it into this browser."
        buttonLabel={isRestoring ? "Restoring…" : "Choose .json backup"}
        disabled={isRestoring}
        error={importError}
        onFileLoaded={handleBackupImport}
      />
    </div>
  );

  if (playlists.length === 0) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-dashed px-6 py-16 text-center">
          <h2 className="font-medium">No playlists saved yet</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            Sync a playlist to keep its titles and descriptions in this browser, even after videos
            disappear from YouTube. No API key yet? Load the demo playlist or restore a .json
            backup.
          </p>
          <div className="mt-4">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setImportError(null);
                setImportOpen((open) => !open);
              }}
            >
              <Upload aria-hidden />
              Import .json Backup
            </Button>
          </div>
        </div>
        {importPanel}
      </div>
    );
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Saved playlists</h2>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setImportError(null);
            setImportOpen((open) => !open);
          }}
        >
          <Upload aria-hidden />
          Import .json Backup
        </Button>
      </div>
      {importPanel}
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
