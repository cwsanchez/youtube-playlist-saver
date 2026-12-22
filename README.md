# YouTube Playlist Saver

Keep a record of your YouTube playlists that survives deleted videos.

When a video disappears, YouTube replaces it with "Deleted video" and you can no longer tell what it was. This app saves each video's title, description and other details in your browser, then compares syncs to show what was deleted, made private, removed or added.

## Features

- **Sync public and unlisted playlists** of any size, with live progress and cancel.
- **Preserved metadata.** A video that disappears never overwrites the title and description you already saved.
- **Snapshot comparison.** Every sync is a snapshot, and you can compare any two.
- **Music parsing.** Works out artist and track from YouTube Music credits, `- Topic` channels, video titles, or credits in the description. The original title is always kept.
- **Search** across titles, artists, channels, tags and full descriptions.
- **Find elsewhere** links to Spotify, Apple Music, YouTube and SoundCloud.
- **Demo playlist** that shows all of this without an API key.

## Getting started

You need Node.js 22.22.2 or newer (or 24.15 or newer).

```bash
npm install
cp .env.example .env.local   # then add your key
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). To try the app without a key, click **Load Demo Playlist**.

### YouTube API key

`YOUTUBE_API_KEY` is the only environment variable.

1. Create a project in the [Google Cloud Console](https://console.cloud.google.com/).
2. Enable [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com).
3. Create an API key and put it in `.env.local`.

The key stays on the server. An API key cannot read private playlists, so set those to unlisted before syncing. A sync uses about two quota units per 50 videos; the free default quota is 10,000 units a day.

If you deploy the app publicly, anyone who can open it can use your quota.

## Commands

| Command | Purpose |
|---------|---------|
| `npm run dev` | Start the development server |
| `npm test` | Run the Vitest suite |
| `npm run lint` | Run ESLint |
| `npm run build` | Build for production |

## How it works

```
Browser                                     Next.js server            YouTube
sync.ts ── one request per page ──────────► /api/youtube/playlist ──► Data API v3
   │                                        (adds YOUTUBE_API_KEY)
   └─ all pages read ─► IndexedDB (Dexie) ─► diff.ts ─► UI
```

The server is a stateless proxy. All saved data lives in IndexedDB, in the `youtube-playlist-saver` database:

| Table | Contents |
|-------|----------|
| `playlists` | Playlist details and last sync time |
| `videoCatalog` | Last known good metadata for each video, shared by all playlists |
| `snapshots` | The order and availability of a playlist's videos at each sync |

A sync is saved in a single transaction once every page has arrived, so a cancelled or failed sync changes nothing. Deleting a playlist removes its snapshots but keeps its catalog entries, so adding it again can still name lost videos.

Your data belongs to one browser on one device. Clearing site data deletes it, and there is no export yet.

### Comparing snapshots

Each track gets exactly one status, so the counts add up to **All**:

| Status | Meaning |
|--------|---------|
| Active | Available, and also in the earlier snapshot (or there is no earlier snapshot) |
| Newly Added | Available, and not in the earlier snapshot |
| Deleted / Private | Still in the playlist, but no longer viewable |
| Removed | In the earlier snapshot, but no longer in the playlist |

## Moving from the Supabase version

Earlier versions stored playlists in Supabase. That has been replaced by IndexedDB, so no database or account is needed. Existing Supabase data is not imported; sync your playlists again to save them locally.

The original Python app is kept in `legacy/` for reference.

## License

MIT
