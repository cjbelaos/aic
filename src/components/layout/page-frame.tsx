import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Heading for a real in-page section (a card or tab title). The page title itself lives in the top bar. */
export const SECTION_HEADING = "text-lg font-semibold";

/** Every dashboard page body: one block gap, same start position under the top bar as the sales invoices page. */
export function PageFrame({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("min-w-0 space-y-6", className)}>{children}</div>;
}
