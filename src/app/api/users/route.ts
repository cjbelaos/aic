import { NextRequest, NextResponse } from "next/server";
import { addUser, getUsers, getUserByUsername } from "@/lib/userSheets";
import {
  requireAdminSession,
  requireAuthenticatedSession,
} from "@/lib/auth/session";
import { toPublicUser } from "@/lib/userSheets";
import type { CreateUserInput } from "@/types/user";
import { withSharedReads } from "@/lib/googleSheets";

function parseNumericId(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === "") return fallback;
  const num = Number(value);
  return isNaN(num) ? fallback : num;
}

// Reads over the Google Sheets limit wait and retry.
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;

  try {
    // Support username lookup via query parameter: /api/users?username=xxx
    // Support userId lookup via query parameter: /api/users?userId=xxx
    // (authenticated-only, so any logged-in user can resolve their name)
    const { searchParams } = new URL(request.url);
    const usernameQuery = searchParams.get("username");
    const userIdQuery = searchParams.get("userId");

    if (usernameQuery) {
      const user = await getUserByUsername(usernameQuery);
      if (!user) {
        return NextResponse.json({ error: "User not found." }, { status: 404 });
      }
      return NextResponse.json(toPublicUser(user), { status: 200 });
    }

    const users = await withSharedReads(() => getUsers());

    if (userIdQuery) {
      const user = users.find(
        (u) => u.userId === (userIdQuery || "").toString().trim(),
      );
      if (user) {
        // users are already PublicUser objects (getUsers() maps them).
        return NextResponse.json(user, { status: 200 });
      }
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }

    return NextResponse.json(users, { status: 200 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to fetch users.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await requireAdminSession();
  if (session instanceof Response) return session;

  try {
    const body = await request.json();
    const input: CreateUserInput = {
      username: String(body.username || "").trim(),
      fullName: String(body.fullName || "").trim(),
      email: String(body.email || "").trim(),
      contactNumber: String(body.contactNumber || "").trim(),
      password: String(body.password || ""),
      userRoleId: parseNumericId(body.userRoleId, 2),
      departmentId: parseNumericId(body.departmentId, 0),
      positionId: parseNumericId(body.positionId, 0),
      requiresApproval:
        body.requiresApproval === undefined
          ? true
          : Boolean(body.requiresApproval),
    };

    const user = await addUser(input);
    return NextResponse.json(user, { status: 201 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to create user.";
    const status = message.includes("already exists") ? 409 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
