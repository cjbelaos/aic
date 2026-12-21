import { Suspense } from "react";
import { DashboardPageTitle } from "@/components/dashboard-page-title";
import { AuthGuard } from "@/components/auth/auth-guard";
import { AppSidebar } from "@/components/app-sidebar";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { UserMenu } from "@/components/user-menu";
import { ThemeToggle } from "@/components/theme-toggle";
import { InactiveProductBell } from "@/components/inactive-product-bell";
import { Separator } from "@/components/ui/separator";
import { Toaster } from "@/components/ui/sonner";
import { PageFrame } from "@/components/layout/page-frame";

export default function DashboardLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <SidebarProvider>
      <AuthGuard>
        <div className="flex min-h-screen w-full bg-background">
          <Suspense fallback={null}>
            <AppSidebar />
          </Suspense>

          {/* Added min-w-0 to prevent the flex item from expanding beyond its boundary container */}
          <div className="flex min-h-screen flex-1 min-w-0 flex-col overflow-hidden">
            {/* ── Top header bar ─────────────────────────────── */}
            {/* Same surface, radius, border and 8px gutter as the floating sidebar, and the same 56px height as its logo row, so the two read as one chrome. */}
            <header className="sticky top-0 z-20 shrink-0 px-2 pt-2">
              <div className="flex h-14 items-center gap-2 rounded-xl border border-sidebar-border bg-sidebar px-3 text-sidebar-foreground shadow-card sm:gap-3">
                {/* Left: sidebar trigger + page title */}
                <SidebarTrigger className="size-8 rounded-xl" />
                <Separator orientation="vertical" className="h-5 data-vertical:self-center" />
                <div className="min-w-0">
                  <DashboardPageTitle />
                </div>

                {/* Right: admin bell + theme toggle + user menu */}
                <div className="ml-auto flex flex-shrink-0 items-center gap-1 [&_[data-slot=button]]:rounded-xl">
                  <InactiveProductBell />
                  <ThemeToggle />
                  {/* Desktop shows the account menu in the sidebar footer; phones keep it here. */}
                  <div className="md:hidden"><UserMenu /></div>
                </div>
              </div>
            </header>

            {/* Changed overflow-auto to overflow-y-auto so page-level horizontal overflow is forbidden */}
            <main className="flex-1 min-w-0 overflow-y-auto px-3 pb-6 pt-3 sm:px-6 sm:pt-4"><PageFrame>{children}</PageFrame></main>
          </div>
        </div>
      </AuthGuard>
      <Toaster richColors position="top-right" />
    </SidebarProvider>
  );
}
