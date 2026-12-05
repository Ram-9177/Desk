import { describe, expect, it } from 'vitest';
import { cell, csvOf } from '../lib/csv.ts';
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
  it('never lets a downloaded cell run as a formula', () => {
    expect(cell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvOf([]).startsWith('﻿Voucher no,Date')).toBe(true);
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
