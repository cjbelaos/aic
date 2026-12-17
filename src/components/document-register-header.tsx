"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { statusTone } from "@/lib/statusTone";

type Tint = "blue" | "sky" | "green" | "slate";

const TINT: Record<Tint, string> = {
  blue: "bg-tint-blue text-tint-blue-foreground",
  sky: "bg-tint-sky text-tint-sky-foreground",
  green: "bg-tint-green text-tint-green-foreground",
  slate: "bg-tint-slate text-tint-slate-foreground",
};

/** Tile tint follows the same tone as the row badge, so a status keeps its colour everywhere. */
function tintFor(label: string): Tint {
  if (label.toLowerCase() === "total") return "blue";
  const tone = statusTone(label);
  return tone === "success" ? "green" : tone === "info" ? "sky" : tone === "default" ? "blue" : "slate";
}

/** Status tiles beside the actions; the app bar already shows the title. */
export function DocumentRegisterHeader({ title, actions, cards, loading = false }: {
  title: string;
  actions: ReactNode;
  cards: { label: string; count: number; amount?: string; selected: boolean; onClick: () => void }[];
  loading?: boolean;
}) {
  return <section aria-label={`${title} overview`} className="flex flex-wrap items-center justify-between gap-3">
    <h1 className="sr-only">{title}</h1>
    <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by document status" aria-busy={loading}>
      {cards.map(card => <button key={card.label} type="button" disabled={loading} aria-pressed={card.selected} onClick={card.onClick} className={cn("flex min-w-20 flex-col items-start gap-1 rounded-xl px-3 py-2 text-left transition-[transform,box-shadow] duration-200 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50", "border border-border/40", TINT[tintFor(card.label)], card.selected ? "shadow-card ring-2 ring-primary" : "hover:-translate-y-px hover:shadow-card")}>
        <span className="text-xs opacity-80">{card.label}</span>
        <strong className="text-xl leading-none font-semibold tabular-nums">{loading ? "—" : card.count}</strong>
        {card.amount && !loading && <span className="text-xs tabular-nums opacity-80">{card.amount}</span>}
      </button>)}
    </div>
    <div className="flex flex-wrap gap-2">{actions}</div>
  </section>;
}
