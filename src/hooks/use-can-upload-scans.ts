"use client";

import { useEffect, useState } from "react";

/** Whether the signed-in user may upload scanned DR / SI / SR copies (the server enforces it too). */
export function useCanUploadScans(): boolean {
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (!cancelled) setAllowed(body?.result?.canUploadScans === true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return allowed;
}
