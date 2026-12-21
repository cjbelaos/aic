"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { LogOut, UserRound, ChevronDown, ChevronsUpDown, PenLine, Loader2 } from "lucide-react";
import { UserAvatar } from "@/components/user-avatar";
import { ACCOUNT_UPDATED_EVENT } from "@/lib/accountEvents";
import { Button } from "@/components/ui/button";
import authService from "@/lib/services/auth.service";
import { ACCOUNTING_ROLE_ID } from "@/lib/auth/accountingAccess";
import { userService } from "@/lib/services/user.service";
import { toast } from "sonner";

interface StoredUser {
  fullName?: string;
  userName?: string;
  avatar?: string | null;
  userRoleId?: number;
  departmentId?: number | null;
  isSuperAdmin?: boolean;
}

export function UserMenu({ variant = "header" }: { variant?: "header" | "sidebar" }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [user, setUser] = useState<StoredUser>({ userName: "User" });
  const [uploading, setUploading] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function readStoredUser() {
      try {
        const raw = window.localStorage.getItem("auth:user");
        if (raw) setUser(JSON.parse(raw) as StoredUser);
      } catch {
        // ignore parse errors
      }
    }
    readStoredUser();
    // The sign-in guard fills in the name and picture a moment after load; a profile edit changes them.
    window.addEventListener(ACCOUNT_UPDATED_EVENT, readStoredUser);
    window.addEventListener("storage", readStoredUser);
    return () => {
      window.removeEventListener(ACCOUNT_UPDATED_EVENT, readStoredUser);
      window.removeEventListener("storage", readStoredUser);
    };
  }, []);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const handleSignOut = async () => {
    try {
      await authService.logout();
    } catch {
      // continue even if logout request fails
    }
    window.localStorage.removeItem("auth:user");
    router.replace("/");
  };

  const handleSignatureUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Validate it's a PNG image
    if (!file.type.startsWith("image/")) {
      toast.error(
        "Please select an image file (PNG with transparent background recommended).",
      );
      return;
    }

    setUploading(true);
    const toastId = toast.loading("Uploading signature...");

    try {
      const username = user.userName;
      if (!username) {
        toast.error("User identity not found. Please re-login.");
        return;
      }

      await userService.uploadSignature(file, username);
      toast.success("Signature uploaded successfully!", { id: toastId });
      setOpen(false);
    } catch (err: any) {
      toast.error(err.message || "Failed to upload signature.", {
        id: toastId,
      });
    } finally {
      setUploading(false);
      // Reset file input
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const displayName = user.fullName || user.userName || "User";
  const viewOnly = user.userRoleId === ACCOUNTING_ROLE_ID && !user.isSuperAdmin;
  const roleLabel = user.isSuperAdmin
    ? "Super Admin"
    : user.userRoleId === 1
      ? "Admin"
      : viewOnly
        ? "Accounting (View Only)"
        : "User";
  const inSidebar = variant === "sidebar";

  return (
    <div ref={menuRef} className="relative">
      {inSidebar ? (
        <button
          type="button"
          className="flex w-full items-center gap-2 rounded-xl p-1.5 text-left outline-hidden ring-sidebar-ring transition-colors hover:bg-sidebar-accent focus-visible:ring-2 group-data-[collapsible=icon]:size-8 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-0"
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
          aria-haspopup="true"
          aria-label={`Account menu for ${displayName}`}
        >
          <UserAvatar name={displayName} avatar={user.avatar} size={28} />
          <span className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
            <span className="block truncate text-xs font-semibold leading-tight">{displayName}</span>
            <span className="block truncate text-[10px] font-medium uppercase leading-tight tracking-wider text-muted-foreground">{roleLabel}</span>
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground group-data-[collapsible=icon]:hidden" />
        </button>
      ) : (
      <Button
        type="button"
        variant="ghost"
        className="flex h-9 md:h-8 items-center gap-2 rounded-md px-3 text-sm font-medium"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="true"
      >
        <UserAvatar name={displayName} avatar={user.avatar} size={24} />
        <span className="hidden max-w-40 truncate sm:block">{displayName}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 text-muted-foreground transition-transform duration-200 ${
            open ? "rotate-180" : ""
          }`}
        />
      </Button>
      )}

      {open && (
        <div
          className={
            inSidebar
              ? "absolute bottom-full left-0 z-50 mb-2 w-56 origin-bottom-left rounded-xl border border-border bg-popover p-1 shadow-lg group-data-[collapsible=icon]:bottom-0 group-data-[collapsible=icon]:left-full group-data-[collapsible=icon]:mb-0 group-data-[collapsible=icon]:ml-3"
              : "absolute right-0 z-50 mt-1 w-56 origin-top-right rounded-md border border-border bg-popover p-1 shadow-md"
          }
          role="menu"
        >
          <div className="flex items-center gap-2 rounded-sm px-3 py-2">
            <UserAvatar name={displayName} avatar={user.avatar} size={32} />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{displayName}</p>
              {(user.userRoleId || user.isSuperAdmin) && (
                <p className="text-xs text-muted-foreground capitalize">{roleLabel}</p>
              )}
            </div>
          </div>

          <div className="my-1 h-px bg-border" />

          <Link
            href="/dashboard/account"
            role="menuitem"
            onClick={() => setOpen(false)}
            className="flex w-full items-center gap-2 rounded-sm px-3 py-2 text-sm hover:bg-accent hover:text-accent-foreground transition-colors"
          >
            <UserRound className="h-4 w-4" />
            My account
          </Link>

          {!viewOnly && (
            <>
              {/* Upload Signature Button */}
              <button
                role="menuitem"
                className="flex w-full items-center gap-2 rounded-sm px-3 py-2 text-sm hover:bg-accent hover:text-accent-foreground transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
              >
                {uploading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <PenLine className="h-4 w-4" />
                )}
                {uploading ? "Uploading..." : "Upload e-Signature"}
              </button>

              {/* Hidden file input */}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handleSignatureUpload}
              />

              <div className="my-1 h-px bg-border" />
            </>
          )}

          <button
            role="menuitem"
            className="flex w-full items-center gap-2 rounded-sm px-3 py-2 text-sm text-destructive hover:bg-accent hover:text-accent-foreground transition-colors"
            onClick={handleSignOut}
          >
            <LogOut className="h-4 w-4" />
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
