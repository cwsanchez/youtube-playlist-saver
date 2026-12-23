import { useDeferredValue, useMemo, useState } from "react";
import { format } from "date-fns";
import { useLiveQuery } from "dexie-react-hooks";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Download,
  FileJson,
  FileSpreadsheet,
  History,
  Loader2,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { ImportDropzone } from "@/components/import-dropzone";
import { TrackRow } from "@/components/track-row";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatRetryTime, useArchiveGate } from "@/hooks/use-archive-gate";
import { useBatchRecovery, type BatchRecoveryState } from "@/hooks/use-batch-recovery";
import {
  exportToBackupJson,
  mergeComparisonCatalogs,
  parseImportedFile,
  restorePlaylistBackup,
  type ImportedComparison,
} from "@/lib/backup";
import {
  getPlaylistWithSnapshots,
  loadCatalog,
  type PlaylistWithSnapshots,
  type PlaylistWithStats,
  type Snapshot,
} from "@/lib/db";
import { DEMO_PLAYLIST_ID } from "@/lib/demo-data";
import { diffSnapshots, type DiffCounts, type DiffStatus, type DiffTrackItem } from "@/lib/diff";
import {
  downloadBlob,
  exportToCsv,
  exportToXlsx,
  makeExportFilename,
  MIME_TYPES,
  type ExportScope,
} from "@/lib/export";
import { plural } from "@/lib/format";
import { needsTitleRecovery } from "@/lib/recovery-links";
import { searchTerms, searchTracks } from "@/lib/search";
import { cn } from "@/lib/utils";

const PAGE_SIZE_OPTIONS = [25, 50, 100, 200] as const;
const DEFAULT_PAGE_SIZE = 50;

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
          <SnapshotTracks {...saved} onSelectPlaylist={onSelect} />
        </>
      )}
    </section>
  );
}

interface SnapshotTracksProps extends PlaylistWithSnapshots {
  onSelectPlaylist: (id: string) => void;
}

