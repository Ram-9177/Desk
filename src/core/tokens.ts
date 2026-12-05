// Sign-in tokens: JWT signed with RS256 (a private key only this server holds; the public key checks them).
// The key pair comes from JWT_PRIVATE_KEY (PEM; "\n" may be written as \n) or, when that is not set, from a file made on
// the first start: $JWT_KEY_FILE, else data/jwt-rs256.pem (owner-only). A token lasts 12 hours.
// Tokens signed the old way (HS256 with JWT_SECRET) are still accepted for 13 hours after this server starts, so nobody
// is signed out by the upgrade; after that only RS256 tokens work.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const HOURS = 12;
function loadKey(): crypto.KeyObject {
  const env = process.env.JWT_PRIVATE_KEY;
  if (env) return crypto.createPrivateKey(env.replace(/\\n/g, '\n'));
  const file = process.env.JWT_KEY_FILE || path.join('data', 'jwt-rs256.pem');
  if (fs.existsSync(file)) return crypto.createPrivateKey(fs.readFileSync(file));
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  console.log(`made a new sign-in key: ${file} (keep it with the backups; losing it only signs everyone out)`);
  return privateKey;
}
const PRIVATE = loadKey(),
  PUBLIC = crypto.createPublicKey(PRIVATE);
const LEGACY_SECRET = process.env.JWT_SECRET || '',
  LEGACY_UNTIL = Date.now() + 13 * 3600e3;

export interface Claims {
  sub: string;
  role: string;
  tid: string | null;
  v: number;
  exp: number;
  iat?: number;
}
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
export function sign(p: Omit<Claims, 'exp' | 'iat'>): string {
  const iat = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', typ: 'JWT' }),
    body = b64({ ...p, iat, exp: iat + HOURS * 3600 });
  return `${head}.${body}.${crypto.sign('sha256', Buffer.from(`${head}.${body}`), PRIVATE).toString('base64url')}`;
}
const safeEq = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
export function verify(t: unknown): Claims | null {
  if (typeof t !== 'string') return null;
  const [h, b, s] = t.split('.');
  if (!h || !b || !s) return null;
  let head: { alg?: string }, body: Claims;
  try {
    head = JSON.parse(Buffer.from(h, 'base64url').toString());
    body = JSON.parse(Buffer.from(b, 'base64url').toString());
  } catch {
    return null;
  }
  // the algorithm is the one we expect, never whatever the token says
  let ok = false;
  if (head.alg === 'RS256') ok = crypto.verify('sha256', Buffer.from(`${h}.${b}`), PUBLIC, Buffer.from(s, 'base64url'));
  else if (head.alg === 'HS256' && LEGACY_SECRET && Date.now() < LEGACY_UNTIL)
    ok = safeEq(s, crypto.createHmac('sha256', LEGACY_SECRET).update(`${h}.${b}`).digest('base64url'));
  if (!ok || typeof body?.exp !== 'number' || body.exp <= Date.now() / 1000) return null;
  return body;
}
