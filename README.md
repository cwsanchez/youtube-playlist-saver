# YouTube Playlist Saver

Keep a record of your YouTube playlists that survives deleted videos.

When a video disappears, YouTube replaces it with "Deleted video" and you can no longer tell what it was. This app saves each video's title, description and other details in your browser, then compares syncs (or imported exports) to show what was deleted, made private, removed or added.

## Features

- **Sync public and unlisted playlists** of any size (2,000+ videos), with live progress, cancel, and automatic retry with exponential backoff on HTTP 429 / transient 5xx responses.
- **Preserved metadata.** A video that disappears never overwrites the title and description you already saved.
- **Title recovery.** For videos that were gone before your first sync:
  - **Try Wayback** looks up one title in the Internet Archive, and **Recover Missing (N)** checks all of them slowly, one by one, with live progress and cancel. Videos the archive does not have are marked **Not in Wayback** and never looked up again.
  - One-click searches by video ID on Wayback, Filmot, Quite a Playlist, Google, Reddit and DuckDuckGo.
  - **Edit** any track's artist, track, raw title and notes by hand. Later syncs keep your edits.
- **Snapshot comparison.** Every sync is a snapshot, and you can compare any two.
- **3-tab `.xlsx` & `.csv` export.**
  - **`.xlsx` workbook** with frozen header rows, auto-filters, wrapped full descriptions (never truncated), and 3 sheets: `Tracks` (23 columns including search URLs and the source, notes and archive URL of recovered titles), `Missing & Changes` (deleted, private, removed, and newly added tracks), and `Summary` (metadata and counts).
  - **`.csv` export** with UTF-8 BOM for Excel and strict RFC-4180 escaping preserving full multiline descriptions.
  - Export either the full playlist or the active filtered/search view.
- **Portable `.json` backup & drag-and-drop Import-to-Diff.**
  - Export versioned `.json` backups of a playlist's snapshots and catalog, and restore them in any browser without overwriting newer saved metadata with stubs.
  - Drag and drop (or pick) a previous `.json` backup or `.csv` export to diff it directly against your current playlist snapshot — recovering last-known titles and full descriptions for tracks that disappeared before your first sync in this browser.
- **Music parsing.** Works out artist and track from YouTube Music credits, `- Topic` channels, video titles, or credits in the description. Handles quoted tracks (`Artist "Track"`), `Artist- Track`, bracketed noise such as `{OFFICIAL MUSIC VIDEO}`, and `Track - Artist` titles when the channel is the artist. The original title is always kept.
- **Search & pagination at scale.** Instant search across titles, artists, channels, tags and full descriptions, with client-side pagination (25 / 50 / 100 / 200 per page) and chunked IndexedDB writes for smooth 2,000+ video playlists.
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
   │       (with 429/5xx retry)             (adds YOUTUBE_API_KEY)
   └─ all pages read ─► IndexedDB (Dexie) ─► diff.ts ─► UI / .xlsx / .csv / .json
```

Title recovery goes through `/api/youtube/recover?videoId=<id>`, which asks the Wayback Machine for its captures of the video's page and reads the title from the archived HTML. It needs no API key.

The server saves nothing to disk; it only keeps recent recovery answers in memory. All saved data lives in IndexedDB, in the `youtube-playlist-saver` database:

| Table | Contents |
|-------|----------|
| `playlists` | Playlist details and last sync time |
| `videoCatalog` | Last known good metadata for each video, shared by all playlists |
| `snapshots` | The order and availability of a playlist's videos at each sync |

A sync is saved in a single transaction (writing catalog entries in batches of 500) once every page has arrived, so a cancelled or failed sync changes nothing. Deleting a playlist removes its snapshots but keeps its catalog entries, so adding it again can still name lost videos.

Your data belongs to one browser on one device — use **Backup `.json`** to move or archive your playlists across browsers, or export to **`.xlsx`** / **`.csv`** for spreadsheets.

### Recovered titles

A recovered or edited title is stored in `videoCatalog` with a `recovery` record (source, date, notes, archive URL and YouTube's original title), and is included in every export and backup. When sources disagree, your manual edit wins, then metadata from YouTube, then a Wayback title, and a "Deleted video" stub never replaces any of them.

Recovery is best effort. The archive may have no usable capture, and it can be slow: each request to it times out after 20 seconds, and up to 1 MB of archived HTML is read so modern YouTube captures (2021–2026) still reach their `<title>` and `og:title` tags. If a lookup misses, try the archive links, then enter the title by hand.

### Being polite to the Internet Archive

The Internet Archive [grants access](https://archive.org/about/terms.php) "for scholarship and research purposes only" and asks users not to interfere with its servers. Its guidance for automated clients is to send a descriptive User-Agent, pause between requests, cache results, and honor `429` and `Retry-After`. It publishes no Wayback request limit, but reports in the `edgi-govdata-archiving/wayback` project (issues 137 and 205) put the index at about 30 to 60 requests a minute, with a one-hour block for ignoring `429`. The app stays far below that:

- Each server process sends one archive request at a time, and waits 6 seconds after one ends before starting the next.
- A video costs at most 3 requests: one for the index of captures, then the 2 largest captures (small ones are usually "Video unavailable" pages).
- Definite answers are cached on the server, and saved in your browser.
- A `429`, a `5xx` error, a timeout or a network error pauses all lookups for the time the archive asks for, or 60 seconds. The browser remembers the pause too, because hosted server processes do not share memory.
- **Recover Missing** waits 8 seconds between videos and stops when the archive is busy. Run it again later to continue where it left off.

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
