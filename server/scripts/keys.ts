import crypto from 'node:crypto';
import fs from 'node:fs';

/** Makes this machine's RS256 key pair for sign-in passes. The private key never goes into Git. */
const dir = process.argv[2] ?? 'keys';
fs.mkdirSync(dir, { recursive: true });
if (fs.existsSync(`${dir}/jwt-private.pem`)) {
  console.log(`${dir}/jwt-private.pem is already there; nothing changed.`);
  process.exit(0);
}
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
fs.writeFileSync(`${dir}/jwt-private.pem`, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
fs.writeFileSync(`${dir}/jwt-public.pem`, publicKey.export({ type: 'spki', format: 'pem' }));
console.log(`Made ${dir}/jwt-private.pem and ${dir}/jwt-public.pem. Set JWT_PRIVATE_KEY_PATH and JWT_PUBLIC_KEY_PATH in .env.`);
