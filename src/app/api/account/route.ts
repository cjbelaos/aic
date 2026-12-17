import { NextResponse } from "next/server";
import { getSession, requireAuthenticatedSession, setSessionCookie } from "@/lib/auth/session";
import { getUserByIdFresh, updateUser } from "@/lib/userSheets";

/** The signed-in user's own profile. Only these three fields can be edited here; role, department and position stay admin-managed. */
export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Not authenticated." }, { status: 401 });
  const user = await getUserByIdFresh(session.userId);
  if (!user) return NextResponse.json({ error: "User not found." }, { status: 404 });
  return NextResponse.json({
    userId: user.userId,
    username: user.username,
    fullName: user.fullName,
    email: user.email,
    contactNumber: user.contactNumber,
    userRoleId: user.userRoleId,
    departmentId: user.departmentId,
    positionId: user.positionId,
    signature: user.signature ?? null,
    avatar: user.avatar ?? null,
    lastLogin: user.lastLogin,
  });
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function PATCH(request: Request) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid request." }, { status: 400 });

  const fullName = typeof body.fullName === "string" ? body.fullName.trim() : undefined;
  const email = typeof body.email === "string" ? body.email.trim() : undefined;
  const contactNumber = typeof body.contactNumber === "string" ? body.contactNumber.trim() : undefined;

  if (fullName !== undefined && (fullName.length < 2 || fullName.length > 120)) {
    return NextResponse.json({ error: "Full name must be 2 to 120 characters." }, { status: 400 });
  }
  if (email !== undefined && email !== "" && (!EMAIL.test(email) || email.length > 160)) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  }
  if (contactNumber !== undefined && !/^[0-9+()\-\s]{0,30}$/.test(contactNumber)) {
    return NextResponse.json({ error: "Contact number can only use digits, spaces, + ( ) and -." }, { status: 400 });
  }

  try {
    const updated = await updateUser(session.userId, { fullName, email, contactNumber });
    await setSessionCookie({
      ...session,
      fullName: updated.fullName,
      email: updated.email,
      contactNumber: updated.contactNumber,
    });
    return NextResponse.json({
      fullName: updated.fullName,
      email: updated.email,
      contactNumber: updated.contactNumber,
    });
  } catch (error) {
    console.error("Account update error:", error);
    return NextResponse.json({ error: "Could not save your profile. Try again." }, { status: 500 });
  }
}
