// What the Leads screens may send, checked with Zod before anything is saved. Text is tidied as it is read (trimmed and cut
// to length); the messages say what to do next, as everywhere in ONE Desk.
import { z } from 'zod';
import { OUTCOMES, str } from './core.ts';

const text = (max: number) => z.preprocess(v => str(v, max), z.string());
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const emailOk = (s: string | null | undefined) => !s || EMAIL.test(s);
// a number of minutes in a range, or left out (undefined: keep what is saved)
const minutes = (lo: number, hi: number, what: string) =>
  z.preprocess(
    v => (v === undefined || v === '' || v === null ? undefined : Math.round(Number(v))),
    z
      .number({ error: `${what}: ${lo} to ${hi} minutes` })
      .refine(n => Number.isFinite(n) && n >= lo && n <= hi, `${what}: ${lo} to ${hi} minutes`)
      .optional(),
  );

export const setupIn = z.object({
  on: z.preprocess(v => (v === undefined ? undefined : !!v), z.boolean().optional()),
  callers: z.preprocess(v => (v === undefined ? undefined : [...new Set((Array.isArray(v) ? v : []).map(String))]), z.array(z.string()).optional()),
  first_call_min: minutes(5, 2880, 'First call within'),
  retry_min: minutes(10, 2880, 'Try again after'),
  country_code: z.preprocess(
    v => (v === undefined ? undefined : String(v).replace(/\D/g, '')),
    z
      .string()
      .regex(/^\d{1,4}$/, 'Country code: 1 to 4 digits, e.g. 91')
      .optional(),
  ),
  app_secret: z.preprocess(v => (v === undefined || v === null ? undefined : str(v, 200)), z.string().optional()),
});

export const callIn = z
  .object({
    outcome: z.preprocess(v => String(v ?? ''), z.enum(Object.keys(OUTCOMES) as [keyof typeof OUTCOMES], { error: 'Pick what happened on the call' })),
    note: text(1000),
    reason: text(80),
    next_call_at: z.preprocess(v => (v ? String(v) : undefined), z.string().optional()),
  })
  .refine(b => !(b.outcome === 'callback' && !b.next_call_at), { message: 'Pick when to call back' })
  .refine(b => !(b.outcome === 'interested' && !b.next_call_at), { message: 'Pick when to follow up' });

export const noteIn = z.object({ note: text(1000).refine(s => !!s, 'Write the note first') });

// details learnt on the call: only the ones sent change ('' clears one)
const detail = (max: number) => z.preprocess(v => (v === undefined ? undefined : str(v, max) || null), z.string().nullable().optional());
export const detailsIn = z
  .object({ name: detail(80), course: detail(120), email: detail(120), city: detail(120) })
  .refine(b => emailOk(b.email), 'That email does not look right')
  .refine(b => Object.values(b).some(v => v !== undefined), 'Nothing to change');

export const assignIn = z.object({ user_id: z.preprocess(v => (v ? String(v) : null), z.string().nullable()) });

export const newLeadIn = z
  .object({
    phone: text(30),
    name: text(80),
    course: text(120),
    message: text(2000),
    email: z.preprocess(v => str(v, 120).toLowerCase(), z.string()),
    city: text(120),
  })
  .refine(b => emailOk(b.email), 'That email does not look right');

export const importIn = z.object({
  csv: z.preprocess(
    v => String(v ?? ''),
    z
      .string()
      .refine(s => !!s.trim(), 'Choose a CSV file first')
      .refine(s => s.length <= 8e6, 'The file is too big (8 MB at most). Split it into parts.'),
  ),
  mode: z.preprocess(v => (v === 'pool' ? 'pool' : 'spread'), z.enum(['spread', 'pool'])),
});

// read a body with a schema: the first problem becomes a 400 with its message
export function read<S extends z.ZodType>(schema: S, body: unknown, bad: (m: string) => Error): z.output<S> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw bad(r.error.issues[0]?.message || 'Check the form');
  return r.data;
}
