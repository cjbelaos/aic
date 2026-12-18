/** Keeps the cached signed-in user (localStorage "auth:user") and the top-bar menu in step after a profile edit. */
export const ACCOUNT_UPDATED_EVENT = "account:updated";

export function updateStoredUser(patch: { fullName?: string; avatar?: string | null }): void {
  try {
    const raw = window.localStorage.getItem("auth:user");
    const current = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    window.localStorage.setItem("auth:user", JSON.stringify({ ...current, ...patch }));
  } catch {
    // storage unavailable: the menu will refresh on the next page load
  }
  window.dispatchEvent(new Event(ACCOUNT_UPDATED_EVENT));
}
