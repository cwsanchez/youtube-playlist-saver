import { useSearchParams } from "next/navigation";

/** The open playlist lives in the URL, so reload, back and bookmarks all work. */
export function useSelectedPlaylist() {
  const selectedId = useSearchParams().get("playlist");

  function select(playlistId: string | null) {
    const url = playlistId ? `/?${new URLSearchParams({ playlist: playlistId })}` : "/";
    window.history.pushState(null, "", url);
    window.scrollTo(0, 0);
  }

  return { selectedId, select };
}
