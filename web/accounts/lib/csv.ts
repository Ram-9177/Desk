// The Excel download: a CSV file Excel opens, UTF-8 with its mark (so ₹ and Telugu names stay), no cell ever read as a formula
import { dmy } from './format.ts';
import { TYPES, type Voucher } from './types.ts';

const COLS: [string, keyof Voucher | ((v: Voucher) => string)][] = [
  ['Voucher no', 'voucher_no'],
  ['Date', v => dmy(v.date)],
  ['Type', v => TYPES[v.type]],
  ['Head', 'head'],
  ['Paid to / Received from', 'party'],
  ['Towards', 'towards'],
  ['Block', 'block'],
  ['Vendor', 'vendor_code'],
  ['Amount', v => Number(v.amount).toFixed(2)],
  ['Amount in words', 'amt_words'],
  ['Mode', 'mode'],
  ['Cheque / Ref', 'cheque'],
  ['Phone (on account)', 'recipient_phone'],
  ['On account status', v => (v.type === 'onaccount' ? (v.cleared_on ? 'Cleared' : 'Pending') : '')],
  ['Cleared on', v => dmy(v.cleared_on)],
  ['Prepared by', 'prep_by'],
  ['Checked by', 'checked_by'],
  ['Remarks', 'remarks'],
  ['Entered by', 'created_by_name'],
  ['Entered at', v => new Date(v.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })],
];
export const cell = (x: unknown) => {
  let s = String(x ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const csvOf = (vs: Voucher[]) =>
  '﻿' + [COLS.map(c => cell(c[0])).join(','), ...vs.map(v => COLS.map(([, k]) => cell(typeof k === 'function' ? k(v) : v[k])).join(','))].join('\r\n');
export function download(text: string, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => (URL.revokeObjectURL(a.href), a.remove()), 1000);
}
