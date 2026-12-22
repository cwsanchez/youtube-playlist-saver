// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, savePlaylistSyncResult } from "@/lib/db";
import { DEMO_PLAYLIST_ID, loadDemoPlaylist } from "@/lib/demo-data";
import { makeItem, testPlaylist } from "@/lib/test-utils";
import { PlaylistDetail } from "./playlist-detail";

afterEach(async () => {
  cleanup();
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
    expect(rows()).toHaveLength(14);
    fireEvent.click(screen.getByRole("button", { name: "Deleted / Private 2" }));
    expect(rows()).toHaveLength(2);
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
    expect(rows()).toHaveLength(13);
    expect(screen.getByRole("button", { name: "Newly Added 0" })).toBeTruthy();
  });

  it("switches export toolbar buttons between unfiltered and filtered views", async () => {
    const toolbar = screen.getByRole("toolbar", { name: "Export options" });
    expect(within(toolbar).getByRole("button", { name: "Export .xlsx" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "Export .csv" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "Backup .json" })).toBeTruthy();
    expect(within(toolbar).queryByRole("button", { name: /Export Filtered/ })).toBeNull();

    // Activate status filter.
    fireEvent.click(screen.getByRole("button", { name: "Deleted / Private 2" }));
    expect(within(toolbar).getByRole("button", { name: "Export Filtered .xlsx (2)" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "Export Filtered .csv (2)" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "Export All .xlsx" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "Export All .csv" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "Backup .json" })).toBeTruthy();

    // Clear status filter, activate search filter.
    fireEvent.click(screen.getByRole("button", { name: "All 14" }));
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
