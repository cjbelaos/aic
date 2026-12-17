import crypto from "crypto";

export function generateSalt(): string {
  return crypto.randomBytes(4).toString("hex");
}

export function hashPassword(password: string, salt: string): string {
  return crypto.createHash("sha256").update(`${password}${salt}`).digest("hex");
}

/** Short fingerprint of the stored credential. A session carries it, so changing the password ends every older session. */
export function passwordFingerprint(storedHash: string, salt: string): string {
  return crypto.createHash("sha256").update(`${storedHash}:${salt}`).digest("hex").slice(0, 12);
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function verifyPassword(
  password: string,
  storedHash: string,
  salt: string,
): boolean {
  const plainHash = crypto.createHash("sha256").update(password).digest("hex");
  if (sameHash(plainHash, storedHash)) return true;
  if (sameHash(hashPassword(password, salt), storedHash)) return true;
  if (sameHash(crypto.createHash("sha256").update(`${salt}${password}`).digest("hex"), storedHash)) return true;
  return false;
}
