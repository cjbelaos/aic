import sharp from "sharp";
import { Readable } from "stream";
import { getDriveUploadClient } from "@/lib/googleSheets";

export const AVATAR_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Stores a profile picture as a 256px square JPEG (re-encoded here, so whatever was uploaded is
 * never served as-is) in the profile-picture Drive folder (GOOGLE_DRIVE_AVATAR_FOLDER_ID). The file is not shared
 * publicly; the app serves it through /api/images/drive/[fileId].
 */
export async function uploadAvatarImage(params: {
  imageBuffer: Buffer;
  username: string;
}): Promise<{ fileId: string }> {
  const folderId = process.env.GOOGLE_DRIVE_AVATAR_FOLDER_ID;
  // On the test site the Drive guard files every new file in STAGING_DRIVE_FOLDER_ID, whatever folder is named.
  if (!folderId && process.env.DATA_BACKEND !== "postgres") throw new Error("Missing GOOGLE_DRIVE_AVATAR_FOLDER_ID environment variable.");

  // Bound the decode (a small file can expand to hundreds of megapixels) and accept photo formats only.
  const input = sharp(params.imageBuffer, { limitInputPixels: 24_000_000, failOn: "error", animated: false });
  const meta = await input.metadata();
  if (!meta.format || !["jpeg", "png", "webp", "heif", "avif", "tiff"].includes(meta.format)) {
    throw new Error("Unsupported image format.");
  }
  const jpeg = await input
    .rotate()
    .resize(256, 256, { fit: "cover", position: "attention" })
    .jpeg({ quality: 84, mozjpeg: true })
    .toBuffer();

  const drive = await getDriveUploadClient();
  const created = await drive.files.create({
    requestBody: {
      name: `avatar_${params.username}_${Date.now()}.jpg`,
      parents: folderId ? [folderId] : [],
      mimeType: "image/jpeg",
      properties: { purpose: "avatar" },
    },
    media: { mimeType: "image/jpeg", body: Readable.from(jpeg) },
    fields: "id",
  });
  const fileId = created.data.id;
  if (!fileId) throw new Error("Drive did not return a file id.");

  return { fileId };
}

/** Best effort: an orphaned old picture is harmless, a failed profile update is not. */
export async function deleteDriveFile(fileId: string): Promise<void> {
  try {
    const drive = await getDriveUploadClient();
    await drive.files.delete({ fileId });
  } catch (error) {
    console.warn("Could not delete old avatar file:", error);
  }
}
