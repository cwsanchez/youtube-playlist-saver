import type { ParsedInput } from "./types";

const PLAYLIST_ID_PATTERNS = [
  /[?&]list=([a-zA-Z0-9_-]+)/,
  // Bare playlist ID. Exactly 11 characters is a video ID, even if it starts with "PL".
  /^(?!.{11}$)((?:PL|UU|FL|OL|RD|LL)[a-zA-Z0-9_-]+)$/,
];

const VIDEO_ID_PATTERNS = [
  /(?:youtube\.com\/watch\?.*v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/v\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
  /^([a-zA-Z0-9_-]{11})$/,
];

export function parseYouTubeInput(input: string): ParsedInput {
  const trimmed = input.trim();

  for (const pattern of PLAYLIST_ID_PATTERNS) {
    const match = trimmed.match(pattern);
    if (match) return { type: "playlist", id: match[1] };
  }

  for (const pattern of VIDEO_ID_PATTERNS) {
    const match = trimmed.match(pattern);
    if (match) return { type: "video", id: match[1] };
  }

  return { type: "unknown", id: trimmed };
}
