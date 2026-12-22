import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface ImportDropzoneProps {
  accept: string;
  title: string;
  description: string;
  buttonLabel?: string;
  error?: string | null;
  disabled?: boolean;
  onFileLoaded: (fileName: string, content: string) => void | Promise<void>;
}

export function ImportDropzone({
  accept,
  title,
  description,
  buttonLabel = "Choose file",
  error,
  disabled = false,
  onFileLoaded,
}: ImportDropzoneProps) {
  const [isDragging, setIsDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  async function readFile(file: File | undefined) {
    if (!file || disabled) return;
    const text = await file.text();
    await onFileLoaded(file.name, text);
  }

  function handleChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    void readFile(file);
  }

  function handleDrop(event: React.DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    void readFile(file);
  }

  return (
    <div className="space-y-2">
      <div
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled) setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={cn(
          "flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed bg-background/40 px-4 py-6 text-center transition-colors",
          isDragging ? "border-emerald-400 bg-emerald-400/5" : "border-border"
        )}
      >
        <Upload className="size-5 text-muted-foreground" aria-hidden />
        <div className="space-y-0.5">
          <p className="text-sm font-medium">{title}</p>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          aria-label={title}
          onChange={handleChange}
          disabled={disabled}
          className="sr-only"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
          className="mt-1"
        >
          {buttonLabel}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-rose-300">
          {error}
        </p>
      )}
    </div>
  );
}
