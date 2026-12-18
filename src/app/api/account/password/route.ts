import { NextResponse } from "next/server";
import { requireAuthenticatedSession, setSessionCookie } from "@/lib/auth/session";
import { passwordFingerprint, verifyPassword } from "@/lib/password";
import { getUserById, getUserByIdFresh, updateUser } from "@/lib/userSheets";

const MIN_LENGTH = 8;
const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60 * 1000;
/** Failed current-password attempts per user. In memory: it slows guessing from a stolen session, it is not a lockout service. */
const failures = new Map<string, { count: number; first: number }>();

export async function POST(request: Request) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;

  const entry = failures.get(session.userId);
  if (entry && Date.now() - entry.first > WINDOW_MS) failures.delete(session.userId);
  if ((failures.get(session.userId)?.count ?? 0) >= MAX_FAILURES) {
    return NextResponse.json({ error: "Too many incorrect attempts. Try again in 15 minutes." }, { status: 429 });
  }

  const body = (await request.json().catch(() => null)) as { currentPassword?: unknown; newPassword?: unknown } | null;
  const currentPassword = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  const newPassword = typeof body?.newPassword === "string" ? body.newPassword : "";

  if (!currentPassword || !newPassword) {
    return NextResponse.json({ error: "Enter your current and new password." }, { status: 400 });
  }
  if (newPassword.length < MIN_LENGTH) {
    return NextResponse.json({ error: `New password must be at least ${MIN_LENGTH} characters.` }, { status: 400 });
  }

  const user = await getUserById(session.userId);
  if (!user) return NextResponse.json({ error: "User not found." }, { status: 404 });

  if (!verifyPassword(currentPassword, user.passwordHash, user.salt)) {
    const current = failures.get(session.userId);
    failures.set(session.userId, { count: (current?.count ?? 0) + 1, first: current?.first ?? Date.now() });
    return NextResponse.json({ error: "Current password is incorrect.", field: "currentPassword" }, { status: 400 });
  }
  if (newPassword === currentPassword) {
    return NextResponse.json({ error: "New password must be different from the current one.", field: "newPassword" }, { status: 400 });
  }

  try {
    await updateUser(session.userId, { password: newPassword });
    failures.delete(session.userId);
    // Every older session is now invalid; this device gets a fresh one so the user stays signed in.
    const changed = await getUserByIdFresh(session.userId);
    if (changed) await setSessionCookie({ ...session, pwv: passwordFingerprint(changed.passwordHash, changed.salt) });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("Password change error:", error);
    return NextResponse.json({ error: "Could not change your password. Try again." }, { status: 500 });
  }
}
