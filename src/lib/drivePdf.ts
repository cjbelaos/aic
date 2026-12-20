import { Readable } from "node:stream";
import type { drive_v3 } from "googleapis";

/**
 * True on the Supabase build while it is a test site: stored links point at real documents, so no
 * existing Drive file may be changed. Lifts when APP_ENV=production; keep in step with protectExistingDriveFiles in
 * googleSheets.ts (which stays import-free so scripts can load it alone).
 */
export function driveIsRestricted(): boolean {
  return process.env.DATA_BACKEND === "postgres" && process.env.APP_ENV !== "production";
}

/**
 * Replaces the document's PDF (the stored file, else one of the same name in the folder), or files a
 * new one. On the test site it always files a new one. Returns the view link.
 */
export async function savePdfFile(
  drive: drive_v3.Drive,
  { fileId, folderId, name, pdf }: { fileId?: string; folderId: string; name: string; pdf: Buffer },
): Promise<string> {
  const media = { mimeType: "application/pdf", body: Readable.from(pdf) };
  let target = driveIsRestricted() ? undefined : fileId;
  if (!target && !driveIsRestricted()) {
    const escaped = name.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    const found = await drive.files.list({ q: `'${folderId}' in parents and name = '${escaped}' and trashed = false`, fields: "files(id)" });
    target = found.data.files?.[0]?.id ?? undefined;
  }
  if (target) {
    await drive.files.update({ fileId: target, requestBody: { name }, media }, { timeout: 15_000 });
  } else {
    // Never retried automatically: a lost response would leave two files.
    const created = await drive.files.create({ requestBody: { name, parents: [folderId] }, media, fields: "id" }, { timeout: 15_000, retry: false });
    target = created.data.id ?? undefined;
    if (!target) throw new Error("Drive did not return a PDF file ID.");
  }
  return `https://drive.google.com/file/d/${target}/view`;
}

/** The Drive file id inside a stored link. */
export function driveFileId(link: string | null | undefined): string | undefined {
  return link?.match(/\/d\/([\w-]+)/)?.[1] ?? link?.match(/[?&]id=([\w-]+)/)?.[1];
}
