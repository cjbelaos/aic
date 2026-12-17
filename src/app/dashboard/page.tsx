"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  BarChart3,
  CalendarCheck,
  ClipboardCheck,
  ClipboardList,
  FileText,
  Package,
  Receipt,
  ShoppingCart,
  TrendingUp,
  Truck,
  Users,
  Warehouse,
  type LucideIcon,
} from "lucide-react";
import { ACCOUNTING_ROLE_ID } from "@/lib/auth/accountingAccess";

type Tint = "blue" | "sky" | "green" | "slate";

const TINT: Record<Tint, string> = {
  blue: "bg-tint-blue text-tint-blue-foreground",
  sky: "bg-tint-sky text-tint-sky-foreground",
  green: "bg-tint-green text-tint-green-foreground",
  slate: "bg-tint-slate text-tint-slate-foreground",
};

type Module = { href: string; label: string; hint: string; icon: LucideIcon };

const SALES: Module[] = [
  { href: "/dashboard/service-invoices", label: "Service Invoices", hint: "Create, finalize, payments and scans", icon: Receipt },
  { href: "/dashboard/sales-invoices", label: "Sales Invoices", hint: "Product sales billing", icon: Receipt },
];

const OPERATIONS: Module[] = [
  { href: "/dashboard/delivery-releases", label: "Delivery Receipts", hint: "Releases and serial numbers", icon: Truck },
  { href: "/dashboard/sales-orders", label: "Sales Orders", hint: "Orders and conversion", icon: TrendingUp },
  { href: "/dashboard/quotations", label: "Quotations", hint: "Drafts, sending and history", icon: FileText },
  { href: "/dashboard/collections", label: "Collections", hint: "Payments to follow up", icon: CalendarCheck },
  { href: "/dashboard/document-tracker", label: "Document Tracker", hint: "Where each document is", icon: ClipboardCheck },
  { href: "/dashboard/purchase-requests", label: "Purchase Requests", hint: "Requests and approvals", icon: ClipboardList },
  { href: "/dashboard/purchase-orders", label: "Purchase Orders", hint: "Supplier orders", icon: ShoppingCart },
  { href: "/dashboard/inventory", label: "Stock on Hand", hint: "Quantities per warehouse", icon: Warehouse },
  { href: "/dashboard/products", label: "Products", hint: "Catalog and pricing", icon: Package },
  { href: "/dashboard/companies", label: "Companies", hint: "Customers and suppliers", icon: Users },
];

function ModuleTile({ href, label, hint, icon: Icon, tint }: Module & { tint: Tint }) {
  return (
    <Link
      href={href}
      className={`group flex min-h-24 border border-border/40 flex-col justify-between rounded-xl p-4 outline-none transition-[transform,box-shadow] duration-200 ease-out hover:-translate-y-0.5 hover:shadow-card focus-visible:ring-2 focus-visible:ring-ring ${TINT[tint]}`}
    >
      <div className="flex items-start justify-between gap-2">
        <Icon className="size-5" aria-hidden />
        <ArrowUpRight className="size-4 opacity-0 transition-opacity group-hover:opacity-70 group-focus-visible:opacity-70" aria-hidden />
      </div>
      <div>
        <p className="text-base font-semibold leading-tight">{label}</p>
        <p className="mt-0.5 text-xs opacity-80">{hint}</p>
      </div>
    </Link>
  );
}

function Section({ title, tint, modules }: { title: string; tint: Tint; modules: Module[] }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold text-foreground">{title}</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">{modules.map((module) => <ModuleTile key={module.href} tint={tint} {...module} />)}</div>
    </section>
  );
}

function readViewOnlyRole(): boolean {
  try {
    const raw = window.localStorage.getItem("auth:user");
    const user = raw ? (JSON.parse(raw) as { userRoleId?: number; isSuperAdmin?: boolean }) : null;
    return user?.userRoleId === ACCOUNTING_ROLE_ID && user?.isSuperAdmin !== true;
  } catch {
    return false;
  }
}

interface ReportAccessResponse {
  canAccess?: boolean;
}

const noSubscription = () => () => {};

function useViewOnlyRole(): boolean {
  return useSyncExternalStore(noSubscription, readViewOnlyRole, () => false);
}

/**
 * Confidential profit reports (Technician Earnings and the Monthly Summary)
 * are restricted to the CEO, CFO, COO and the Super Admin allow-list. The
 * server owns that rule, so the client mirrors the access endpoints instead of
 * duplicating it.
 */
function useReportAccess(endpoint: string): boolean {
  const [canAccess, setCanAccess] = useState(false);

  useEffect(() => {
    let mounted = true;
    void fetch(endpoint)
      .then(async (response) => {
        if (!response.ok) return false;
        const body = (await response.json()) as ReportAccessResponse;
        return body.canAccess === true;
      })
      .then((allowed) => {
        if (mounted) setCanAccess(allowed);
      })
      .catch(() => {
        if (mounted) setCanAccess(false);
      });
    return () => {
      mounted = false;
    };
  }, [endpoint]);

  return canAccess;
}

export default function DashboardPage() {
  const viewOnly = useViewOnlyRole();
  const canSeeTechnicianEarnings = useReportAccess(
    "/api/reports/technician-earnings/access",
  );
  const canSeeMonthlySummary = useReportAccess(
    "/api/reports/monthly-summary/access",
  );
  const reports: Module[] = [
    ...(canSeeTechnicianEarnings && !viewOnly ? [{ href: "/dashboard/technician-earnings", label: "Technician Earnings", hint: "Monthly earnings vs. expenses per technician", icon: BarChart3 }] : []),
    ...(canSeeMonthlySummary && !viewOnly ? [{ href: "/dashboard/monthly-summary", label: "Monthly Summary", hint: "Revenue, expenses and net profit", icon: TrendingUp }] : []),
  ];

  return (
    <div className="flex flex-col gap-7">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Overview</h1>
        <p className="mt-0.5 text-sm text-muted-foreground">Open a module to continue where you left off.</p>
      </div>
      <Section title="Billing" tint="blue" modules={SALES} />
      {!viewOnly && (
        <Section title="Operations" tint="sky" modules={OPERATIONS} />
      )}
      {reports.length > 0 && (
        <Section title="Reports" tint="slate" modules={reports} />
      )}
    </div>
  );
}
