"use client";

import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { BacklogCustomer } from "@/types/contract-release";
import { formatQty, monthLabel } from "./format";

interface Props {
  backlog: BacklogCustomer[];
  loading: boolean;
  /** The last load failed; the list may be empty or out of date. */
  failed: boolean;
  onRetry: () => void;
  className?: string;
  selectedId: string;
  onSelect: (companyId: string) => void;
}

/** Customers owed releases, most overdue first. */
export function BacklogList({ backlog, loading, failed, onRetry, className = "", selectedId, onSelect }: Props) {
  return (
    <Card className={`flex min-w-0 flex-col lg:max-h-[calc(100dvh-20rem)] lg:min-h-80 lg:self-start ${className}`}>
      <CardHeader>
        <CardTitle className="text-base">Backlog (owed now)</CardTitle>
      </CardHeader>
      <CardContent className="min-h-0 space-y-1 overflow-y-auto">
        {failed && !loading && (
          <div role="alert" className="space-y-2 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm">
            <p>{backlog.length ? "Couldn't refresh the backlog. This list may be out of date." : "Couldn't load the backlog, so we don't know what is owed."}</p>
            <Button variant="outline" size="sm" onClick={onRetry}>Retry</Button>
          </div>
        )}
        {loading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : backlog.length === 0 ? (
          !failed && <p className="py-8 text-center text-sm text-muted-foreground">Nothing owed. All active agreements are up to date.</p>
        ) : (
          backlog.map((b) => (
            <button
              key={b.companyId}
              type="button"
              onClick={() => onSelect(b.companyId)}
              aria-current={b.companyId === selectedId ? "true" : undefined}
              className={`w-full rounded-md border px-3 py-2 text-left transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${
                b.companyId === selectedId ? "border-primary bg-muted" : "border-transparent"
              }`}
            >
              <p className="truncate text-sm font-medium">{b.companyName}</p>
              <p className="text-xs text-muted-foreground">
                owed {formatQty(b.owed)}
                {b.overduePeriods > 0 && (
                  <span className="text-destructive"> · {b.overduePeriods} overdue · since {monthLabel(b.oldestOverdue)}</span>
                )}
                {b.agreementCount > 1 ? ` · ${b.agreementCount} agreements` : ""}
              </p>
            </button>
          ))
        )}
      </CardContent>
    </Card>
  );
}
