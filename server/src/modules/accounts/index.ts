import express from 'express';
import type { Knex } from 'knex';
import { bookRoutes } from './books.js';
import { vendorRoutes } from './vendors.js';
import { voucherRoutes } from './vouchers.js';

/** Accounts: every route of the module, behind the sign-in. */
export function accountsRoutes(db: Knex) {
  const r = express.Router();
  r.use(voucherRoutes(db), bookRoutes(db), vendorRoutes(db));
  return r;
}
