import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** White card with a title on the left and the primary action on the right ("Create a Budget" in the reference). */
export function PageActionBar({ title, description, children, className }: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  return <section className={cn("flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-card px-4 py-3 shadow-card", className)}>
    <div className="min-w-0">
      <h2 className="text-lg font-semibold">{title}</h2>
      {description && <p className="text-xs text-muted-foreground">{description}</p>}
    </div>
    <div className="flex flex-wrap items-center gap-2">{children}</div>
  </section>;
}
