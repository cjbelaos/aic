"use client";

import { Fragment, useEffect, useId, useState, type ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  ChevronDown,
  LayoutDashboard,
  type LucideIcon,
  Package,
  Boxes,
  Users,
  Building2,
  Cpu,
  ShoppingCart,
  TrendingUp,
  ClipboardList,
  Settings,
  Ruler,
  FileText,
  UserCog,
  MapPin,
  BarChart3,
  ShieldCheck,
  Receipt,
  Share2,
  CalendarCheck,
  Truck,
  Car,
  BriefcaseBusiness,
  FileSignature,
  ClipboardCheck,
  CalendarDays,
  Warehouse,
  ArrowLeftRight,
  PackageMinus,
  BadgeCheck,
  RefreshCw,
  CalendarClock,
} from "lucide-react";
import {
  Sidebar,
  SidebarContent,
  SidebarHeader,
  SidebarFooter,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarGroupContent,
  useSidebar,
} from "@/components/ui/sidebar";
import { UserMenu } from "@/components/user-menu";
import { ACCOUNTING_ROLE_ID } from "@/lib/auth/accountingAccess";

interface StoredUser {
  userId?: string;
  departmentId?: number;
  userRoleId?: number;
  isSuperAdmin?: boolean;
}

interface ReportAccessResponse {
  canAccess?: boolean;
}

interface FuelPriceAccessResponse {
  canManage?: boolean;
}

function getStoredDepartmentId(): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem("auth:user");
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredUser;
    return typeof parsed.departmentId === "number" ? parsed.departmentId : null;
  } catch {
    return null;
  }
}

function getStoredRoleId(): number | null {
  if (typeof window === "undefined") return null;
  try { const raw = window.localStorage.getItem("auth:user"); const value = raw ? JSON.parse(raw) as StoredUser : null; return typeof value?.userRoleId === "number" ? value.userRoleId : null; } catch { return null; }
}

/**
 * Super Admin flag persisted by AuthGuard/login from `/api/auth/me`. Super
 * Admins see every navigation group regardless of role or department.
 */
function getStoredSuperAdmin(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.localStorage.getItem("auth:user");
    if (!raw) return false;
    const value = JSON.parse(raw) as StoredUser;
    return value?.isSuperAdmin === true;
  } catch {
    return false;
  }
}

type NavigationItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  children?: NavigationItem[];
};

