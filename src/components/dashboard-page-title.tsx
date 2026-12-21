"use client";

import * as React from "react";
import { usePathname } from "next/navigation";

const TITLE_EVENT = "dashboard:page-title";
const ID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Routes whose sidebar name differs from the URL, so the top bar and the sidebar say the same thing.
const TITLE_OVERRIDES: Record<string, string> = {
  account: "My account",
  "delivery-releases": "Delivery Receipts",
  "fti-fuel-price": "Fuel Price Settings",
  "fti-summary-report": "FTI Summary Report",
  mirror: "Sheets Mirror",
  inventory: "Stock on Hand",
  users: "User Management",
  "field-travel-itinerary": "Field Technician Itinerary",
};

const TITLE_OVERRIDES_VALUES = new Set(Object.values(TITLE_OVERRIDES));

function titleFor(segment: string): string {
  return TITLE_OVERRIDES[segment] ?? segment.replaceAll("-", " ");
}

/** Lets a detail page replace the top-bar title (e.g. with a document number) for its own path. */
export function useDashboardPageTitle(title: string | undefined): void {
  const path = usePathname();
  React.useEffect(() => {
    if (!title) return;
    window.dispatchEvent(new CustomEvent(TITLE_EVENT, { detail: { path, title } }));
  }, [path, title]);
}

export function DashboardPageTitle() {
  const path = usePathname();
  const [override, setOverride] = React.useState<{ path: string; title: string } | null>(null);
  React.useEffect(() => {
    const listener = (event: Event) => setOverride((event as CustomEvent<{ path: string; title: string }>).detail);
    window.addEventListener(TITLE_EVENT, listener);
    return () => window.removeEventListener(TITLE_EVENT, listener);
  }, []);
  const segments = path.split("/").filter(Boolean);
  // A record ID is never a useful title: fall back to its section.
  const segment = [...segments].reverse().find((part) => !ID_SEGMENT.test(part)) ?? "dashboard";
  const title = override?.path === path ? override.title : titleFor(segment);
  return <p className={`line-clamp-2 text-lg font-semibold break-words ${override?.path === path || TITLE_OVERRIDES_VALUES.has(title) ? "" : "capitalize"}`}>{title}</p>;
}
