import { NextResponse } from "next/server";
import { requireAdminSession } from "@/lib/auth/session";
import { rowsFromRequest } from "@/lib/productRename/classify";
import { applyRename } from "@/lib/productRename/service";
import { RenameInputError } from "@/lib/productRename/types";
import { runSaveRequest } from "@/lib/db/routeTransaction";

export const maxDuration = 60;

export async function POST(request: Request) {
  const session = await requireAdminSession(); if (session instanceof Response) return session;
  return runSaveRequest(request, session.userId, "product.rename", async () => {
  try {
    const body = (await request.json().catch(() => ({}))) as { text?: unknown; confirmStock?: unknown };
    return NextResponse.json(await applyRename(rowsFromRequest(body), session.userId));
  } catch (error) {
    const status = error instanceof RenameInputError ? 400 : 500;
    return NextResponse.json({ error: error instanceof Error ? error.message : "Failed to rename the products." }, { status });
  }
  });
}
