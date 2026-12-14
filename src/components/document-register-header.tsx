"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** One-line strip: status filters beside the actions; the app bar already shows the title. */
export function DocumentRegisterHeader({ title, actions, cards, loading = false }: {
  title: string;
  actions: ReactNode;
  cards: { label: string; count: number; amount?: string; selected: boolean; onClick: () => void }[];
  loading?: boolean;
}) {
  return <section aria-label={`${title} overview`} className="flex flex-wrap items-center justify-between gap-2">
    <h1 className="sr-only">{title}</h1>
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by document status" aria-busy={loading}>
      {cards.map(card => <button key={card.label} type="button" disabled={loading} aria-pressed={card.selected} onClick={card.onClick} className={cn("flex items-baseline gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50", card.selected ? "border-ring bg-muted" : "border-transparent bg-muted/60 hover:bg-muted")}><span className="text-muted-foreground">{card.label}</span><strong className="tabular-nums">{loading ? "—" : card.count}</strong>{card.amount && !loading && <span className="tabular-nums text-muted-foreground">{card.amount}</span>}</button>)}
    </div>
    <div className="flex flex-wrap gap-2">{actions}</div>
  </section>;
}
