import { useEffect, useState } from "react";
import { ListMusic } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type ApiStatus = "checking" | "ready" | "missing" | "unreachable";

const STATUS_DISPLAY: Record<ApiStatus, { label: string; dot: string }> = {
  checking: { label: "Checking API…", dot: "bg-zinc-500" },
  ready: { label: "API Ready", dot: "bg-emerald-400" },
  missing: { label: "No API Key — Demo Mode", dot: "bg-amber-400" },
  unreachable: { label: "Server unreachable", dot: "bg-rose-400" },
};

function useApiStatus(): ApiStatus {
  const [status, setStatus] = useState<ApiStatus>("checking");
  useEffect(() => {
    fetch("/api/youtube/status")
      .then((res) => res.json())
      .then(({ configured }: { configured: boolean }) =>
        setStatus(configured ? "ready" : "missing")
      )
      .catch(() => setStatus("unreachable"));
  }, []);
  return status;
}

interface AppHeaderProps {
  onHome: () => void;
  onLoadDemo: () => void;
}

export function AppHeader({ onHome, onLoadDemo }: AppHeaderProps) {
  const { label, dot } = STATUS_DISPLAY[useApiStatus()];
  return (
    <header className="border-b bg-card/50">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
        <button
          type="button"
          onClick={onHome}
          className="mr-auto flex items-center gap-2 rounded font-semibold tracking-tight"
        >
          <ListMusic className="size-5 text-rose-400" aria-hidden />
          YouTube Playlist Saver
        </button>
        <span role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className={cn("size-2 rounded-full", dot)} aria-hidden />
          {label}
        </span>
        <Button variant="outline" onClick={onLoadDemo}>
          Load Demo Playlist
        </Button>
      </div>
    </header>
  );
}
