import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

/** The old Desk's format: "salt:scrypt-hex". */
const legacyHash = (pw: string) => {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
};
export const isBcrypt = (h: string | null | undefined) => !!h && /^\$2[aby]\$/.test(h);

export async function checkPassword(pw: string, hash: string | null | undefined): Promise<boolean> {
  if (!hash || !pw || pw.length > 256) return false;
  if (isBcrypt(hash)) return bcrypt.compare(pw, hash);
  const [salt, key] = hash.split(':');
  if (!salt || !key) return false;
  const want = Buffer.from(key, 'hex'),
    got = crypto.scryptSync(pw, salt, 64);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
export async function hashPassword(pw: string, format: 'legacy' | 'bcrypt'): Promise<string> {
  return format === 'bcrypt' ? bcrypt.hash(pw, 12) : legacyHash(pw);
}
/** Same rules as ONE Desk: 8 or more characters, a letter and a digit. */
export function passwordProblem(pw: string): string | null {
  if (pw.length < 8) return 'Use at least 8 characters';
  if (pw.length > 200) return 'That password is too long';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'Use letters and at least one digit';
  return null;
}
