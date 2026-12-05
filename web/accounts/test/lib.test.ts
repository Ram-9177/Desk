import { describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { xlsx } from '../../shared/xlsx.ts';
import { ledgerSheets, voucherSheet } from '../lib/excel.ts';
import type { Voucher } from '../lib/types.ts';
import { dmy, inr } from '../lib/format.ts';
import { voucherHtml } from '../lib/print.ts';
import { inWords } from '../lib/words.ts';
import { diffOf } from '../pages/Admin.tsx';

describe('accounts helpers', () => {
  it('writes amounts in words like the paper vouchers', () => {
    expect(inWords(1234.5)).toBe('One Thousand Two Hundred Thirty Four Rupees and Fifty Paise Only');
    expect(inWords('')).toBe('');
  });
  it('writes dates and rupees the Indian way', () => {
    expect(dmy('2026-12-05')).toBe('05/12/2026');
    expect(inr(123456.5)).toBe('₹1,23,456.50');
  });
  const v = (p: Partial<Voucher>) =>
    ({
      id: 'x',
      voucher_no: 'SMGG-DV-2026-00001',
      type: 'debit',
      date: '2026-04-02',
      head: 'Electrical',
      ac_name: '',
      received_from: '',
      paid_to: 'Ramu',
      party: 'Ramu',
      vendor_code: '',
      recipient_phone: '',
      cleared_on: '',
      oa_status: '',
      towards: 'Fans',
      block: '',
      amount: 100,
      amt_words: '',
      mode: 'Cash',
      cheque: '',
      prep_by: '',
      checked_by: '',
      remarks: '',
      created_by: null,
      created_by_name: 'Chitra',
      created_at: '2026-04-02T05:00:00Z',
      updated_at: '',
      ...p,
    }) as Voucher;
  it('makes the voucher list as a real Excel file, text never read as a formula', () => {
    const s = voucherSheet([v({ remarks: '=HYPERLINK("x")' })]);
    expect(s.rows[0].slice(0, 4)).toEqual(['S.No', 'Voucher No', 'Date', 'Voucher Type']);
    const files = unzipSync(xlsx([s]));
    expect(Object.keys(files)).toContain('xl/worksheets/sheet1.xml');
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
    expect(sheet).toContain('t="inlineStr"><is><t xml:space="preserve">=HYPERLINK(&quot;x&quot;)</t>'); // text, not a <f> formula
    expect(sheet).not.toContain('<f>');
    expect(sheet).toContain('<pane ySplit="1"'); // the header stays in view
  });
  it('makes the head-wise ledger: All Heads with cash and cheque totals, then a sheet per head', () => {
    const sh = ledgerSheets(
      [
        v({ amount: 100 }),
        v({ amount: 50, mode: 'Cheque', date: '2026-04-05' }),
        v({ head: 'Admissions', type: 'credit', received_from: 'Fees', paid_to: '', amount: 700 }),
      ],
      'SMGG',
    );
    expect(sh.map(s => s.name)).toEqual(['All Heads', 'Admissions', 'Electrical']);
    expect(sh[0].rows[0][0]).toBe('SMGG Ledger  ·  Date 02/04/2026 to 05/04/2026');
    expect(sh[0].rows.slice(3)).toEqual([['Admissions', 700, 0], ['Electrical', 100, 50], [], ['Grand Total', 800, 50]]);
    expect(sh[2].rows[3]).toEqual(['02/04/2026', 'Electrical', 'Ramu t/w Fans', 100, '']);
    expect(sh[1].rows[3][2]).toBe('Fees t/w Fans');
    expect(sh[2].rows.at(-1)).toEqual(['', '', 'Total', 100, 50]);
  });
  it('escapes what people typed on the printed voucher', () => {
    const html = voucherHtml({ type: 'debit', date: '2026-01-02', amount: 5, paid_to: '<img src=x onerror=alert(1)>' }, { inst_name: 'X' });
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('DEBIT VOUCHER');
  });
  it('turns a person’s ticks into permissions added and taken away from their role', () => {
    expect(diffOf(['create', 'edit_own', 'print'], ['create', 'edit_own', 'export'])).toEqual({ add: ['export'], remove: ['print'] });
  });
});
