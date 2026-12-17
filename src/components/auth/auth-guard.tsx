"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import authService from "@/lib/services/auth.service";

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    authService
      .me()
      .then((res) => {
        if (res.isSuccess) {
          // Refresh stored user info from server
          window.localStorage.setItem(
            "auth:user",
            JSON.stringify({
              userId: res.result?.userId ?? "",
              userName: res.result?.userName ?? "",
              fullName: res.result?.fullName ?? "",
              avatar: res.result?.avatar ?? null,
              userRoleId: res.result?.userRoleId ?? 2,
              departmentId: res.result?.departmentId ?? null,
              positionId: res.result?.positionId ?? null,
              isSuperAdmin: res.result?.isSuperAdmin === true,
            }),
          );
          setReady(true);
        } else {
          router.replace("/");
        }
      })
      .catch((error: unknown) => {
        // Only a real "not signed in" answer sends the user to the login page; a network or Sheets hiccup should not.
        const status = (error as { response?: { status?: number } })?.response?.status;
        if (status === 401 || status === 403) router.replace("/");
      });
  }, [router]);

  if (!ready) {
    return null;
  }

  return <>{children}</>;
}
