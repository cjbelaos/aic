"use client";

import type { ReactNode } from "react";
import { BadgeCheck, Ban, CircleDot, CircleSlash, Clock, FileCheck, FilePen, FileText, Layers, XCircle, type LucideIcon } from "lucide-react";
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

const TONE_ICON: Record<Tint, LucideIcon> = { blue: Layers, sky: CircleDot, green: BadgeCheck, slate: FileText };
/** Each status keeps its own glyph, so the chip says something the count does not. */
const STATUS_ICON: Record<string, LucideIcon> = {
  total: Layers, created: FileCheck, confirmed: FileCheck, draft: FilePen, cancelled: Ban, void: CircleSlash,
  pending: Clock, "pending approval": Clock, unpaid: Clock, unfulfilled: Clock, partial: CircleDot, "partially paid": CircleDot,
  rejected: XCircle, deleted: XCircle,
  approved: BadgeCheck, completed: BadgeCheck, paid: BadgeCheck, "fully paid": BadgeCheck, sent: BadgeCheck, fulfilled: BadgeCheck,
};
function iconFor(label: string, tint: Tint): LucideIcon {
  return STATUS_ICON[label.trim().toLowerCase().replace(/[\s_]+/g, " ")] ?? TONE_ICON[tint];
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
      {cards.map(card => {
        const tint = tintFor(card.label);
        const Icon = iconFor(card.label, tint);
        return <button key={card.label} type="button" disabled={loading} aria-pressed={card.selected} onClick={card.onClick} className={cn("flex min-w-28 items-start justify-between gap-3 rounded-xl bg-card px-3 py-2 text-left text-card-foreground transition-[transform,box-shadow] duration-200 ease-out outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50", "border border-border/60 shadow-card", card.selected ? "ring-2 ring-primary" : "hover:-translate-y-px")}>
          <span className="flex flex-col gap-1">
            <strong className="text-xl leading-none font-semibold tabular-nums">{loading ? "—" : card.count}</strong>
            <span className="text-xs text-muted-foreground">{card.label}</span>
            {card.amount && !loading && <span className="text-xs tabular-nums text-muted-foreground">{card.amount}</span>}
          </span>
          <span aria-hidden className={cn("grid size-7 shrink-0 place-items-center rounded-full", TINT[tint])}><Icon className="size-3.5" /></span>
        </button>;
      })}
    </div>
    <div className="order-first flex flex-wrap gap-2 empty:hidden md:order-none">{actions}</div>
  </section>;
}
