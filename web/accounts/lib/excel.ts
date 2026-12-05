// The Excel downloads (real .xlsx files), as the old voucher system made them:
//  - the voucher list: one row per voucher with every field, the header coloured and kept in view;
//  - the ledger: an "All Heads" sheet (cash and cheque totals per head, and the grand total), then one sheet per head
//    with its vouchers (date, particulars, cash or cheque amount) and the head's total.
import { downloadXlsx, type Sheet } from '../../shared/xlsx.ts';
import { dmy } from './format.ts';
import { TYPES, type Voucher } from './types.ts';

const COLS: [string, number, (v: Voucher, i: number) => string | number][] = [
  ['S.No', 5, (_, i) => i + 1],
  ['Voucher No', 20, v => v.voucher_no],
  ['Date', 12, v => dmy(v.date)],
  ['Voucher Type', 13, v => TYPES[v.type]],
  ['Account Name / Credit A/c', 22, v => v.ac_name],
  ['Account Head / Debit A/c', 26, v => v.head],
  ['Received From', 22, v => v.received_from],
  ['Paid To', 22, v => v.paid_to],
  ['Receiver Phone', 16, v => v.recipient_phone],
  ['On Account Status', 16, v => (v.type === 'onaccount' ? (v.cleared_on ? 'Cleared' : 'Pending') : '')],
  ['Cleared Date', 13, v => dmy(v.cleared_on)],
  ['Towards (Purpose)', 42, v => v.towards],
  ['Block', 14, v => v.block],
  ['Vendor', 10, v => v.vendor_code],
  ['Amount (Rs.)', 14, v => Number(v.amount)],
  ['Amount in Words', 40, v => v.amt_words],
  ['Payment Mode', 13, v => v.mode],
  ['Cheque / Ref No.', 18, v => v.cheque],
  ['Prepared By', 16, v => v.prep_by],
  ['Checked By', 16, v => v.checked_by],
  ['Remarks', 28, v => v.remarks],
  ['Created By', 18, v => v.created_by_name],
  ['Created At', 20, v => new Date(v.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })],
];
export const voucherSheet = (vs: Voucher[]): Sheet => ({
  name: 'Vouchers',
  header: 0,
  widths: COLS.map(c => c[1]),
  money: [COLS.findIndex(c => c[0] === 'Amount (Rs.)')],
  rows: [COLS.map(c => c[0]), ...vs.map((v, i) => COLS.map(c => c[2](v, i)))],
});

const isCash = (v: Voucher) => (v.mode || 'Cash').trim().toLowerCase() === 'cash';
// "Paid to t/w towards" (or "Received from …" on a credit voucher), as the old ledger wrote it
const particulars = (v: Voucher) => {
  const who = v.type === 'credit' ? v.received_from : v.paid_to;
  return who ? who + (v.towards ? ' t/w ' + v.towards : '') : v.towards;
};
export function ledgerSheets(vs: Voucher[], campus: string): Sheet[] {
  const days = vs
      .map(v => v.date)
      .filter(Boolean)
      .sort(),
    range = days.length ? `Date ${dmy(days[0])} to ${dmy(days[days.length - 1])}` : '',
    title = `${campus} Ledger`;
  const heads = new Map<string, Voucher[]>();
  for (const v of vs) {
    const h = v.head || 'Uncategorized';
    heads.set(h, [...(heads.get(h) || []), v]);
  }
  const names = [...heads.keys()].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  const summary: (string | number)[][] = [[`${title}  ·  ${range}`], [], ['All Heads', 'Cash Amount', 'Cheque Amount']];
  let gc = 0,
    gb = 0;
  const per: Sheet[] = names.map(h => {
    const list = heads
      .get(h)!
      .slice()
      .sort((a, b) => a.date.localeCompare(b.date) || a.voucher_no.localeCompare(b.voucher_no));
    let tc = 0,
      tb = 0;
    const rows: (string | number)[][] = [[`${title} - ${h}`, range], [], ['Date', 'Head', 'Particulars', 'Cash Amount', 'Cheque Amount']];
    for (const v of list) {
      const amt = Number(v.amount) || 0;
      if (isCash(v)) tc += amt;
      else tb += amt;
      rows.push([dmy(v.date), h, particulars(v), isCash(v) ? amt : '', isCash(v) ? '' : amt]);
    }
    rows.push([], ['', '', 'Total', tc, tb]);
    summary.push([h, tc, tb]);
    gc += tc;
    gb += tb;
    return { name: h, rows, header: 2, bold: [0, rows.length - 1], widths: [12, 25, 60, 14, 14], money: [3, 4] };
  });
  summary.push([], ['Grand Total', gc, gb]);
  return [{ name: 'All Heads', rows: summary, header: 2, bold: [0, summary.length - 1], widths: [34, 14, 14], money: [1, 2] }, ...per];
}
export const downloadVouchers = (vs: Voucher[], name: string) => downloadXlsx([voucherSheet(vs)], name);
export const downloadLedger = (vs: Voucher[], campus: string, name: string) => downloadXlsx(ledgerSheets(vs, campus), name);
