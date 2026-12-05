// What the screens may send, checked with Zod before anything is saved. Text is tidied (spaces, control characters,
// length) as it is read; the messages say what to do next, as everywhere in ONE Desk.
import { z } from 'zod';
import { MODES, PERM_KEYS, ROLE_KEYS, isDay, money, str } from './core.ts';

const text = (max = 250) => z.preprocess(v => str(v, max), z.string());
const day = (msg: string) =>
  z.preprocess(
    v => (v == null ? '' : String(v)),
    z.string().refine(s => !s || isDay(s), msg),
  );

export const voucherIn = z.object({
  type: z.enum(['debit', 'onaccount', 'credit'], { error: 'Pick the voucher type: Debit, On account or Credit' }),
  date: z.preprocess(v => String(v ?? ''), z.string().refine(isDay, 'Pick the voucher date')),
  head: text(),
  ac_name: text(),
  received_from: text(),
  paid_to: text(),
  vendor_code: text(50),
  recipient_phone: text(30),
  cleared_on: day('Pick the cleared date again'),
  towards: text(500),
  block: text(),
  amount: z.preprocess(money, z.number()),
  mode: z.preprocess(v => ((MODES as readonly string[]).includes(String(v)) ? v : 'Cash'), z.enum(MODES)),
  cheque: text(120),
  prep_by: text(120),
  checked_by: text(120),
  remarks: text(500),
  updated_at: z.string().optional(),
});
export type VoucherIn = z.infer<typeof voucherIn>;

export const vendorIn = z.object({
  company_name: text(),
  contact_name: text(),
  phone: text(40),
  pan: z.preprocess(
    v => str(v, 20).toUpperCase(),
    z.string().refine(s => !s || /^[A-Z]{5}\d{4}[A-Z]$/.test(s), 'The PAN looks wrong: 5 letters, 4 numbers, 1 letter (e.g. ABCDE1234F)'),
  ),
  aadhaar: z.preprocess(
    v => str(v, 20).replace(/\s/g, ''),
    z.string().refine(s => !s || /^\d{12}$/.test(s), 'Aadhaar is 12 numbers'),
  ),
  email: text(120).refine(s => !s || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s), 'The email address looks wrong'),
  address: text(500),
  gst_number: z.preprocess(v => str(v, 20).toUpperCase(), z.string()),
  bank_details: text(500),
  work: text(1000),
  agreed: z.preprocess(money, z.number().min(0, 'Type the agreed amount').max(1e10, 'Type the agreed amount')),
  period_start: day('Pick the agreement dates again'),
  period_end: day('Pick the agreement dates again'),
  auth_by: text(120),
  auth_role: text(120),
  auth_place: text(120),
  remarks: text(1000),
  closed: z.preprocess(v => (v === '' || v == null ? null : v), z.enum(['completed', 'terminated']).nullable().optional()),
});
export const fileIn = z.object({ name: z.string().max(300).optional(), data: z.string().min(1, 'That file is empty. Pick it again.') });
export const memberIn = z.object({
  role: z.enum(ROLE_KEYS as [string, ...string[]], { error: 'Pick a role: Admin, Accountant, Clerk or Viewer' }),
  add: z.array(z.string()).optional().default([]),
  remove: z.array(z.string()).optional().default([]),
});
export const permList = (v: string[]) => [...new Set(v)].filter(k => (PERM_KEYS as string[]).includes(k));
export const masterIn = z.object({ name: text(120).refine(Boolean, 'Type the name'), type: z.string().optional() });
export const setupIn = z.object({
  voucher_code: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{2,10}$/, 'Voucher code: 2 to 10 letters or numbers, e.g. SMGG')
    .optional(),
  inst_name: text(120).optional(),
  inst_lines: z.string().optional(),
  logo: z.enum(['smgg', 'smwec', 'none'], { error: 'Pick a logo from the list' }).optional(),
  sign_place: text(80).optional(),
});
// the first problem Zod found, as the error the screen shows
export function read<T extends z.ZodType>(schema: T, body: unknown, bad: (m: string) => Error): z.infer<T> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw bad(r.error.issues[0]?.message || 'Check the form');
  return r.data;
}
