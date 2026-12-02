import { Buffer } from "node:buffer";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { argon2idAsync } from "@noble/hashes/argon2.js";

// Argon2id with the original parameters and PHC format.
const parameters = { m: 19_456, t: 2, p: 1, dkLen: 32, version: 19 } as const;

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64").replace(/=+$/, "");
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const digest = await argon2idAsync(password, salt, parameters);
  return `$argon2id$v=19$m=19456,t=2,p=1$${base64(salt)}$${base64(digest)}`;
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  const match = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$([A-Za-z0-9+/]{22})\$([A-Za-z0-9+/]{43})$/.exec(
    passwordHash,
  );
  if (!match) return false;
  try {
    const salt = Buffer.from(match[1]!, "base64");
    const expected = Buffer.from(match[2]!, "base64");
    const actual = await argon2idAsync(password, salt, parameters);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