function NavigationGroup({
  label,
  active,
  route,
  children,
}: {
  label: string;
  active: boolean;
  route: string;
  children: ReactNode;
}) {
  const { isMobile, state } = useSidebar();
  const iconRail = !isMobile && state === "collapsed";
  const contentId = useId();
  const preferenceKey = `aic:sidebar:${label}`;
  const [expanded, setExpanded] = useState(() => {
    try {
      const saved = window.localStorage.getItem(preferenceKey);
      return saved === null ? label === "Main" : saved === "true";
    } catch {
      return label === "Main";
    }
  });
  const [dismissedRoute, setDismissedRoute] = useState<string>();
  if (dismissedRoute && dismissedRoute !== route) setDismissedRoute(undefined);
  const open = expanded || (active && dismissedRoute !== route);

  function toggle() {
    setExpanded(!open);
    setDismissedRoute(open && active ? route : undefined);
    try {
      window.localStorage.setItem(preferenceKey, String(!open));
    } catch {
      // Keep the in-memory preference when browser storage is unavailable.
    }
  }

  return (
    <SidebarGroup className="py-1">
      {!iconRail && (
        <SidebarGroupLabel asChild className="h-10 justify-between rounded-lg text-left text-[10px] font-semibold uppercase tracking-wider hover:bg-sidebar-accent md:h-8">
          <button type="button" aria-expanded={open} aria-controls={contentId} onClick={toggle}>
            {label}
            <ChevronDown className={open ? "rotate-180" : undefined} />
          </button>
        </SidebarGroupLabel>
      )}
      <SidebarGroupContent id={contentId} hidden={!open && !iconRail}>
        <SidebarMenu>{children}</SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

export function AppSidebar() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { isMobile, state } = useSidebar();
  const [departmentId] = useState<number | null>(getStoredDepartmentId);
  const [roleId] = useState<number | null>(getStoredRoleId);
  const [superAdmin] = useState<boolean>(getStoredSuperAdmin);
  const [canSeeTechnicianEarnings, setCanSeeTechnicianEarnings] =
    useState(false);
  const [canSeeMonthlySummary, setCanSeeMonthlySummary] = useState(false);
  const [canSeeExpenseAnalytics, setCanSeeExpenseAnalytics] = useState(false);
  const [canManageFuelPrice, setCanManageFuelPrice] = useState(false);
  const [canSeeVehicleSchedule, setCanSeeVehicleSchedule] = useState(false);
  // Collapsed rail: the item whose sub-links are showing, positioned beside it (fixed, so the scrolling rail cannot clip it).
  const [flyout, setFlyout] = useState<{ href: string; top: number; left: number } | null>(null);
  const canSeeTravel = departmentId === 1 || superAdmin;
  const isAdmin = roleId === 1 || superAdmin;
  const viewOnly = roleId === ACCOUNTING_ROLE_ID && !superAdmin;

  useEffect(() => {
    if (viewOnly) return;
    let mounted = true;
    void fetch("/api/reports/technician-earnings/access")
      .then(async (response) => {
        if (!response.ok) return false;
        const body = (await response.json()) as ReportAccessResponse;
        return body.canAccess === true;
      })
      .then((canAccess) => {
        if (mounted) setCanSeeTechnicianEarnings(canAccess);
      })
      .catch(() => {
        if (mounted) setCanSeeTechnicianEarnings(false);
      });
    return () => {
      mounted = false;
    };
  }, [viewOnly]);

  /**
   * Monthly Summary is a confidential profit report, so it shares the same gate
   * as Technician Earnings: CEO, CFO, COO or the Super Admin allow-list.
   */
  useEffect(() => {
    if (viewOnly) return;
    let mounted = true;
    void fetch("/api/reports/monthly-summary/access")
      .then(async (response) => {
        if (!response.ok) return false;
        const body = (await response.json()) as ReportAccessResponse;
        return body.canAccess === true;
      })
      .then((canAccess) => {
        if (mounted) setCanSeeMonthlySummary(canAccess);
      })
      .catch(() => {
        if (mounted) setCanSeeMonthlySummary(false);
      });
    return () => {
      mounted = false;
    };
  }, [viewOnly]);

  useEffect(() => {
    if (viewOnly) return;
    let mounted = true;
    void fetch("/api/fti/fuel-price")
      .then(async (response) => {
        if (!response.ok) return false;
        const body = (await response.json()) as FuelPriceAccessResponse;
        return body.canManage === true;
      })
      .then((canManage) => {
        if (mounted) setCanManageFuelPrice(canManage);
      })
      .catch(() => {
        if (mounted) setCanManageFuelPrice(false);
      });
    return () => {
      mounted = false;
    };
  }, [viewOnly]);


  useEffect(() => {
    if (viewOnly) return;
    let mounted = true;
    void fetch("/api/reports/expense-analytics/access")
      .then(async (response) => (response.ok ? ((await response.json()) as ReportAccessResponse).canAccess === true : false))
      .catch(() => false)
      .then((canAccess) => {
        if (mounted) setCanSeeExpenseAnalytics(canAccess);
      });
    return () => {
      mounted = false;
    };
  }, [viewOnly]);

  /** Vehicle Schedule: Admin department and Super Admin only; the server decides and enforces it. */
  useEffect(() => {
    if (viewOnly) return;
    let mounted = true;
    void fetch("/api/vehicle-schedule/access")
      .then(async (response) => (response.ok ? ((await response.json()) as ReportAccessResponse).canAccess === true : false))
      .catch(() => false)
      .then((canAccess) => {
        if (mounted) setCanSeeVehicleSchedule(canAccess);
      });
    return () => {
      mounted = false;
    };
  }, [viewOnly]);

const sections: { label: string; items: NavigationItem[] }[] = [
    { label: "Main", items: [
        { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
        ...(canSeeTechnicianEarnings ? [{ href: "/dashboard/technician-earnings", label: "Technician Earnings", icon: BarChart3 }] : []),
        ...(canSeeMonthlySummary ? [{ href: "/dashboard/monthly-summary", label: "Monthly Summary", icon: TrendingUp }] : []),
    ] },
    ...(canSeeExpenseAnalytics ? [{ label: "Reports", items: [
        { href: "/dashboard/expense-analytics", label: "Expense Analytics", icon: BarChart3 },
        { href: "/dashboard/shared-reports", label: "Shared Reports", icon: Share2 },
    ] }] : []),
    { label: "Inventory", items: [
        { href: "/dashboard/inventory", label: "Stock on Hand", icon: Warehouse },
        { href: "/dashboard/stock-transfers", label: "Stock Transfers", icon: ArrowLeftRight },
        { href: "/dashboard/stock-releases", label: "Stock Releases", icon: PackageMinus },
        { href: "/dashboard/stock-approvals", label: "Stock Approvals", icon: BadgeCheck },
        { href: "/dashboard/products", label: "Products", icon: Package },
        { href: "/dashboard/product-categories", label: "Product Categories", icon: Ruler },
        { href: "/dashboard/product-units", label: "Product Units", icon: Ruler },
        { href: "/dashboard/machines", label: "Machines", icon: Cpu },
        { href: "/dashboard/vehicles", label: "Vehicles", icon: Car },
        ...(canSeeVehicleSchedule ? [{ href: "/dashboard/vehicle-schedule", label: "Vehicle Schedule", icon: CalendarClock }] : []),
    ] },
    { label: "Purchasing", items: [
        { href: "/dashboard/purchase-requests", label: "Purchase Requests", icon: ClipboardList },
        { href: "/dashboard/purchase-orders", label: "Purchase Orders", icon: ShoppingCart },
        ...(isAdmin ? [{ href: "/dashboard/warehouses", label: "Warehouses", icon: Building2 }] : []),
        { href: "/dashboard/supplier-products", label: "Supplier Products", icon: Boxes },
        ...(isAdmin ? [{ href: "/dashboard/payment-terms", label: "Payment Terms", icon: CalendarDays }] : []),
    ] },
    { label: "Contacts & Parties", items: [
        { href: "/dashboard/companies", label: "Companies", icon: Building2, children: [
          { href: "/dashboard/companies?type=customer", label: "Customers", icon: Users },
          { href: "/dashboard/companies?type=supplier", label: "Suppliers", icon: Building2 },
        ] },
        { href: "/dashboard/customer-prices", label: "Customer Prices", icon: TrendingUp },
        { href: "/dashboard/customer-contracts", label: "Customer Contracts", icon: FileSignature },
    ] },
    { label: "Sales & Collections", items: [
        { href: "/dashboard/delivery-releases", label: "Delivery Receipts", icon: Truck },
        { href: "/dashboard/service-invoices", label: "Service Invoices", icon: Receipt },
        { href: "/dashboard/sales-invoices", label: "Sales Invoices", icon: Receipt },
        { href: "/dashboard/proforma-invoices", label: "Proforma Invoices", icon: FileText },
        { href: "/dashboard/contract-releases", label: "Contract Releases", icon: CalendarCheck },
        { href: "/dashboard/contract-analytics", label: "Contract Analytics", icon: BarChart3 },
        { href: "/dashboard/collections", label: "Collections", icon: CalendarCheck },
        { href: "/dashboard/quotations", label: "Quotations", icon: FileText },
        { href: "/dashboard/sales-orders", label: "Sales Orders", icon: TrendingUp },
        { href: "/dashboard/document-tracker", label: "Document Tracker", icon: ClipboardCheck },
    ] },
    { label: "Administration", items: [
        { href: "/dashboard/users", label: "User Management", icon: UserCog },
        { href: "/dashboard/user-approvers", label: "User Approvers", icon: ShieldCheck },
        { href: "/dashboard/positions", label: "Positions", icon: BriefcaseBusiness },
        ...(isAdmin ? [{ href: "/dashboard/admin/mirror", label: "Sheets Mirror", icon: RefreshCw }] : []),
    ] },
    { label: "Expenses", items: [
        { href: "/dashboard/expense-liquidation", label: "Expense Liquidation", icon: Receipt },
    ] },
    ...(canSeeTravel ? [{ label: "Technician", items: [
        { href: "/dashboard/field-travel-itinerary", label: "Field Technician Itinerary", icon: MapPin },
        { href: "/dashboard/fti-summary-report", label: "FTI Summary Report", icon: BarChart3 },
        ...(canManageFuelPrice ? [{ href: "/dashboard/fti-fuel-price", label: "Fuel Price Settings", icon: Settings }] : []),
        { href: "/dashboard/location-addresses", label: "Location Addresses", icon: MapPin },
    ] }] : []),
  ];

  const visibleSections = viewOnly
    ? sections
        .filter(({ label }) => label === "Sales & Collections")
        .map((section) => ({ ...section, items: section.items.filter(({ href }) => href === "/dashboard/service-invoices" || href === "/dashboard/sales-invoices") }))
    : sections;

  function isCurrent(item: NavigationItem): boolean {
    const [href, query] = item.href.split("?");
    if (query) return pathname === href && searchParams.get("type") === query.slice("type=".length);
    return pathname === href && !item.children?.some(isCurrent);
  }

  function isActive(item: NavigationItem): boolean {
    return isCurrent(item) ||
      (item.href !== "/dashboard" && pathname.startsWith(`${item.href}/`));
  }

  const iconRail = !isMobile && state === "collapsed";
  const activeStyle = "rounded-lg data-[active=true]:[&>svg]:text-sidebar-primary data-[active=true]:bg-sidebar-accent data-[active=true]:font-semibold data-[active=true]:text-sidebar-accent-foreground";

  return (
    <Sidebar collapsible="icon" variant="floating">
      <SidebarHeader className="h-14 shrink-0 justify-center border-b border-sidebar-border p-0">
        <Link
          href="/dashboard"
          aria-label="AIC dashboard"
          className="flex h-full items-center gap-2 rounded-t-xl px-3 hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sidebar-ring group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0"
        >
          <Image src="/logo.png" alt="" width={28} height={28} className="shrink-0 object-contain" />
          <span className="bg-linear-to-r from-[oklch(0.42_0.16_264)] via-[oklch(0.55_0.12_225)] to-[oklch(0.56_0.16_140)] bg-clip-text text-lg font-extrabold leading-none tracking-[0.16em] text-transparent group-data-[collapsible=icon]:hidden dark:from-[oklch(0.76_0.12_240)] dark:via-[oklch(0.8_0.12_200)] dark:to-[oklch(0.82_0.18_135)]">AIC</span>
        </Link>
      </SidebarHeader>

      <SidebarContent role="navigation" aria-label="Dashboard navigation">
        {visibleSections.map(({ label, items }) => (
          <Fragment key={label}>
            <NavigationGroup
              label={label}
              active={items.some((item) => isActive(item) || item.children?.some(isActive))}
              route={pathname}
            >
              {items.map((item) => (
                <SidebarMenuItem
                  key={item.href}
                  onMouseEnter={item.children && iconRail ? (event) => { const box = event.currentTarget.getBoundingClientRect(); setFlyout({ href: item.href, top: box.top, left: box.right }); } : undefined}
                  onMouseLeave={item.children && iconRail ? () => setFlyout(null) : undefined}
                  onFocus={item.children && iconRail ? (event) => { const box = event.currentTarget.getBoundingClientRect(); setFlyout({ href: item.href, top: box.top, left: box.right }); } : undefined}
                  onBlur={item.children && iconRail ? (event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFlyout(null); } : undefined}
                >
                  <SidebarMenuButton asChild isActive={isActive(item) || (iconRail && item.children?.some(isCurrent))} tooltip={item.children && iconRail ? undefined : item.label} className={activeStyle}>
                    <Link href={item.href} aria-current={isCurrent(item) ? "page" : isActive(item) ? "location" : undefined}>
                      <item.icon />
                      <span>{item.label}</span>
                    </Link>
                  </SidebarMenuButton>
                  {item.children && iconRail && flyout?.href === item.href && (
                    <div className="fixed z-50 pl-3" style={{ top: flyout.top, left: flyout.left }}>
                      <div role="menu" aria-label={item.label} className="w-48 rounded-xl border border-sidebar-border bg-popover p-1 text-popover-foreground shadow-lg">
                        <p className="px-2 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{item.label}</p>
                        {item.children.map((child) => (
                          <Link
                            key={child.href}
                            href={child.href}
                            role="menuitem"
                            aria-current={isCurrent(child) ? "page" : undefined}
                            className="flex h-8 items-center gap-2 rounded-lg px-2 text-sm hover:bg-sidebar-accent data-[active=true]:bg-sidebar-accent data-[active=true]:font-semibold"
                            data-active={isCurrent(child)}
                          >
                            <child.icon className="size-4 shrink-0" />
                            <span className="truncate">{child.label}</span>
                          </Link>
                        ))}
                      </div>
                    </div>
                  )}
                  {item.children && (
                    <SidebarMenuSub>
                      {item.children.map((child) => (
                        <SidebarMenuSubItem key={child.href}>
                          <SidebarMenuSubButton asChild isActive={isCurrent(child)} className={activeStyle}>
                            <Link href={child.href} aria-current={isCurrent(child) ? "page" : undefined}>
                              <child.icon />
                              <span>{child.label}</span>
                            </Link>
                          </SidebarMenuSubButton>
                        </SidebarMenuSubItem>
                      ))}
                    </SidebarMenuSub>
                  )}
                </SidebarMenuItem>
              ))}
            </NavigationGroup>
          </Fragment>
        ))}
      </SidebarContent>

      <SidebarFooter className="shrink-0 border-t border-sidebar-border">
        <UserMenu variant="sidebar" />
      </SidebarFooter>
    </Sidebar>
  );
}
