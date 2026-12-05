import type { NextFunction, Request, Response } from 'express';
import { ZodError, type ZodTypeAny, type output } from 'zod';

/** A refusal a person reads: status, a short code, and a sentence that says what to do next. Same shape as ONE Desk. */
export class HttpErr extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export const bad = (m: string) => new HttpErr(400, 'VALIDATION', m);
export const forbid = (m = 'You cannot do this') => new HttpErr(403, 'FORBIDDEN', m);
export const notFound = (m = 'Not found') => new HttpErr(404, 'NOT_FOUND', m);

/** Checks input with a schema; the first problem is the answer, in plain words. */
export function parse<S extends ZodTypeAny>(schema: S, value: unknown): output<S> {
  const r = schema.safeParse(value);
  if (!r.success) throw bad(r.error.issues[0]?.message ?? 'Check what you typed');
  return r.data;
}

/** A route: its answer is sent as { data }, any error goes to the one error handler. */
export const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).then((v) => {
      if (v !== undefined && !res.headersSent) res.json({ data: v });
    }, next);
  };

export function errorHandler(report: (e: unknown) => void = (e) => console.error(e)) {
  return (e: unknown, _req: Request, res: Response, _next: NextFunction) => {
    let err = e;
    if (err instanceof ZodError) err = bad(err.issues[0]?.message ?? 'Check what you typed');
    if ((err as { code?: string }).code === '23505') err = new HttpErr(409, 'CONFLICT', 'That already exists');
    if ((err as { type?: string }).type === 'entity.parse.failed') err = bad('That could not be read. Please try again.');
    if ((err as { type?: string }).type === 'entity.too.large') err = new HttpErr(413, 'TOO_LARGE', 'That is too large to send');
    if (err instanceof HttpErr) return res.status(err.status).json({ error: { code: err.code, message: err.message } });
    report(e);
    res.status(500).json({ error: { code: 'SERVER', message: 'Something went wrong. Please try again.' } });
  };
}
