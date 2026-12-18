import { ExternalLink, FileX2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";

/**
 * One look for a document's scanned copy across registers. `compact` renders an icon so it can sit
 * beside a status badge on one line instead of adding a text line to the row.
 */
export function ScanStatus({ link, scanned, label, compact = false }: { link?: string; scanned?: boolean; label: string; compact?: boolean }) {
  if (compact) {
    return link ? (
      <a href={link} target="_blank" rel="noopener noreferrer" aria-label={label} title="Scanned copy" className="inline-flex size-6 items-center justify-center rounded-md text-success hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ExternalLink className="size-3.5" />
      </a>
    ) : (
      <span title={scanned ? "Scanned" : "Not scanned"} className="inline-flex size-6 items-center justify-center text-muted-foreground">
        <FileX2 className="size-3.5" aria-hidden />
        <span className="sr-only">{scanned ? "Scanned" : "Not scanned"}</span>
      </span>
    );
  }
  if (!link) return <span className="text-xs text-muted-foreground">{scanned ? "Scanned" : "Not scanned"}</span>;
  return (
    <Badge asChild variant="secondary">
      <a href={link} target="_blank" rel="noopener noreferrer" aria-label={label}>
        Scanned
        <ExternalLink className="ml-1 h-3 w-3" />
      </a>
    </Badge>
  );
}
