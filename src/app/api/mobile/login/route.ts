import { NextResponse } from "next/server";
import { getUserByUsername, updateLastLogin, toPublicUser } from "@/lib/userSheets";
import { hashPassword } from "@/lib/password";
import { signMobileToken } from "@/lib/jwt";
import { isAccessAllowed } from "@/lib/auth/session";
import { ACCOUNTING_ROLE_ID } from "@/lib/auth/accountingAccess";
import { isSuperAdminUserId } from "@/lib/auth/superAdmin";

/**
 * POST /api/mobile/login
 *
 * Authenticates a mobile user against the `Users` sheet and issues a JWT
 * valid for 30 days.
 *
 * Body: { "username": string, "password": string }
 * 200:  { "token": string, "user": PublicUser }
 */
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const username = String(body.username || "").trim();
    const password = String(body.password || "");

    // 1. Validate presence of username/password
    if (!username || !password) {
      return NextResponse.json(
        { error: "Username and password are required." },
        { status: 400 },
      );
    }

    // 2. Retrieve user from the Users sheet
    const user = await getUserByUsername(username);
    if (!user) {
      return NextResponse.json(
        { error: "Invalid username or password." },
        { status: 401 },
      );
    }

    // 3. Hash the provided password with the user's salt and compare
    const computedHash = hashPassword(password, user.salt);
    if (computedHash !== user.passwordHash) {
      return NextResponse.json(
        { error: "Invalid username or password." },
        { status: 401 },
      );
    }

    // Restricted environments (staging) admit only allow-listed users.
    if (!isAccessAllowed(user.userId)) {
      return NextResponse.json(
        { error: "This environment is restricted. Your account doesn't have access." },
        { status: 403 },
      );
    }
    if (!user.active) {
      return NextResponse.json(
        { error: "This account is deactivated. Contact an administrator." },
        { status: 403 },
      );
    }

    if (user.userRoleId === ACCOUNTING_ROLE_ID && !isSuperAdminUserId(user.userId)) {
      return NextResponse.json(
        { error: "This account is view only and cannot use the mobile app." },
        { status: 403 },
      );
    }

    // 4. Update last login timestamp (Users!K)
    await updateLastLogin(user.userId);

    // 5. Generate the mobile JWT
    const token = signMobileToken({
      userId: user.userId,
      username: user.username,
      userRoleId: user.userRoleId,
    });

    // 6. Return token + public profile
    return NextResponse.json({
      token,
      user: toPublicUser(user),
    });
  } catch (error) {
    // Infrastructure details (database, Google) stay in the server log, not on the sign-in page.
    console.error("Sign-in failed:", error);
    const message = "Sign-in is temporarily unavailable. Please try again shortly.";
    return NextResponse.json(
      { error: message },
      { status: 500 },
    );
  }
}
