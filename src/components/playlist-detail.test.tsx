// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, savePlaylistSyncResult } from "@/lib/db";
import { DEMO_PLAYLIST_ID, loadDemoPlaylist } from "@/lib/demo-data";
import { makeItem, makeStub, testPlaylist } from "@/lib/test-utils";
import { sleepWithSignal } from "@/lib/sync";
import type { RecoverResponse } from "@/lib/wayback";
import { PlaylistDetail } from "./playlist-detail";

// Skips the pause between lookups. recovery.test.ts covers its length.
vi.mock("@/lib/sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sync")>()),
  sleepWithSignal: vi.fn(async () => {}),
}));

afterEach(async () => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  await Promise.all(db.tables.map((table) => table.clear()));
});

const rows = () => within(screen.getAllByRole("list")[0]).getAllByRole("listitem");

describe("PlaylistDetail with the demo playlist", () => {
  beforeEach(async () => {
    await loadDemoPlaylist();
    render(
      <PlaylistDetail
        playlistId={DEMO_PLAYLIST_ID}
        playlists={[]}
        isSyncing={false}
        onSelect={vi.fn()}
        onResync={vi.fn()}
        onDelete={vi.fn()}
      />
    );
    await screen.findByText("Late Night Synth & Indie Mix");
  });

  it("filters by status", () => {
    expect(rows()).toHaveLength(15);
    fireEvent.click(screen.getByRole("button", { name: "Deleted / Private 3" }));
    expect(rows()).toHaveLength(3);
    expect(screen.getByText("Newly Deleted")).toBeTruthy();
    expect(screen.getByText("Newly Private")).toBeTruthy();
  });

  it("finds a deleted track by a word that is only in its saved description", async () => {
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "velvet-cassette-master" },
    });
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0].textContent).toContain("Neon Harbor — Velvet Static");
    expect(screen.getByText("Found in description:")).toBeTruthy();
  });

  it("shows a snapshot on its own when compared with nothing", () => {
    fireEvent.change(screen.getByLabelText("Snapshot to compare with"), { target: { value: "" } });
    expect(rows()).toHaveLength(14);
    expect(screen.getByRole("button", { name: "Newly Added 0" })).toBeTruthy();
  });

  it("switches export toolbar buttons between unfiltered and filtered views", async () => {
    const toolbar = screen.getByRole("toolbar", { name: "Export options" });
    expect(within(toolbar).getByRole("button", { name: "Export .xlsx" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "Export .csv" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "Backup .json" })).toBeTruthy();
    expect(within(toolbar).queryByRole("button", { name: /Export Filtered/ })).toBeNull();

    // Activate status filter.
    fireEvent.click(screen.getByRole("button", { name: "Deleted / Private 3" }));
    expect(within(toolbar).getByRole("button", { name: "Export Filtered .xlsx (3)" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "Export Filtered .csv (3)" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "Export All .xlsx" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "Export All .csv" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "Backup .json" })).toBeTruthy();

    // Clear status filter, activate search filter.
    fireEvent.click(screen.getByRole("button", { name: "All 15" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Midnight City" } });
    await waitFor(() =>
      expect(within(toolbar).getByRole("button", { name: "Export Filtered .xlsx (1)" })).toBeTruthy()
    );
  });

  it("compares against an imported .csv export and clears comparison cleanly", async () => {
    fireEvent.click(screen.getByRole("button", { name: "Import / Compare Export" }));
    const fileInput = screen.getByLabelText("Compare against a previous .json or .csv export");

    const csvContent =
      "\uFEFF#,Status,Artist,Track,Raw YouTube Title,Channel,Parse Confidence,Full Description,Parse Source,Tags,Duration,Video ID,YouTube URL,Published At,Added to Playlist,Last Known Available,Spotify Search,Apple Music Search,YouTube Search,SoundCloud Search\r\n" +
      "1,Active,Old Artist,Old Track,Old Artist - Old Track,Old Channel,high,Old desc,title-separator,,3:20,legacy-vid-01,https://www.youtube.com/watch?v=legacy-vid-01,,2025-01-01T00:00:00.000Z,2025-01-01T00:00:00.000Z,,,,\r\n";
    const file = new File([csvContent], "archive-2025.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: async () => csvContent });

    fireEvent.change(fileInput, { target: { files: [file] } });

    const banner = await screen.findByText(/Comparing current snapshot vs imported file:/i);
    expect(banner.textContent).toContain("archive-2025.csv");
    expect(screen.getByRole("button", { name: "Removed 1" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Clear comparison" }));
    await waitFor(() =>
      expect(screen.queryByText(/Comparing current snapshot vs imported file:/i)).toBeNull()
    );
  });
});

describe("PlaylistDetail pagination", () => {
  it("paginates tracks with 50 default, navigates pages, and resets to page 1 on filter/search", async () => {
    const items = Array.from({ length: 65 }, (_, i) =>
      makeItem(`pg-${String(i + 1).padStart(3, "0")}`, i, {
        title: `Artist ${i + 1} - Track ${i + 1}`,
      })
    );
    await savePlaylistSyncResult({
      playlist: { ...testPlaylist, id: "PL-big", title: "Big Playlist" },
      items,
      syncedAt: "2026-01-01T00:00:00.000Z",
    });

    render(
      <PlaylistDetail
        playlistId="PL-big"
        playlists={[]}
        isSyncing={false}
        onSelect={vi.fn()}
        onResync={vi.fn()}
        onDelete={vi.fn()}
      />
    );

    await screen.findByText("Big Playlist");
    expect(screen.getByText("Showing 1–50 of 65 tracks")).toBeTruthy();
    expect(rows()).toHaveLength(50);

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Showing 51–65 of 65 tracks")).toBeTruthy();
    expect(rows()).toHaveLength(15);

    // Changing page size resets to page 1.
    fireEvent.change(screen.getByLabelText("Tracks per page"), { target: { value: "25" } });
    expect(screen.getByText("Showing 1–25 of 65 tracks")).toBeTruthy();
    expect(rows()).toHaveLength(25);

    // Jump to last page then search -> resets to page 1.
    fireEvent.click(screen.getByLabelText("Last page"));
    expect(screen.getByText("Showing 51–65 of 65 tracks")).toBeTruthy();

    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Track 64" } });
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0].textContent).toContain("Track 64");
  });
});

describe("PlaylistDetail title recovery", () => {
  const archiveUrl = "https://web.archive.org/web/20200101000000/https://www.youtube.com/watch?v=x";
  const hit = (videoId: string): RecoverResponse => ({
    found: true,
    videoId,
    recoveredTitle: `Band ${videoId} - Song ${videoId}`,
    waybackUrl: archiveUrl,
    source: "wayback",
  });
  const miss = (videoId: string): RecoverResponse => ({
    found: false,
    videoId,
    source: "none",
    reason: "no-capture",
  });
  const failure = (videoId: string, error: string, retryAfterSeconds?: number): RecoverResponse => ({
    found: false,
    videoId,
    source: "none",
    error,
    retryAfterSeconds,
  });
  const button = (name: string | RegExp, row?: HTMLElement) =>
    (row ? within(row) : screen).getByRole<HTMLButtonElement>("button", { name });

  /** Stubs the recover route, answering each video ID with `respond`. */
  function mockRecover(respond: (videoId: string) => Response | Promise<Response>) {
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve(respond(new URL(url, "http://localhost").searchParams.get("videoId")!))
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  beforeEach(async () => {
    await savePlaylistSyncResult({
      playlist: testPlaylist,
      items: [
        makeStub("aaa", 0, "deleted"),
        makeStub("bbb", 1, "private"),
        makeStub("aaa", 2, "deleted"), // The same video twice needs only one lookup.
        makeItem("ccc", 3),
      ],
    });
    render(
      <PlaylistDetail
        playlistId={testPlaylist.id}
        playlists={[]}
        isSyncing={false}
        onSelect={vi.fn()}
        onResync={vi.fn()}
        onDelete={vi.fn()}
      />
    );
    await screen.findByText("Test playlist");
  });

  it("links unavailable tracks to archives by video ID", () => {
    const link = within(rows()[0]).getByRole("link", { name: "Filmot" });
    expect(link.getAttribute("href")).toBe("https://filmot.com/video/aaa");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    for (const name of ["Wayback", "Quite a Playlist", "Google", "Reddit", "DuckDuckGo"]) {
      expect(within(rows()[0]).getByRole("link", { name })).toBeTruthy();
    }
    expect(within(rows()[3]).queryByRole("link", { name: "Filmot" })).toBeNull();
    expect(within(rows()[3]).queryByRole("button", { name: "Try Wayback" })).toBeNull();
  });

  it("saves a manual edit and shows it right away", async () => {
    fireEvent.click(within(rows()[1]).getByRole("button", { name: "Edit Title / Artist" }));
    const form = within(rows()[1]);
    const save = form.getByRole<HTMLButtonElement>("button", { name: "Save" });
    expect(save.disabled).toBe(true);
    fireEvent.change(form.getByLabelText("Artist"), { target: { value: "Neon Harbor" } });
    fireEvent.change(form.getByLabelText("Track"), { target: { value: "Velvet Static" } });
    fireEvent.change(form.getByLabelText("Notes"), { target: { value: "From memory" } });
    fireEvent.click(save);

    expect(await screen.findByText("Manual Edit")).toBeTruthy();
    expect(rows()[1].textContent).toContain("Neon Harbor — Velvet Static");
    expect(rows()[1].textContent).toContain("From memory");
    expect(screen.queryByRole("form")).toBeNull();
    expect(screen.getByRole("button", { name: "Recover Missing (1)" })).toBeTruthy();
    expect(await db.videoCatalog.get("bbb")).toMatchObject({
      parsedArtist: "Neon Harbor",
      recovery: { source: "manual", notes: "From memory" },
    });
  });

  it("cancels an edit without saving", async () => {
    fireEvent.click(within(rows()[3]).getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Artist"), { target: { value: "Wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("form")).toBeNull();
    expect((await db.videoCatalog.get("ccc"))?.recovery).toBeUndefined();
  });

  it("recovers one track with Try Wayback", async () => {
    mockRecover((id) => Response.json(hit(id)));
    fireEvent.click(within(rows()[1]).getByRole("button", { name: "Try Wayback" }));
    const badge = await screen.findByRole("link", { name: "Recovered (Wayback)" });
    expect(badge.getAttribute("href")).toBe(archiveUrl);
    expect(rows()[1].textContent).toContain("Band bbb — Song bbb");
  });

  it("tells a miss apart from an archive failure", async () => {
    mockRecover((id) =>
      id === "aaa"
        ? Response.json(miss(id))
        : Response.json(failure(id, "Archive is down"), { status: 502 })
    );
    fireEvent.click(within(rows()[0]).getByRole("button", { name: "Try Wayback" }));
    expect(await within(rows()[0]).findByText("Not in Wayback")).toBeTruthy();
    expect(within(rows()[0]).queryByRole("button", { name: "Try Wayback" })).toBeNull();
    expect(button("Edit Title / Artist", rows()[0])).toBeTruthy();
    expect(button("Recover Missing (1)")).toBeTruthy();
    fireEvent.click(within(rows()[1]).getByRole("button", { name: "Try Wayback" }));
    expect(await within(rows()[1]).findByText("Archive is down")).toBeTruthy();
  });

  it("recovers every missing title in one batch", async () => {
    const fetchMock = mockRecover((id) => Response.json(id === "aaa" ? hit(id) : miss(id)));
    fireEvent.click(screen.getByRole("button", { name: "Recover Missing (2)" }));
    expect(await screen.findByText("Checked 2 / 2 · 1 recovered")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await within(rows()[1]).findByText("Not in Wayback")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Recover Missing/ })).toBeNull();
    expect(rows()[0].textContent).toContain("Band aaa — Song aaa");
    expect(rows()[2].textContent).toContain("Band aaa — Song aaa");
  });

  it("stops a batch on Cancel, keeping what was already recovered", async () => {
    vi.mocked(sleepWithSignal).mockImplementationOnce(
      (_, signal) =>
        new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
    );
    const fetchMock = mockRecover((id) => Response.json(hit(id)));
    fireEvent.click(screen.getByRole("button", { name: "Recover Missing (2)" }));
    await screen.findByText("Checked 1 / 2 · 1 recovered");
    expect(button("Try Wayback", rows()[1]).disabled).toBe(true); // Even between two lookups.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(await screen.findByText("Checked 1 / 2 · 1 recovered · Cancelled.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await db.videoCatalog.get("aaa"))?.recovery?.source).toBe("wayback");
    expect((await db.videoCatalog.get("bbb"))?.recovery).toBeUndefined();
  });

  it("allows one lookup at a time", async () => {
    let answer: (response: Response) => void;
    const fetchMock = mockRecover(() => new Promise<Response>((resolve) => (answer = resolve)));
    fireEvent.click(button("Try Wayback", rows()[0]));
    expect(button("Checking Wayback…", rows()[0]).disabled).toBe(true);
    expect(button("Try Wayback", rows()[1]).disabled).toBe(true);
    expect(button("Recover Missing (2)").disabled).toBe(true);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    answer!(Response.json(failure("aaa", "Bad capture"), { status: 502 }));
    await waitFor(() => expect(button("Try Wayback", rows()[1]).disabled).toBe(false));
  });

  it.each([429, 503])("stops a batch on %d and waits before allowing more", async (status) => {
    const fetchMock = mockRecover((id) => Response.json(failure(id, "Slow down.", 1), { status }));
    fireEvent.click(button("Recover Missing (2)"));
    expect(
      await screen.findByText(/^Checked 0 \/ 2 · 0 recovered · Slow down\. .*paused until \d/)
    ).toBeTruthy();
    expect(button("Recover Missing (2)").disabled).toBe(true);
    expect(button("Try Wayback", rows()[0]).disabled).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(button("Recover Missing (2)").disabled).toBe(false), {
      timeout: 2000,
    });
    expect(button("Try Wayback", rows()[0]).disabled).toBe(false);
    expect(screen.queryByText(/paused until/)).toBeNull();
  });
});
