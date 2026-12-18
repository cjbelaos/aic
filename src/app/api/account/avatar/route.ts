import { NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth/session";
import { AVATAR_MAX_BYTES, deleteDriveFile, uploadAvatarImage } from "@/lib/avatarUpload";
import { getUserById, updateUser } from "@/lib/userSheets";

export async function POST(request: Request) {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;

  try {
    if (Number(request.headers.get("content-length") ?? 0) > AVATAR_MAX_BYTES + 64 * 1024) {
      return NextResponse.json({ error: "Picture must be 5 MB or smaller." }, { status: 413 });
    }
    const file = (await request.formData()).get("avatar");
    if (!(file instanceof File)) return NextResponse.json({ error: "Choose a picture to upload." }, { status: 400 });
    if (!file.type.startsWith("image/")) return NextResponse.json({ error: "The file must be an image." }, { status: 400 });
    if (file.size > AVATAR_MAX_BYTES) return NextResponse.json({ error: "Picture must be 5 MB or smaller." }, { status: 400 });

    const user = await getUserById(session.userId);
    if (!user) return NextResponse.json({ error: "User not found." }, { status: 404 });

    let fileId: string;
    try {
      ({ fileId } = await uploadAvatarImage({
        imageBuffer: Buffer.from(await file.arrayBuffer()),
        username: user.userId,
      }));
    } catch (error) {
      console.error("Avatar processing error:", error);
      return NextResponse.json({ error: "That image could not be read. Try a JPG or PNG." }, { status: 400 });
    }
    try {
      await updateUser(session.userId, { avatar: fileId });
    } catch (error) {
      await deleteDriveFile(fileId); // do not leave an orphan in the folder
      throw error;
    }
    // The old picture goes only after the sheet points at the new one.
    if (user.avatar) await deleteDriveFile(user.avatar);
    return NextResponse.json({ avatar: fileId });
  } catch (error) {
    console.error("Avatar upload error:", error);
    return NextResponse.json({ error: "Could not upload your picture. Try again." }, { status: 500 });
  }
}

export async function DELETE() {
  const session = await requireAuthenticatedSession();
  if (session instanceof Response) return session;
  try {
    const user = await getUserById(session.userId);
    if (user?.avatar) {
      await updateUser(session.userId, { avatar: "" });
      await deleteDriveFile(user.avatar);
    }
    return NextResponse.json({ avatar: null });
  } catch (error) {
    console.error("Avatar remove error:", error);
    return NextResponse.json({ error: "Could not remove your picture. Try again." }, { status: 500 });
  }
}
