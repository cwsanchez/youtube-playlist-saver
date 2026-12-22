import { useState } from "react";
import Image from "next/image";
import { Music } from "lucide-react";
import { cn } from "@/lib/utils";

/** Decorative 16:9 image that falls back to an icon when missing or broken. */
export function Thumbnail({ src, className }: { src: string | null; className?: string }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  return (
    <div
      className={cn(
        "relative flex aspect-video shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted",
        className
      )}
    >
      {src && src !== failedSrc ? (
        <Image
          src={src}
          alt=""
          fill
          unoptimized
          className="object-cover"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <Music className="size-5 text-muted-foreground" aria-hidden />
      )}
    </div>
  );
}
