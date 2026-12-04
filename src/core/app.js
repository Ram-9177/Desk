import crypto from 'node:crypto';
import { mailConfig, loadSettings } from '../lib/mailer.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

export const PORT = process.env.PORT || 4300;
if (process.env.NODE_ENV === 'production' && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) {
  console.error('Set JWT_SECRET (32+ random characters) before running in production.');
  process.exit(1);
}
// No JWT_SECRET (a development start): a key made for this run. It used to be a fixed word in this file, so on a server whose
// .env had lost NODE_ENV and JWT_SECRET anyone could sign themselves in. With a made-up key sessions simply end at each restart.
export const SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET)
  console.warn('JWT_SECRET is not set: using a key made for this run (everyone is signed out at each restart). Set JWT_SECRET in .env on a real server.');
export const BASE = `http://localhost:${PORT}`;
export const base = () => mailConfig(BASE).base; // public address used in email links (Email page → Connection)
export const UPLOAD_DIR = process.env.UPLOAD_DIR || 'data/uploads';
await loadSettings(); // mailConfig() reads these from memory
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'); // the app's own folder (this file is in src/core/), whatever the working directory

export const app = express();
// Behind nginx on the same host: take the client IP from X-Forwarded-For so per-IP rate limits work.
// Behind a hosting proxy that is not on this host (Railway, Render), set TRUST_PROXY=1: trust one hop.
// Otherwise every visitor looks like the proxy and shares one set of rate limits.
const trustProxy = process.env.TRUST_PROXY?.trim() || 'loopback';
app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy === 'true' ? true : trustProxy);
app.disable('x-powered-by');
// What a page of this site may load and run: its own scripts only, so no script written into a page (by a bug, or by someone's
// typed text) can run, and nothing can be sent to another site. Fonts come from Google Fonts. Pictures: this site's own (item
// photos, QR codes, ticket photos), the ones a page makes itself (data:, blob:), and https pictures inside email previews and
// printed bills. A same-origin frame (the hidden print frame, a PDF opened from the mail desk) may show this site's pages and
// blob: files. The guide pages are static and carry their own small script.
const cspOf = req => {
  const guide = /^\/(desk\/)?guide\//.test(req.path);
  return (
    `default-src 'self'; script-src 'self'${guide ? " 'unsafe-inline'" : ''}; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; ` +
    "img-src 'self' data: blob: https:; media-src 'self' blob: data:; connect-src 'self'; frame-src 'self' blob: data:; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'"
  );
};
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Content-Security-Policy': cspOf(req) });
  next();
});
// the leads link keeps the body as it came, to check Meta's X-Hub-Signature-256 (leads.js)
// PostgreSQL can't store a NUL character. JSON writes one as \u0000: note a request that carries it and drop it from the text.
// Photos and files travel inside the JSON (as data URLs), so signed-in staff and the public routes that take photos accept a
// large body. Every other request without a sign-in (sign-in itself, the bot, counters, canteen orders, leads…) takes a
// smaller one: nobody can make the server hold tens of MB by posting junk to an open address.
const jsonBody = limit =>
  express.json({
    limit,
    verify: (req, _res, buf) => {
      if (req.originalUrl.startsWith('/api/leads/in/')) req.rawBody = buf;
      req.hasNul = buf.includes('\\u0000');
    },
  });
const bigBody = jsonBody('40mb'),
  smallBody = jsonBody('1mb');
const WITH_FILES = /^\/api\/public\/[^/]+\/(tickets(\/[^/]+\/notes)?|food\/complaint)\/?$/;
// "signed in" here means a session token whose signature and date are right (checked before a byte of the body is read): a
// made-up "Bearer x" gets the small limit like anyone else. Whether the account still stands is the routes' own check.
const signedIn = req => {
  const a = req.headers.authorization || '';
  if (!/^Bearer \S/.test(a)) return false;
  try {
    return !!verify(a.slice(7));
  } catch {
    return false;
  }
};
app.use((req, res, next) => (signedIn(req) || (req.method === 'POST' && WITH_FILES.test(req.path)) ? bigBody : smallBody)(req, res, next));
const noNul = v =>
  typeof v === 'string'
    ? v.replace(/\u0000/g, '')
    : Array.isArray(v)
      ? v.map(noNul)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, noNul(x)]))
        : v;
app.use((req, _res, next) => {
  if (req.hasNul) req.body = noNul(req.body);
  next();
});
// Email buttons need the site's public address: PUBLIC_BASE_URL in .env, or the Email page (which warns while it is missing).
// It is never taken from a request: a made-up Host header must not decide where emails (and their password links) point.

// The Fair Score board is asked for often (Home, Reports, the profile, the bot) and costs a pass over every closed ticket: one
// answer per campus is kept for a minute, and dropped at once when a ticket, the points, the people or the settings change.
export const fairKept = new Map(),
  FAIR_KEEP_MS = 60e3;
export const fairStale = tid => {
  if (tid) fairKept.delete(tid);
};
// any change by anyone (staff, a requester, a canteen or leads page, a campus switch): every campus's board is worked out afresh
app.use((req, res, next) => {
  if (req.method !== 'GET') {
    fairKept.clear();
    res.on('finish', () => fairKept.clear());
  }
  next();
});
const safeEq = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const verify = t => {
  const [h, b, s] = (t || '').split('.');
  if (!s) return null;
  if (!safeEq(s, crypto.createHmac('sha256', SECRET).update(`${h}.${b}`).digest('base64url'))) return null;
  const p = JSON.parse(Buffer.from(b, 'base64url'));
  return p.exp > Date.now() / 1000 ? p : null;
};
