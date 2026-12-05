import express from 'express';
import type { Knex } from 'knex';
import { meRoutes, signInRoutes } from './auth/routes.js';
import type { Limiter } from './auth/limits.js';
import { signedIn } from './auth/session.js';
import type { Tokens } from './auth/tokens.js';
import { HttpErr, errorHandler } from './http.js';
import { accountsRoutes } from './modules/accounts/index.js';

export interface Parts {
  db: Knex;
  tokens: Tokens;
  limits: Limiter;
  passwordFormat: 'legacy' | 'bcrypt';
  report?: (e: unknown) => void;
}

/** The new ONE Desk server: JSON under /api, the same answers ({ data } or { error }) as the old one. */
export function buildApp(p: Parts) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // vendor files travel inside the JSON (data URLs): a signed-in request may be large
  app.use(express.json({ limit: '25mb' }));
  app.get('/api/health', (_req, res) => res.json({ data: { ok: true } }));
  app.use('/api', signInRoutes(p.db, p.tokens, p.limits, p.passwordFormat));
  const S = express.Router();
  S.use(signedIn(p.db, p.tokens));
  S.use(meRoutes(p.db, p.tokens, p.passwordFormat));
  S.use(accountsRoutes(p.db));
  app.use('/api', S);
  app.use('/api', (_req, _res, next) => next(new HttpErr(404, 'NOT_FOUND', 'Not found')));
  app.use(errorHandler(p.report));
  return app;
}
