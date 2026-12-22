export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ configured: Boolean(process.env.YOUTUBE_API_KEY?.trim()) });
}
