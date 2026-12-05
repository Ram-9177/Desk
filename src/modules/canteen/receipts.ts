import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HttpErr, SECRET, app, notFound } from './ctx.ts';

// ---- anti-fake receipt: a colour for the day (same for students and staff) and a check code per order; the band shows the canteen's name ----
const COLORS = [
  ['Teal', '#0F766E'],
  ['Purple', '#7E22CE'],
  ['Orange', '#EA580C'],
  ['Blue', '#1D4ED8'],
  ['Pink', '#DB2777'],
  ['Green', '#15803D'],
  ['Brown', '#92400E'],
  ['Red', '#B91C1C'],
  ['Indigo', '#4338CA'],
  ['Olive', '#4D7C0F'],
];
const WORDS = [
  'MANGO',
  'LOTUS',
  'TIGER',
  'RIVER',
  'PEARL',
  'CEDAR',
  'MAPLE',
  'COMET',
  'EAGLE',
  'JASMINE',
  'MONSOON',
  'SAFFRON',
  'GINGER',
  'NEEM',
  'BANYAN',
  'COCONUT',
  'PEACOCK',
  'TULSI',
  'CARDAMOM',
  'LYCHEE',
];
const hmac = v => crypto.createHmac('sha256', SECRET).update(v).digest();
export const dayCheck = (tid, day) => {
  const h = hmac(`canteen-day\n${tid}\n${day}`);
  const c = COLORS[h[0] % COLORS.length];
  return { color: c[0], hex: c[1], word: WORDS[h[1] % WORDS.length], day };
};
export const checkCode = o => String((hmac(`canteen-order\n${o.id}`).readUInt32BE(0) % 9000) + 1000);
// ---- item photos: kept beside the desk's other uploads, shown on screens (menu, counter, kitchen), never printed ----
export const UP = process.env.UPLOAD_DIR || 'data/uploads',
  IMG = /^canteen-[a-f0-9]{24}\.(jpg|png|gif|webp)$/;
// eslint-disable-next-line no-var -- a var on purpose: the canteen files import each other, and a const here would not be ready in time
export var imgUrl = k => (k && IMG.test(k) ? `/api/canteen-img/${k}` : null);
export const forbid = () => new HttpErr(403, 'FORBIDDEN', 'Only the canteen managers can do this');
export const otpHash = (tid, email, code) => crypto.createHmac('sha256', SECRET).update(`${tid}\n${email}\n${code}`).digest('hex');

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
  app.get('/api/canteen-img/:key', (req, res, next) => {
    if (!IMG.test(req.params.key)) return next(notFound());
    const f = path.resolve(UP, req.params.key);
    if (!fs.existsSync(f)) return next(notFound());
    res.set('Cache-Control', 'public, max-age=86400').sendFile(f);
  });
}
