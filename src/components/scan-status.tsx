import { ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";

/** One look for a document's scanned copy across registers. */
export function ScanStatus({ link, scanned, label }: { link?: string; scanned?: boolean; label: string }) {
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
