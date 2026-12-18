// What the Accounting (View Only) role may request. Everything not listed is
// refused, so new routes are closed to this role until added here.
// No imports: the sidebar (client) and the test script load this file too.

export const ACCOUNTING_ROLE_ID = 3;
export const ACCOUNTING_HOME = "/dashboard/service-invoices";

// Sibling routes that sit where an invoice number would.
const NOT_INVOICE_NO = "(?!(?:save-pdf|tracker-sync|upload-scanned|test-duplicate-items)$)";

const READS: readonly RegExp[] = [
  /^\/$/,
  /^\/dashboard\/(?:service|sales)-invoices$/,
  /^\/api\/auth\/me$/,
  // Own profile and password: scoped to the signed-in user by the routes themselves.
  /^\/dashboard\/account$/,
  /^\/api\/account$/,
  /^\/api\/(?:service|sales)-invoices$/,
  new RegExp(`^/api/(?:service|sales)-invoices/${NOT_INVOICE_NO}[^/]+$`),
  /^\/api\/companies$/,
  // Preparer's signature on a printed invoice.
  /^\/api\/users$/,
  /^\/api\/images\/drive\/[^/]+$/,
];

const POSTS: readonly string[] = ["/api/auth/login", "/api/auth/logout", "/api/account/password", "/api/account/avatar"];

export function isAllowedForAccounting(method: string, pathname: string): boolean {
  if (method === "GET") return READS.some((pattern) => pattern.test(pathname));
  if (method === "PATCH") return pathname === "/api/account";
  if (method === "DELETE") return pathname === "/api/account/avatar";
  return method === "POST" && POSTS.includes(pathname);
}
