// Passwords are kept as bcrypt hashes ($2b$, cost BCRYPT_COST, 12 by default), worked out off the main thread's hot path
// (bcryptjs yields between rounds, so other requests go on). Accounts made before carry the old scrypt hash ("salt:key"):
// it is still checked, and the first sign-in that proves the password saves it again as bcrypt (see needsRehash).
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

const COST = Math.min(15, Math.max(4, Number(process.env.BCRYPT_COST) || 12));
export const hashPw = (pw: string): Promise<string> => bcrypt.hash(String(pw), COST);
const scryptOk = (pw: string, h: string) => {
  const [salt, key] = h.split(':');
  if (!salt || !key || !/^[0-9a-f]+$/i.test(key)) return false;
  const want = Buffer.from(key, 'hex'),
    got = crypto.scryptSync(pw, salt, want.length || 64);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
};
export async function checkPw(pw: unknown, h: string | null | undefined): Promise<boolean> {
  if (!h || typeof pw !== 'string') return false;
  if (h.startsWith('$2')) return bcrypt.compare(pw, h);
  return scryptOk(pw, h);
}
// an old (scrypt) hash, or bcrypt at a lower cost than now: saved again after a good sign-in
export const needsRehash = (h: string | null | undefined) => !!h && (!h.startsWith('$2') || bcrypt.getRounds(h) < COST);
