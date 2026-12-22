import { useDeferredValue, useMemo, useState } from "react";
import { format } from "date-fns";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowLeft, RefreshCw, Trash2 } from "lucide-react";
import { TrackRow } from "@/components/track-row";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  getPlaylistWithSnapshots,
  type PlaylistWithSnapshots,
  type PlaylistWithStats,
  type Snapshot,
} from "@/lib/db";
import { DEMO_PLAYLIST_ID } from "@/lib/demo-data";
import { diffSnapshots, type DiffCounts, type DiffStatus } from "@/lib/diff";
import { plural } from "@/lib/format";
import { searchTerms, searchTracks } from "@/lib/search";
import { cn } from "@/lib/utils";

const ROWS_PER_STEP = 100;

const FILTERS: { status: DiffStatus | null; label: string; count: keyof DiffCounts }[] = [
  { status: null, label: "All", count: "all" },
  { status: "active", label: "Active", count: "active" },
  { status: "deleted_or_private", label: "Deleted / Private", count: "deletedOrPrivate" },
  { status: "removed_from_playlist", label: "Removed", count: "removed" },
  { status: "newly_added", label: "Newly Added", count: "newlyAdded" },
];

interface PlaylistDetailProps {
  playlistId: string;
  playlists: PlaylistWithStats[];
  isSyncing: boolean;
  onSelect: (id: string | null) => void;
  onResync: (id: string) => void;
  onDelete: (id: string, title: string) => void;
}

export function PlaylistDetail({
  playlistId,
  playlists,
  isSyncing,
  onSelect,
  onResync,
  onDelete,
}: PlaylistDetailProps) {
  const saved = useLiveQuery(() => getPlaylistWithSnapshots(playlistId), [playlistId]);
  if (saved === undefined) return null; // Still reading from IndexedDB.

  return (
    <section className="space-y-6">
      <nav className="flex items-center justify-between gap-4">
        <Button variant="ghost" onClick={() => onSelect(null)}>
          <ArrowLeft aria-hidden />
          All playlists
        </Button>
        {playlists.length > 1 && (
          <Select label="Switch playlist" value={playlistId} onChange={onSelect}>
            {playlists.map((playlist) => (
              <option key={playlist.id} value={playlist.id}>
                {playlist.title}
              </option>
            ))}
          </Select>
        )}
      </nav>

      {saved === null ? (
        <p className="py-16 text-center text-muted-foreground">
          This playlist is not saved in this browser.
        </p>
      ) : (
        <>
          <header className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h1 className="text-2xl font-semibold tracking-tight">{saved.playlist.title}</h1>
              <p className="mt-1 text-sm text-muted-foreground">
                {saved.playlist.channelTitle} ·{" "}
                {plural(saved.playlist.snapshotCount, "snapshot")}
              </p>
              {saved.playlist.description && (
                <p className="mt-2 line-clamp-3 max-w-2xl text-sm text-muted-foreground">
                  {saved.playlist.description}
                </p>
              )}
            </div>
            <div className="flex gap-2">
              {playlistId !== DEMO_PLAYLIST_ID && (
                <Button
                  variant="outline"
                  disabled={isSyncing}
                  onClick={() => onResync(playlistId)}
                >
                  <RefreshCw aria-hidden />
                  Re-sync
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                aria-label="Delete playlist"
                onClick={() => onDelete(playlistId, saved.playlist.title)}
              >
                <Trash2 aria-hidden />
              </Button>
            </div>
          </header>
          <SnapshotTracks {...saved} />
        </>
      )}
    </section>
  );
}

function SnapshotTracks({ snapshots, catalog }: PlaylistWithSnapshots) {
  // Undefined means "follow the default": the latest snapshot against the one before it.
  const [currentId, setCurrentId] = useState<number>();
  const [previousId, setPreviousId] = useState<number | null>();
  const [status, setStatus] = useState<DiffStatus | null>(null);
  const [query, setQuery] = useState("");
  const [rowLimit, setRowLimit] = useState(ROWS_PER_STEP);
  const deferredQuery = useDeferredValue(query);

  const current = snapshots.find((s) => s.id === currentId) ?? snapshots[0];
  const previous =
    previousId === undefined
      ? (snapshots[snapshots.indexOf(current) + 1] ?? null)
      : (snapshots.find((s) => s.id === previousId) ?? null);

  const diff = useMemo(
    () => diffSnapshots(current, previous, catalog),
    [current, previous, catalog]
  );
  const results = useMemo(
    () =>
      searchTracks(
        status ? diff.items.filter((item) => item.status === status) : diff.items,
        deferredQuery
      ),
    [diff, status, deferredQuery]
  );
  const terms = useMemo(() => searchTerms(deferredQuery), [deferredQuery]);

  function chooseCurrent(value: string) {
    const id = Number(value);
    setCurrentId(id === snapshots[0].id ? undefined : id);
    setPreviousId(undefined);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
        <span>Showing</span>
        <Select label="Snapshot to show" value={String(current.id)} onChange={chooseCurrent}>
          {snapshots.map((snapshot) => (
            <SnapshotOption key={snapshot.id} snapshot={snapshot} latest={snapshots[0]} />
          ))}
        </Select>
        <span>compared with</span>
        <Select
          label="Snapshot to compare with"
          value={previous ? String(previous.id) : ""}
          onChange={(value) => setPreviousId(value ? Number(value) : null)}
        >
          <option value="">Nothing</option>
          {snapshots
            .filter((snapshot) => snapshot !== current)
            .map((snapshot) => (
              <SnapshotOption key={snapshot.id} snapshot={snapshot} latest={snapshots[0]} />
            ))}
        </Select>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((filter) => (
          <button
            key={filter.label}
            type="button"
            aria-pressed={status === filter.status}
            onClick={() => setStatus(filter.status)}
            className={cn(
              "rounded-full border px-3 py-1 text-sm text-muted-foreground transition-colors hover:text-foreground",
              status === filter.status && "border-zinc-500 bg-muted text-foreground"
            )}
          >
            {filter.label} <span className="tabular-nums">{diff.counts[filter.count]}</span>
          </button>
        ))}
        <Input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search titles, artists, tags, descriptions"
          aria-label="Search tracks"
          className="h-9 sm:ml-auto sm:w-80"
        />
      </div>

      {results.length === 0 ? (
        <p className="rounded-xl border border-dashed py-12 text-center text-sm text-muted-foreground">
          {query ? `No tracks match “${query}”.` : "No tracks here."}
        </p>
      ) : (
        <ul className="divide-y overflow-hidden rounded-xl border bg-card">
          {results.slice(0, rowLimit).map((result) => (
            <TrackRow
              key={`${result.item.status}-${result.item.position}-${result.item.videoId}`}
              result={result}
              terms={terms}
            />
          ))}
        </ul>
      )}

      {results.length > rowLimit && (
        <Button
          variant="outline"
          className="w-full"
          onClick={() => setRowLimit(rowLimit + ROWS_PER_STEP)}
        >
          Show more ({results.length - rowLimit} left)
        </Button>
      )}
    </div>
  );
}

function SnapshotOption({ snapshot, latest }: { snapshot: Snapshot; latest: Snapshot }) {
  return (
    <option value={snapshot.id}>
      {format(snapshot.syncedAt, "MMM d, yyyy, h:mm a")}
      {snapshot === latest && " (latest)"}
    </option>
  );
}

interface SelectProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: React.ReactNode;
}

function Select({ label, value, onChange, children }: SelectProps) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="h-8 min-w-0 max-w-full rounded-lg border bg-card px-2 text-sm text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:max-w-xs"
    >
      {children}
    </select>
  );
}
