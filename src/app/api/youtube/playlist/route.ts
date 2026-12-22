import type { NextRequest } from "next/server";
import { fetchPlaylistPage, YouTubeApiError } from "@/lib/youtube/api";
import { parseYouTubeInput } from "@/lib/youtube/parse-url";
import type { ApiErrorBody } from "@/lib/youtube/types";

function errorResponse(status: number, code: string, error: string) {
  return Response.json({ error, code } satisfies ApiErrorBody, { status });
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);

  const input = parseYouTubeInput(searchParams.get("input") ?? "");
  if (input.type === "video") {
    return errorResponse(
      400,
      "video_not_playlist",
      "That link is a single video, not a playlist. Use a playlist link that contains “list=”."
    );
  }
  if (input.type === "unknown") {
    return errorResponse(
      400,
      "invalid_input",
      "That doesn't look like a YouTube playlist. Paste a playlist link or ID."
    );
  }

  const apiKey = process.env.YOUTUBE_API_KEY?.trim();
  if (!apiKey) {
    return errorResponse(
      503,
      "missing_api_key",
      "No YouTube API key is set. Add YOUTUBE_API_KEY to .env.local and restart, or load the demo playlist."
    );
  }

  try {
    const pageToken = searchParams.get("pageToken") || undefined;
    return Response.json(await fetchPlaylistPage(apiKey, input.id, pageToken));
  } catch (error) {
    if (error instanceof YouTubeApiError) {
      return errorResponse(error.status, error.code, error.message);
    }
    console.error(error);
    return errorResponse(500, "internal_error", "Something went wrong while reading the playlist.");
  }
}
