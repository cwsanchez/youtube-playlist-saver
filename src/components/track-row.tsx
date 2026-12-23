import { useState } from "react";
import { format } from "date-fns";
import { ChevronRight } from "lucide-react";
import { ExternalLink } from "@/components/external-link";
import { Thumbnail } from "@/components/thumbnail";
import {
  ArchiveLinks,
  EditTrackForm,
  NotInWaybackNote,
  RecoveryBadge,
  TryWaybackButton,
} from "@/components/track-recovery";
import { Badge } from "@/components/ui/badge";
import type { DiffTrackItem } from "@/lib/diff";
import { formatDuration } from "@/lib/format";
import { buildSearchLinks, type ParseSource, type SearchLinks } from "@/lib/music-parser";
import { needsTitleRecovery } from "@/lib/recovery-links";
import type { SearchResult } from "@/lib/search";
import { cn } from "@/lib/utils";
import { isStubTitle, type Availability } from "@/lib/youtube/types";

const AVAILABILITY_LABEL: Record<Availability, string> = {
  available: "Active",
  deleted: "Deleted",
  private: "Private",
  unavailable: "Unavailable",
};

const SEARCH_SITES: { key: keyof SearchLinks; label: string }[] = [
  { key: "spotify", label: "Spotify" },
  { key: "appleMusic", label: "Apple Music" },
  { key: "youtube", label: "YouTube" },
  { key: "soundcloud", label: "SoundCloud" },
];

const PARSE_SOURCE_LABEL: Record<ParseSource, string> = {
  "topic-channel": "Topic channel",
  "description-auto-generated": "YouTube Music credits",
  "description-credits": "Credits in the description",
  "title-separator": "Video title",
  "title-fallback": "Video title and channel name",
  manual: "Your edit",
};

interface TrackRowProps {
  result: SearchResult;
  terms: string[];
}

