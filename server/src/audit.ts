import crypto from 'node:crypto';
import type { Request } from 'express';
import type { Knex } from 'knex';
import { now } from './db/knex.js';

/** One line in ONE Desk's audit log: who, on which campus, did what to which record. Never edited. */
export async function audit(db: Knex, req: Request, action: string, entity: string, entityId: string | null, meta: object = {}) {
  await db('audit_logs').insert({ id: crypto.randomUUID(), tenant_id: req.tenantId ?? null, actor_id: req.user?.id ?? null, action, entity, entity_id: entityId, meta: JSON.stringify(meta), created_at: now() });
}
