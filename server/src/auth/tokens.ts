import fs from 'node:fs';
import jwt from 'jsonwebtoken';

export interface Claims {
  sub: string;
  role: string;
  tid: string | null;
  v: number;
}
/** Sign-in passes: RS256 only. The private key signs; the public key checks; "none" and every other algorithm are refused. */
export function tokens(privatePath: string, publicPath: string, hours: number) {
  const priv = fs.readFileSync(privatePath, 'utf8'),
    pub = fs.readFileSync(publicPath, 'utf8');
  return {
    sign: (c: Claims) => jwt.sign(c, priv, { algorithm: 'RS256', expiresIn: hours * 3600 }),
    verify: (t: string): Claims | null => {
      try {
        const p = jwt.verify(t, pub, { algorithms: ['RS256'] });
        return typeof p === 'object' && typeof p.sub === 'string' ? (p as unknown as Claims) : null;
      } catch {
        return null;
      }
    },
  };
}
export type Tokens = ReturnType<typeof tokens>;
