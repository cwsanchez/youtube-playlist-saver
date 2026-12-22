# AGENTS.md

## Cursor Cloud specific instructions

### Project Overview

YouTube Playlist Saver — a local-first Next.js 16 (App Router, TypeScript) app that saves YouTube playlist metadata to IndexedDB (Dexie) in the browser. There is no server database. Dark-mode UI with Tailwind CSS v4 and a few shadcn/ui components.

### Services

| Service | Command | Port | Notes |
|---------|---------|------|-------|
| Next.js Dev | `npm run dev` | 3000 | Main app |

### Prerequisites

- **Node.js 22.22.2+ or 24.15+**
- **Environment variable**: `YOUTUBE_API_KEY` in `.env.local`. Optional: without it, use "Load Demo Playlist".

### Gotchas

- YouTube API calls happen only in the route handlers under `src/app/api/youtube/`. Never expose the key to the client.
- `videoCatalog` must never lose real metadata: a "Deleted video" or "Private video" stub may not overwrite an existing entry (see `mergeCatalogVideo` in `src/lib/db.ts`).
- Changing the Dexie schema requires a new `db.version(n)`; users have data in their browsers.
- Legacy Python/Streamlit/Flask code lives in `/legacy/` for reference. Do not edit it.

### Lint / Test / Build

- **Lint**: `npm run lint`
- **Test**: `npm test` (Vitest; IndexedDB is faked with `fake-indexeddb`)
- **Build**: `npm run build`

### Project Structure

```
src/
  app/
    page.tsx              # Single page; the open playlist is in ?playlist=<id>
    api/youtube/          # status and playlist route handlers
  components/             # UI components
  hooks/                  # Sync state, selected playlist
  lib/
    db.ts                 # Dexie schema and queries
    diff.ts               # Snapshot comparison
    music-parser.ts       # Artist/track parsing, search links
    search.ts             # Track search
    sync.ts               # Client-side paginated sync
    demo-data.ts          # Demo playlist
    youtube/              # YouTube API client, URL parsing, types
legacy/                   # Old Python/Streamlit/Flask code
```