export function TrackRow({ result: { item, descriptionSnippet }, terms }: TrackRowProps) {
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const { video, recovery } = item;

  const isUnknown = isStubTitle(video.rawTitle);
  const track = video.parsedTrack ?? video.rawTitle;
  const name = video.parsedArtist ? `${video.parsedArtist} — ${track}` : track;
  const links = buildSearchLinks(video.parsedArtist, track);

  return (
    <li className="flex gap-3 p-3 sm:gap-4 sm:px-4">
      <span className="w-6 shrink-0 pt-0.5 text-right text-sm text-muted-foreground tabular-nums">
        {item.position + 1}
      </span>
      <Thumbnail
        src={video.thumbnailUrl}
        className={cn(
          "w-20 self-start sm:w-28",
          item.status === "deleted_or_private" && "opacity-60"
        )}
      />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <p className="min-w-0 font-semibold wrap-anywhere">
            <Highlight text={name} terms={terms} />
          </p>
          <div className="flex shrink-0 flex-wrap items-center gap-3">
            {recovery && <RecoveryBadge recovery={recovery} />}
            <StatusBadge item={item} />
            <span className="text-sm text-muted-foreground tabular-nums sm:w-14 sm:text-right">
              {formatDuration(video.durationSeconds)}
            </span>
          </div>
        </div>

        {isUnknown ? (
          <p className="text-sm text-muted-foreground">
            Already gone at the first sync, so its original title is unknown.
          </p>
        ) : (
          <p className="text-sm text-muted-foreground wrap-anywhere">
            {video.rawTitle !== name && (
              <>
                <Highlight text={video.rawTitle} terms={terms} /> ·{" "}
              </>
            )}
            <Highlight text={video.channelTitle || "Unknown channel"} terms={terms} />
          </p>
        )}

        {recovery?.notes && (
          <p className="text-sm text-muted-foreground wrap-anywhere">Notes: {recovery.notes}</p>
        )}

        {descriptionSnippet && (
          <p className="border-l-2 border-amber-400/60 pl-2 text-sm wrap-anywhere">
            <span className="text-amber-300">Found in description: </span>
            <Highlight text={descriptionSnippet} terms={terms} />
          </p>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 text-xs text-muted-foreground">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
            className="flex items-center gap-1 hover:text-foreground"
          >
            <ChevronRight
              className={cn("size-3.5 transition-transform", expanded && "rotate-90")}
              aria-hidden
            />
            Description
          </button>
          <button
            type="button"
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
            className="hover:text-foreground"
          >
            {item.availability === "available" ? "Edit" : "Edit Title / Artist"}
          </button>
          {needsTitleRecovery(item) &&
            (video.recoveryStatus === "none" ? (
              <NotInWaybackNote />
            ) : (
              <TryWaybackButton videoId={item.videoId} />
            ))}
          {!isUnknown && (
            <span className="flex flex-wrap gap-x-3">
              <span>Find elsewhere:</span>
              {SEARCH_SITES.map(({ key, label }) => (
                <ExternalLink key={key} href={links[key]}>
                  {label}
                </ExternalLink>
              ))}
            </span>
          )}
          {(isUnknown || item.availability !== "available") && (
            <ArchiveLinks videoId={item.videoId} />
          )}
        </div>

        {editing && <EditTrackForm video={video} onClose={() => setEditing(false)} />}
        {expanded && <TrackDetails item={item} terms={terms} />}
      </div>
    </li>
  );
}

function StatusBadge({ item }: { item: DiffTrackItem }) {
  switch (item.status) {
    case "active":
      return <Badge className="bg-emerald-400/10 text-emerald-300">Active</Badge>;
    case "newly_added":
      return <Badge className="bg-sky-400/10 text-sky-300">Newly Added</Badge>;
    case "removed_from_playlist":
      return <Badge className="bg-amber-400/10 text-amber-300">Removed</Badge>;
    case "deleted_or_private":
      return (
        <Badge className="bg-rose-400/10 text-rose-300">
          {item.newlyUnavailable && "Newly "}
          {AVAILABILITY_LABEL[item.availability]}
        </Badge>
      );
  }
}

function TrackDetails({ item, terms }: { item: DiffTrackItem; terms: string[] }) {
  const { video } = item;
  const details: [string, React.ReactNode][] = [
    [
      "Video ID",
      <ExternalLink key="id" href={`https://www.youtube.com/watch?v=${video.videoId}`}>
        {video.videoId}
      </ExternalLink>,
    ],
    ["Tags", video.tags.length > 0 && <Highlight text={video.tags.join(", ")} terms={terms} />],
    [
      "Artist and track from",
      video.parsedTrack &&
        `${PARSE_SOURCE_LABEL[video.parseSource]} (${video.parseConfidence} confidence)`,
    ],
    ["Published", formatDay(video.publishedAt)],
    ["Added to playlist", formatDay(item.addedToPlaylistAt)],
    ["Last seen available", formatDay(video.lastKnownAvailableAt)],
    ["Views", video.viewCount?.toLocaleString("en-US")],
    ["Likes", video.likeCount?.toLocaleString("en-US")],
  ];

  return (
    <div className="mt-2 space-y-4 rounded-lg bg-background/60 p-3 text-sm">
      <p className="max-h-96 overflow-y-auto whitespace-pre-wrap wrap-anywhere">
        {video.description ? (
          <Highlight text={video.description} terms={terms} />
        ) : (
          <span className="text-muted-foreground">No description.</span>
        )}
      </p>
      <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[auto_1fr]">
        {details.map(
          ([label, value]) =>
            value && (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="wrap-anywhere">{value}</dd>
              </div>
            )
        )}
      </dl>
    </div>
  );
}

function formatDay(iso: string | null): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? iso : format(parsed, "MMM d, yyyy");
}

function Highlight({ text, terms }: { text: string; terms: string[] }) {
  if (terms.length === 0) return text;
  const escaped = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // Splitting on a capture group puts every match at an odd index.
  return text.split(new RegExp(`(${escaped.join("|")})`, "gi")).map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="rounded-sm bg-amber-300/25 text-inherit">
        {part}
      </mark>
    ) : (
      part
    )
  );
}
