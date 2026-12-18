import crypto from "crypto";
import { cookies } from "next/headers";
import { ACCOUNTING_ROLE_ID } from "@/lib/auth/accountingAccess";
import { isSuperAdmin } from "@/lib/auth/superAdmin";
import type { SessionUser } from "@/types/user";

export const SESSION_COOKIE = "aic_session";
const SESSION_MAX_AGE = 60 * 60 * 24 * 7;

const DEV_SESSION_SECRET = "aic-dev-session-secret";

/**
 * Session cookies carry the user's identity and role, so the signing secret must
 * be private. Production refuses to sign or verify without a real secret rather
 * than fall back to the well-known development value.
 */
function getSessionSecret(): string {
  const secret = process.env.AUTH_SESSION_SECRET;
  if (process.env.NODE_ENV !== "production") return secret || DEV_SESSION_SECRET;
  if (!secret || secret === DEV_SESSION_SECRET || secret.length < 32) {
    throw new Error("AUTH_SESSION_SECRET must be set to a random value of at least 32 characters in production.");
  }
  return secret;
}

/**
 * Optional allow-list for restricted deployments (staging). When
 * ACCESS_ALLOWED_USER_IDS holds comma-separated user IDs, only those users can
 * sign in or use a session; every other account copied into the environment
 * is refused. Unset (production), every valid user is allowed.
 */
export function isAccessAllowed(userId: string): boolean {
  const configured = process.env.ACCESS_ALLOWED_USER_IDS?.trim();
  if (!configured) return true;
  return configured.split(",").map((id) => id.trim()).filter(Boolean).includes(userId);
}

function signPayload(payload: string): string {
  return crypto
    .createHmac("sha256", getSessionSecret())
    .update(payload)
    .digest("base64url");
}

export function createSessionToken(user: SessionUser): string {
  const payload = Buffer.from(JSON.stringify(user)).toString("base64url");
  const signature = signPayload(payload);
  return `${payload}.${signature}`;
}

export function parseSessionToken(token: string): SessionUser | null {
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;

  const expected = signPayload(payload);
  const expectedBuffer = Buffer.from(expected);
  const signatureBuffer = Buffer.from(signature);

  if (
    expectedBuffer.length !== signatureBuffer.length ||
    !crypto.timingSafeEqual(expectedBuffer, signatureBuffer)
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as SessionUser;

    if (!parsed.username) return null;
    if (!isAccessAllowed(parsed.userId)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function getSession(): Promise<SessionUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const user = parseSessionToken(token);
  if (!user) return null;
  // Imported here so the proxy, which only parses tokens, stays free of Sheets.
  const { getUserById } = await import("@/lib/userSheets");
  const { passwordFingerprint } = await import("@/lib/password");
  let record;
  try {
    record = await getUserById(user.userId);
  } catch {
    return user; // a Sheets outage or quota error must not sign everyone out
  }
  if (record?.active === false) return null;
  // A session issued before the password last changed is no longer valid. Sessions that predate
  // this field (no pwv) stay valid until they expire.
  if (record && user.pwv && user.pwv !== passwordFingerprint(record.passwordHash, record.salt)) return null;
  return user;
}

export async function setSessionCookie(user: SessionUser): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE, createSessionToken(user), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE);
}

export function isAdminRole(userRoleId: number): boolean {
  return userRoleId === 1;
}

/**
 * Role-based admin OR an allow-listed Super Admin account (see
 * `superAdmin.ts`). Server-side gates should use this helper so a Super Admin
 * is treated exactly like an Admin.
 */
export function isAdminUser(user: SessionUser): boolean {
  return isAdminRole(user.userRoleId) || isSuperAdmin(user);
}

/** Accounting (View Only) role; a Super Admin is never restricted. */
export function isViewOnlyUser(user: SessionUser): boolean {
  return user.userRoleId === ACCOUNTING_ROLE_ID && !isSuperAdmin(user);
}

export async function requireAuthenticatedSession(): Promise<
  SessionUser | Response
> {
  const session = await getSession();
  if (!session) {
    return Response.json(
      { error: "Authentication required." },
      { status: 401 },
    );
  }
  return session;
}

export async function requireAdminSession(): Promise<SessionUser | Response> {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;

  if (!isAdminUser(session)) {
    return Response.json(
      { error: "Forbidden. Admin access required." },
      { status: 403 },
    );
  }

  return session;
}
