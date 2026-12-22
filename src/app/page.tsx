import { Suspense } from "react";
import { PlaylistApp } from "@/components/playlist-app";

export default function HomePage() {
  return (
    <Suspense>
      <PlaylistApp />
    </Suspense>
  );
}
