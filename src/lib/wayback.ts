/** Body of every GET /api/youtube/recover response. */
export interface RecoverResponse {
  found: boolean;
  videoId: string;
  recoveredTitle?: string;
  recoveredChannel?: string;
  waybackUrl?: string;
  snapshotTimestamp?: string;
  source: "wayback" | "none";
  /** Why a lookup that worked found nothing. Absent when `error` is set. */
  reason?: "no-capture" | "no-title";
  error?: string;
  /** Set with a 429 or 503: how long to leave the archive alone. */
  retryAfterSeconds?: number;
}

export interface WaybackSnapshot {
  timestamp: string;
  originalUrl: string;
  /** Compressed size in bytes. */
  length: number;
}

export function isVideoId(value: string): boolean {
  return /^[a-zA-Z0-9_-]{11}$/.test(value);
}

// --- URLs ---------------------------------------------------------------------

/** Asks for every capture; the limit only bounds the most archived videos of all. */
export function cdxUrl(videoId: string): string {
  return `https://web.archive.org/cdx/search/cdx?url=youtube.com/watch?v=${videoId}&output=json&filter=statuscode:200&collapse=digest&limit=5000`;
}

/** The archived page as captured, without the Wayback toolbar. */
export function rawSnapshotUrl({ timestamp, originalUrl }: WaybackSnapshot): string {
  return `https://web.archive.org/web/${timestamp}id_/${originalUrl}`;
}

export function snapshotPageUrl(videoId: string, timestamp: string): string {
  return `https://web.archive.org/web/${timestamp}/https://www.youtube.com/watch?v=${videoId}`;
}

/** Seconds to wait, from a Retry-After header holding seconds or an HTTP date. */
export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = /^\s*\d+\s*$/.test(header)
    ? Number(header)
    : Math.ceil((Date.parse(header) - Date.now()) / 1000);
  return Number.isNaN(seconds) ? undefined : Math.max(1, seconds);
}

// --- CDX index ----------------------------------------------------------------

/** Captures from this date on were often unreadable (HTTP 503) in December 2026. */
const UNRELIABLE_SINCE = "20261101";

/**
 * Reads a CDX JSON response (a header row, then one row per capture), best capture first:
 * the largest, because captures of "Video unavailable" pages are small, then the newest.
 */
export function parseCdxSnapshots(rows: unknown, videoId: string): WaybackSnapshot[] {
  if (!Array.isArray(rows)) throw new Error("Unexpected CDX response.");
  const [header, ...captures] = rows;
  if (!Array.isArray(header)) return [];
  const timestampCol = header.indexOf("timestamp");
  const originalCol = header.indexOf("original");
  const lengthCol = header.indexOf("length");

  return captures
    .map((row) => ({
      timestamp: String(row?.[timestampCol]),
      originalUrl: String(row?.[originalCol]),
      length: Number(row?.[lengthCol]) || 0,
    }))
    .filter(
      ({ timestamp, originalUrl }) =>
        /^\d{14}$/.test(timestamp) && watchedVideoId(originalUrl) === videoId
    )
    .sort(
      (a, b) =>
        Number(a.timestamp >= UNRELIABLE_SINCE) - Number(b.timestamp >= UNRELIABLE_SINCE) ||
        b.length - a.length ||
        b.timestamp.localeCompare(a.timestamp)
    );
}

/**
 * The CDX index ignores case but video IDs do not, so it also returns other videos.
 * Early captures percent-encode the query: "/watch%3Fv%3D...".
 */
function watchedVideoId(url: string): string | undefined {
  const decoded = url.replace(/%(?:3F|3D|26)/gi, decodeURIComponent);
  return decoded.match(/[?&]v=([\w-]+)/)?.[1];
}

// --- Archived HTML ------------------------------------------------------------

/** Reads at most `maxBytes` of a response, then drops the connection. */
export async function readCapped(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let remaining = maxBytes;
  while (remaining > 0) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value.subarray(0, remaining), { stream: true });
    remaining -= value.byteLength;
  }
  await reader.cancel().catch(() => {});
  return text;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  nbsp: " ",
};

export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(?:#x([\da-f]+)|#(\d+)|([a-z]+));/gi, (entity, hex, decimal, name) => {
    if (name) return NAMED_ENTITIES[name.toLowerCase()] ?? entity;
    const codePoint = hex ? parseInt(hex, 16) : parseInt(decimal, 10);
    return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
  });
}

const GENERIC_TITLES = new Set([
  "",
  "youtube",
  "- youtube",
  "broadcast yourself.",
  "deleted video",
  "private video",
  "unavailable video",
  "video unavailable",
  "sign in - google accounts",
  "before you continue to youtube",
  "wayback machine",
]);

/** True for titles that describe YouTube or the archive instead of a video. */
export function isGenericTitle(title: string): boolean {
  return GENERIC_TITLES.has(title.trim().toLowerCase());
}

/** The video's title, or null when the page only has generic ones. */
export function extractTitle(html: string): string | null {
  const pageTitle = html.match(/<title\b[^>]*>([^<]*)<\/title>/i)?.[1];
  const candidates = [
    findContent(html, "meta", "property", "og:title"),
    // Before 2010 the site name came first: "YouTube - Title".
    pageTitle && cleanText(pageTitle).replace(/^YouTube\s*-\s+/i, ""),
    // Last, because 2006 pages removed its spaces: "Meatthezoo".
    findContent(html, "meta", "name", "title"),
  ];
  return (
    candidates
      .map((title) => cleanText(title ?? "").replace(/\s*- YouTube$/i, ""))
      .find((title) => !isGenericTitle(title)) ?? null
  );
}

export function extractChannel(html: string): string | null {
  const channel =
    findContent(html, "link", "itemprop", "name") ??
    findJsonString(html, "ownerChannelName") ??
    findJsonString(html, "author");
  return cleanText(channel ?? "") || null;
}

/** The content of the first `<tag attribute="value" content="...">`, in any attribute order. */
function findContent(html: string, tag: string, attribute: string, value: string) {
  const tags = html.match(new RegExp(`<${tag}\\b(?:"[^"]*"|'[^']*'|[^'">])*>`, "gi")) ?? [];
  return tags.map(parseAttributes).find((attrs) => attrs.get(attribute)?.toLowerCase() === value)
    ?.get("content");
}

function parseAttributes(tag: string): Map<string, string> {
  const pairs = tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g);
  return new Map(
    Array.from(pairs, ([, name, double, single, bare]) => [
      name.toLowerCase(),
      double ?? single ?? bare,
    ])
  );
}

function findJsonString(html: string, key: string): string | undefined {
  const literal = html.match(new RegExp(`"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`))?.[1];
  if (!literal) return undefined;
  try {
    return JSON.parse(literal);
  } catch {
    return undefined;
  }
}

/** Decodes entities, drops the direction marks old pages wrapped titles in, and trims. */
function cleanText(text: string): string {
  return decodeHtmlEntities(text)
    .replace(/[‎‏‪-‮]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