function SnapshotTracks({ playlist, snapshots, catalog, onSelectPlaylist }: SnapshotTracksProps) {
  // Undefined means "follow the default": the latest snapshot against the one before it.
  const [currentId, setCurrentId] = useState<number>();
  const [previousId, setPreviousId] = useState<number | null>();
  const [status, setStatus] = useState<DiffStatus | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [isExportingXlsx, setIsExportingXlsx] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<"compare" | "restore">("compare");
  const [importError, setImportError] = useState<string | null>(null);
  const [importedComparison, setImportedComparison] = useState<ImportedComparison | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);

  const deferredQuery = useDeferredValue(query);

  const current = snapshots.find((s) => s.id === currentId) ?? snapshots[0];
  const savedPrevious =
    previousId === undefined
      ? (snapshots[snapshots.indexOf(current) + 1] ?? null)
      : (snapshots.find((s) => s.id === previousId) ?? null);

  const effectivePrevious = importedComparison ? importedComparison.snapshot : savedPrevious;
  // Imported videos may not be in any snapshot here, so read edits made to them separately.
  const editedImports = useLiveQuery(
    () => importedComparison && loadCatalog([...importedComparison.catalog.keys()]),
    [importedComparison]
  );
  const effectiveCatalog = useMemo(
    () =>
      importedComparison
        ? mergeComparisonCatalogs(
            new Map([...(editedImports ?? []), ...catalog]),
            importedComparison.catalog
          )
        : catalog,
    [catalog, editedImports, importedComparison]
  );

  const diff = useMemo(
    () => diffSnapshots(current, effectivePrevious, effectiveCatalog),
    [current, effectivePrevious, effectiveCatalog]
  );
  const results = useMemo(
    () =>
      searchTracks(
        status ? diff.items.filter((item) => item.status === status) : diff.items,
        deferredQuery
      ),
    [diff, status, deferredQuery]
  );
  const missingTitleIds = useMemo(() => {
    const unchecked = diff.items.filter(
      (item) => needsTitleRecovery(item) && item.video.recoveryStatus !== "none"
    );
    return [...new Set(unchecked.map((item) => item.videoId))];
  }, [diff]);
  const batch = useBatchRecovery();
  const terms = useMemo(() => searchTerms(deferredQuery), [deferredQuery]);

  const isFiltered = status !== null || query.trim().length > 0;
  const totalPages = Math.max(1, Math.ceil(results.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const startIndex = (currentPage - 1) * pageSize;
  const pageResults = results.slice(startIndex, startIndex + pageSize);
  const rangeStart = results.length === 0 ? 0 : startIndex + 1;
  const rangeEnd = Math.min(results.length, startIndex + pageSize);
  const showPagination = results.length > pageSize || results.length > PAGE_SIZE_OPTIONS[0];

  const comparedAgainstLabel = importedComparison
    ? importedComparison.syncedAt
      ? `${importedComparison.fileName} (${importedComparison.syncedAt})`
      : importedComparison.fileName
    : (savedPrevious?.syncedAt ?? null);

  function chooseCurrent(value: string) {
    const id = Number(value);
    setCurrentId(id === snapshots[0].id ? undefined : id);
    setPreviousId(undefined);
    setPage(1);
  }

  function choosePrevious(value: string) {
    setImportedComparison(null);
    setPreviousId(value ? Number(value) : null);
    setPage(1);
  }

  function handleStatusChange(nextStatus: DiffStatus | null) {
    setStatus(nextStatus);
    setPage(1);
  }

  function handleQueryChange(nextQuery: string) {
    setQuery(nextQuery);
    setPage(1);
  }

  function handlePageSizeChange(value: string) {
    setPageSize(Number(value));
    setPage(1);
  }

  async function handleExportXlsx(items: DiffTrackItem[], scope: ExportScope) {
    setIsExportingXlsx(true);
    try {
      const bytes = await exportToXlsx({
        playlist,
        items,
        currentSnapshotSyncedAt: current.syncedAt,
        comparedAgainstSyncedAt: comparedAgainstLabel,
        scope,
      });
      const suffix = scope === "Filtered view" ? "filtered" : "";
      const filename = makeExportFilename(playlist.title, "xlsx", suffix);
      downloadBlob(bytes as unknown as BlobPart, filename, MIME_TYPES.xlsx);
      toast.success(`Exported ${plural(items.length, "track")} to ${filename}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to generate .xlsx export.");
    } finally {
      setIsExportingXlsx(false);
    }
  }

  function handleExportCsv(items: DiffTrackItem[], scope: ExportScope) {
    const csv = exportToCsv(items);
    const suffix = scope === "Filtered view" ? "filtered" : "";
    const filename = makeExportFilename(playlist.title, "csv", suffix);
    downloadBlob(csv, filename, MIME_TYPES.csv);
    toast.success(`Exported ${plural(items.length, "track")} to ${filename}`);
  }

  function handleBackupJson() {
    const json = exportToBackupJson({ playlist, snapshots, catalog });
    const filename = makeExportFilename(playlist.title, "json", "backup");
    downloadBlob(json, filename, MIME_TYPES.json);
    toast.success(`Saved backup to ${filename}`);
  }

  async function handleFileLoaded(fileName: string, content: string) {
    setImportError(null);
    if (importMode === "restore") {
      setIsRestoring(true);
      try {
        const parsed = parseImportedFile(fileName, content);
        if (!parsed.backup) {
          throw new Error("Only .json backup files can be restored into the library.");
        }
        const restored = await restorePlaylistBackup(parsed.backup);
        setImportedComparison(null);
        setImportOpen(false);
        setPage(1);
        toast.success(
          `Restored “${restored.title}” (${plural(restored.snapshotCount, "snapshot")})`
        );
        onSelectPlaylist(restored.id);
      } catch (error) {
        setImportError(error instanceof Error ? error.message : "Could not restore backup.");
      } finally {
        setIsRestoring(false);
      }
      return;
    }

    try {
      const parsed = parseImportedFile(fileName, content);
      setImportedComparison(parsed);
      setPage(1);
      setImportOpen(false);
      toast.success(`Comparing against ${fileName}`);
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "Could not read imported file.");
    }
  }

  async function handleRestoreImportedBackup() {
    if (!importedComparison?.backup) return;
    setIsRestoring(true);
    try {
      const restored = await restorePlaylistBackup(importedComparison.backup);
      setImportedComparison(null);
      setImportOpen(false);
      setPage(1);
      toast.success(
        `Restored “${restored.title}” (${plural(restored.snapshotCount, "snapshot")})`
      );
      onSelectPlaylist(restored.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not restore backup.");
    } finally {
      setIsRestoring(false);
    }
  }

  const filteredItems = results.map((r) => r.item);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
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
            value={importedComparison ? "" : savedPrevious ? String(savedPrevious.id) : ""}
            onChange={choosePrevious}
          >
            <option value="">{importedComparison ? "Imported file (active)" : "Nothing"}</option>
            {snapshots
              .filter((snapshot) => snapshot !== current)
              .map((snapshot) => (
                <SnapshotOption key={snapshot.id} snapshot={snapshot} latest={snapshots[0]} />
              ))}
          </Select>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={importOpen}
          onClick={() => {
            setImportError(null);
            setImportOpen((open) => !open);
          }}
        >
          <Upload aria-hidden />
          Import / Compare Export
        </Button>
      </div>

      {importOpen && (
        <div className="space-y-3 rounded-xl border bg-card p-4">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Import mode">
            <button
              type="button"
              aria-pressed={importMode === "compare"}
              onClick={() => {
                setImportMode("compare");
                setImportError(null);
              }}
              className={cn(
                "rounded-full border px-3 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground",
                importMode === "compare" && "border-zinc-500 bg-muted text-foreground"
              )}
            >
              Compare Against Current Playlist (.json / .csv)
            </button>
            <button
              type="button"
              aria-pressed={importMode === "restore"}
              onClick={() => {
                setImportMode("restore");
                setImportError(null);
              }}
              className={cn(
                "rounded-full border px-3 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground",
                importMode === "restore" && "border-zinc-500 bg-muted text-foreground"
              )}
            >
              Restore / Import into Library (.json)
            </button>
          </div>
          <ImportDropzone
            accept={importMode === "restore" ? ".json" : ".json,.csv"}
            title={
              importMode === "restore"
                ? "Restore a .json backup into your library"
                : "Compare against a previous .json or .csv export"
            }
            description={
              importMode === "restore"
                ? "Imports the playlist, snapshots, and catalog without overwriting newer saved metadata."
                : "Diffs the current snapshot against the imported export so deleted tracks show their last-known metadata."
            }
            buttonLabel={
              isRestoring
                ? "Restoring…"
                : importMode === "restore"
                  ? "Choose .json backup"
                  : "Choose .json or .csv"
            }
            disabled={isRestoring}
            error={importError}
            onFileLoaded={handleFileLoaded}
          />
        </div>
      )}

      {importedComparison && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-400/30 bg-sky-400/10 px-4 py-2.5 text-sm"
        >
          <p className="text-sky-100">
            Comparing current snapshot vs imported file:{" "}
            <span className="font-medium">{importedComparison.fileName}</span>{" "}
            <span className="text-sky-200/80">
              ({formatComparisonSummary(importedComparison)})
            </span>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {importedComparison.backup && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isRestoring}
                onClick={handleRestoreImportedBackup}
              >
                <Download aria-hidden />
                {isRestoring ? "Restoring…" : "Restore into Library"}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setImportedComparison(null);
                setPage(1);
              }}
            >
              <X aria-hidden />
              Clear comparison
            </Button>
          </div>
        </div>
      )}

      <div
        role="toolbar"
        aria-label="Export options"
        className="flex flex-wrap items-center gap-2 rounded-xl border bg-card/50 px-3 py-2"
      >
        {isFiltered ? (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isExportingXlsx || filteredItems.length === 0}
              onClick={() => handleExportXlsx(filteredItems, "Filtered view")}
            >
              {isExportingXlsx ? (
                <Loader2 className="animate-spin" aria-hidden />
              ) : (
                <FileSpreadsheet aria-hidden />
              )}
              {isExportingXlsx
                ? "Exporting…"
                : `Export Filtered .xlsx (${filteredItems.length.toLocaleString("en-US")})`}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={filteredItems.length === 0}
              onClick={() => handleExportCsv(filteredItems, "Filtered view")}
            >
              <Download aria-hidden />
              Export Filtered .csv ({filteredItems.length.toLocaleString("en-US")})
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isExportingXlsx}
              onClick={() => handleExportXlsx(diff.items, "All tracks")}
            >
              <FileSpreadsheet aria-hidden />
              Export All .xlsx
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => handleExportCsv(diff.items, "All tracks")}
            >
              <Download aria-hidden />
              Export All .csv
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isExportingXlsx}
              onClick={() => handleExportXlsx(diff.items, "All tracks")}
            >
              {isExportingXlsx ? (
                <Loader2 className="animate-spin" aria-hidden />
              ) : (
                <FileSpreadsheet aria-hidden />
              )}
              {isExportingXlsx ? "Exporting…" : "Export .xlsx"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => handleExportCsv(diff.items, "All tracks")}
            >
              <Download aria-hidden />
              Export .csv
            </Button>
          </>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleBackupJson}
          className="sm:ml-auto"
        >
          <FileJson aria-hidden />
          Backup .json
        </Button>
      </div>

      {(missingTitleIds.length > 0 || batch.state) && (
        <RecoverMissingBanner
          missingTitleCount={missingTitleIds.length}
          state={batch.state}
          onStart={() => batch.start(missingTitleIds)}
          onCancel={batch.cancel}
        />
      )}

      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((filter) => (
          <button
            key={filter.label}
            type="button"
            aria-pressed={status === filter.status}
            onClick={() => handleStatusChange(filter.status)}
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
          onChange={(event) => handleQueryChange(event.target.value)}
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
          {pageResults.map((result) => (
            <TrackRow
              key={`${result.item.status}-${result.item.position}-${result.item.videoId}`}
              result={result}
              terms={terms}
            />
          ))}
        </ul>
      )}

      {showPagination && (
        <nav
          aria-label="Track pagination"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card/50 px-4 py-2.5 text-sm"
        >
          <p className="text-muted-foreground tabular-nums">
            Showing {rangeStart.toLocaleString("en-US")}–{rangeEnd.toLocaleString("en-US")} of{" "}
            {results.length.toLocaleString("en-US")} tracks
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <span>Per page</span>
              <Select
                label="Tracks per page"
                value={String(pageSize)}
                onChange={handlePageSizeChange}
              >
                {PAGE_SIZE_OPTIONS.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </Select>
            </label>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label="First page"
                disabled={currentPage <= 1}
                onClick={() => setPage(1)}
              >
                <ChevronsLeft aria-hidden />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={currentPage <= 1}
                onClick={() => setPage(currentPage - 1)}
              >
                <ChevronLeft aria-hidden />
                Previous
              </Button>
              <span className="px-2 text-xs text-muted-foreground tabular-nums">
                Page {currentPage.toLocaleString("en-US")} of{" "}
                {totalPages.toLocaleString("en-US")}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={currentPage >= totalPages}
                onClick={() => setPage(currentPage + 1)}
              >
                Next
                <ChevronRight aria-hidden />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label="Last page"
                disabled={currentPage >= totalPages}
                onClick={() => setPage(totalPages)}
              >
                <ChevronsRight aria-hidden />
              </Button>
            </div>
          </div>
        </nav>
      )}
    </div>
  );
}

interface RecoverMissingBannerProps {
  missingTitleCount: number;
  state: BatchRecoveryState | null;
  onStart: () => void;
  onCancel: () => void;
}

function RecoverMissingBanner({
  missingTitleCount,
  state,
  onStart,
  onCancel,
}: RecoverMissingBannerProps) {
  const { isLookingUp, retryAt } = useArchiveGate();
  return (
    <section
      aria-label="Recover missing titles"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-teal-400/30 bg-teal-400/10 px-4 py-2.5 text-sm"
    >
      <p role="status" className="text-teal-100 tabular-nums">
        {state
          ? formatBatchStatus(state)
          : `${plural(missingTitleCount, "track")} disappeared before the title was saved.`}
        {retryAt !== null && ` ${formatRetryTime(retryAt)}`}
      </p>
      {state?.running ? (
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          <X aria-hidden />
          Cancel
        </Button>
      ) : (
        missingTitleCount > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isLookingUp || retryAt !== null}
            onClick={onStart}
          >
            <History aria-hidden />
            Recover Missing ({missingTitleCount.toLocaleString("en-US")})
          </Button>
        )
      )}
    </section>
  );
}

function formatBatchStatus({ progress, stopped }: BatchRecoveryState): string {
  const { checked, total, recovered, failed } = progress;
  return [
    `Checked ${checked.toLocaleString("en-US")} / ${total.toLocaleString("en-US")}`,
    `${recovered.toLocaleString("en-US")} recovered`,
    failed > 0 && `${failed.toLocaleString("en-US")} could not be checked`,
    stopped,
  ]
    .filter(Boolean)
    .join(" · ");
}

function formatComparisonSummary(imported: ImportedComparison): string {
  const parts: string[] = [];
  if (imported.syncedAt) {
    const parsed = new Date(imported.syncedAt);
    if (!Number.isNaN(parsed.getTime())) {
      parts.push(format(parsed, "MMM d, yyyy, h:mm a"));
    }
  }
  parts.push(plural(imported.trackCount, "track"));
  return parts.join(" · ");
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
