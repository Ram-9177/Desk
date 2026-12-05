import { uid, now, insert } from '../db.ts';
import { isEmail } from '../../public/shared.js';

// ---------- helpers ----------
import type { NextFunction, Request, RequestHandler, Response } from 'express';

export class HttpErr extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const bad = (m: string, d?: unknown) => new HttpErr(400, 'VALIDATION', m, d);
export const notFound = () => new HttpErr(404, 'NOT_FOUND', 'Not found');
export const forbid = () => new HttpErr(403, 'FORBIDDEN', 'Forbidden');

export const wrap =
  (fn: (req: Request, res: Response) => any): RequestHandler =>
  (req, res, next) => {
    try {
      const r = fn(req, res);
      if (r instanceof Promise) r.then(v => v !== undefined && res.json({ data: v }), next);
      else if (r !== undefined) res.json({ data: r });
    } catch (e) {
      next(e);
    }
  };
// async middleware / raw handlers: send rejections to the error handler (Express 4 does not)
export const mw =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) =>
    void fn(req, res, next).catch(next);
export const audit = async (
  req: Pick<Request, 'user'> & { tenantId?: string | null },
  action: string,
  entity: string,
  entity_id: string | null,
  meta: unknown = {},
) =>
  await insert('audit_logs', {
    id: uid(),
    tenant_id: req.tenantId || null,
    actor_id: req.user?.id,
    action,
    entity,
    entity_id,
    meta: JSON.stringify(meta),
    created_at: now(),
  });
// The jobs that run every minute (escalations, the queue, reminders, the morning brief). None starts once the server is
// closing, and closing waits for the one that is running: a restart in the middle of a job used to lose its emails.
export let closing = false,
  jobsRunning = 0;
// shutdown (in server.js) sets this; an imported binding can't be assigned from another file
export const startClosing = () => {
  closing = true;
};
export const job = (name: string, fn: () => Promise<unknown>) => async () => {
  if (closing) return;
  jobsRunning++;
  try {
    await fn();
  } catch (e) {
    console.error(name, (e as Error).message);
  } finally {
    jobsRunning--;
  }
};
export const req_ = <T>(v: T, m: string): T => {
  if (v === undefined || v === null || String(v).trim() === '') throw bad(m);
  return v;
};
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A change to a setting of the whole installation (the mail connection, email wording, how duplicates merge): it belongs to no
// campus, so it is kept apart from every campus's own log (only super admins see it).
export const auditAll = (req: Pick<Request, 'user'>, action: string, entity: string, entity_id: string | null, meta?: unknown) =>
  audit({ user: req.user }, action, entity, entity_id, meta);
export const tzOk = (tz: unknown) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: String(tz) });
    return typeof tz === 'string' && tz.trim() !== '';
  } catch {
    return false;
  }
};
// The one address an email goes to: trimmed and lower-cased once; '' when it is not exactly one address.
export const oneEmail = (raw: unknown) => {
  const e = String(raw ?? '')
    .trim()
    .toLowerCase();
  return isEmail(e) ? e : '';
};
// Text that must stay on one line (a name, a subject): control characters and line breaks become a space.
export const oneLine = (raw: unknown, max: number) =>
  String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
