// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_PLAYLIST_ID, loadDemoPlaylist } from "@/lib/demo-data";
import { PlaylistDetail } from "./playlist-detail";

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
afterEach(cleanup);

const rows = () => within(screen.getAllByRole("list")[0]).getAllByRole("listitem");

describe("PlaylistDetail with the demo playlist", () => {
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
});
