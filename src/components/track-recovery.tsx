import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { ExternalLink } from "@/components/external-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatRetryTime, useArchiveGate } from "@/hooks/use-archive-gate";
import { whileLookingUp } from "@/lib/archive-gate";
import { saveManualRecovery, type CatalogVideo, type RecoveryMetadata } from "@/lib/db";
import { recoverFromWayback } from "@/lib/recovery";
import { buildRecoveryLinks, type RecoveryLinks } from "@/lib/recovery-links";
import { isStubTitle } from "@/lib/youtube/types";

const ARCHIVE_SITES: { key: keyof RecoveryLinks; label: string }[] = [
  { key: "wayback", label: "Wayback" },
  { key: "filmot", label: "Filmot" },
  { key: "quiteAPlaylist", label: "Quite a Playlist" },
  { key: "google", label: "Google" },
  { key: "reddit", label: "Reddit" },
  { key: "duckDuckGo", label: "DuckDuckGo" },
];

export function ArchiveLinks({ videoId }: { videoId: string }) {
  const links = buildRecoveryLinks(videoId);
  return (
    <span className="flex flex-wrap gap-x-3">
      <span>Search archives:</span>
      {ARCHIVE_SITES.map(({ key, label }) => (
        <ExternalLink key={key} href={links[key]}>
          {label}
        </ExternalLink>
      ))}
    </span>
  );
}

export function RecoveryBadge({ recovery }: { recovery: RecoveryMetadata }) {
  if (recovery.source === "manual") {
    return <Badge className="bg-violet-400/10 text-violet-300">Manual Edit</Badge>;
  }
  return (
    <Badge className="bg-teal-400/10 text-teal-300">
      {recovery.archiveUrl ? (
        <ExternalLink href={recovery.archiveUrl}>Recovered (Wayback)</ExternalLink>
      ) : (
        "Recovered (Wayback)"
      )}
    </Badge>
  );
}

/** Replaces the lookup button once the archive is known to have nothing. */
export function NotInWaybackNote() {
  return <span title="The archive has no copy with a readable title.">Not in Wayback</span>;
}

/** Hits and misses need no message here: saving them updates the whole row. */
export function TryWaybackButton({ videoId }: { videoId: string }) {
  const [isChecking, setIsChecking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const { isLookingUp, retryAt } = useArchiveGate();
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  async function handleClick() {
    const { signal } = (controller.current = new AbortController());
    setIsChecking(true);
    setMessage(null);
    try {
      const outcome = await whileLookingUp(() => recoverFromWayback(videoId, signal));
      if (outcome.status === "failed") setMessage(outcome.error);
      setIsChecking(false);
    } catch {
      // Aborted because the row is gone.
    }
  }

  return (
    <span className="flex items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={isLookingUp || retryAt !== null}
        onClick={handleClick}
      >
        {isChecking && <Loader2 className="animate-spin" aria-hidden />}
        {isChecking ? "Checking Wayback…" : "Try Wayback"}
      </Button>
      {(message || retryAt !== null) && (
        <span role="status" className="text-amber-300">
          {[message, retryAt !== null && formatRetryTime(retryAt)].filter(Boolean).join(" ")}
        </span>
      )}
    </span>
  );
}

export function EditTrackForm({ video, onClose }: { video: CatalogVideo; onClose: () => void }) {
  const [artist, setArtist] = useState(video.parsedArtist ?? "");
  const [track, setTrack] = useState(video.parsedTrack ?? "");
  const [rawTitle, setRawTitle] = useState(isStubTitle(video.rawTitle) ? "" : video.rawTitle);
  const [notes, setNotes] = useState(video.recovery?.notes ?? "");
  const [isSaving, setIsSaving] = useState(false);

  const fields = [
    { label: "Artist", value: artist, onChange: setArtist },
    { label: "Track", value: track, onChange: setTrack },
    { label: "Raw Title", value: rawTitle, onChange: setRawTitle },
    { label: "Notes", value: notes, onChange: setNotes },
  ];
  const isBlank = fields.every(({ value }) => !value.trim());

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setIsSaving(true);
    try {
      await saveManualRecovery(video.videoId, { artist, track, rawTitle, notes });
      onClose();
    } catch {
      toast.error("Could not save the edit. Check that this browser allows site storage.");
      setIsSaving(false);
    }
  }

  return (
    <form
      aria-label="Edit title and artist"
      onSubmit={handleSubmit}
      className="mt-2 grid gap-3 rounded-lg bg-background/60 p-3 sm:grid-cols-2"
    >
      {fields.map(({ label, value, onChange }) => (
        <label key={label} className="space-y-1 text-xs text-muted-foreground">
          <span>{label}</span>
          <Input value={value} onChange={(event) => onChange(event.target.value)} />
        </label>
      ))}
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" size="sm" disabled={isSaving || isBlank}>
          Save
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
