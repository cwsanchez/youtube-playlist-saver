import type { DiffTrackItem } from "./diff";

export interface SearchResult {
  item: DiffTrackItem;
  /** Text around the match, when a term was found only in the description. */
  descriptionSnippet: string | null;
}

export function searchTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/** Keeps the tracks where every search term appears in at least one field. */
export function searchTracks(items: DiffTrackItem[], query: string): SearchResult[] {
  const terms = searchTerms(query);
  return items.flatMap((item): SearchResult[] => {
    const { video } = item;
    const shortFields = [
      video.rawTitle,
      video.parsedArtist,
      video.parsedTrack,
      video.channelTitle,
      ...video.tags,
    ]
      .join("\n")
      .toLowerCase();
    const descriptionOnly = terms.filter((term) => !shortFields.includes(term));
    if (descriptionOnly.length === 0) return [{ item, descriptionSnippet: null }];

    const description = video.description.toLowerCase();
    if (!descriptionOnly.every((term) => description.includes(term))) return [];
    return [{ item, descriptionSnippet: snippetAround(video.description, descriptionOnly[0]) }];
  });
}

function snippetAround(text: string, term: string): string {
  const index = text.toLowerCase().indexOf(term);
  const start = Math.max(0, index - 50);
  const end = Math.min(text.length, index + term.length + 70);
  const excerpt = text.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${excerpt}${end < text.length ? "…" : ""}`;
}
