import type { Settings, Voucher, VendorDetail } from './types.ts';

// Accounts printing: the voucher on the same paper layout as the old St. Mary's Voucher System (A5, one on A4, or two
// on A4), the cash book and a vendor's ledger statement (A4). Printed through a hidden frame: no pop-up to allow.
const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const pesc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ESC[c]);
import { dmy } from './format.ts';
export { dmy };
export const inr = (n: number | null) =>
  '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
export const LOGO: Record<string, string> = { smgg: 'accounts/logo-smgg.png', smwec: 'accounts/logo-smwec.jpg' };
export const PAPER: Record<string, string> = { a4_single: 'A4 — one voucher (top half)', a4_double: 'A4 — two vouchers per page', a5: 'A5 paper' };

// one voucher, 148 mm wide, as on the printed voucher pads
export type Printable = Partial<Voucher> & Pick<Voucher, 'type' | 'date' | 'amount'>;
export function voucherHtml(v: Printable, s: Partial<Settings> = {}) {
  const isCV = v.type === 'credit',
    isOA = v.type === 'onaccount';
  const TYPE = isCV ? 'CREDIT VOUCHER' : isOA ? 'ON ACCOUNT VOUCHER' : 'DEBIT VOUCHER';
  const SIG = isCV ? 'Deposited by' : 'Signature of the Receiver';
  const L = 'font-family:Arial,sans-serif;font-size:9.5pt;font-weight:700;white-space:nowrap';
  const LINE = 'border-bottom:1.5px dotted #555;flex:1;min-height:16px;padding-left:4px;font-size:9pt;font-family:Arial,sans-serif;line-height:1.5';
  const row = (lbl: string, val: unknown) =>
    `<div style="display:flex;align-items:flex-end;margin-bottom:5px"><span style="${L};min-width:90px;flex-shrink:0">${lbl}</span><span style="${LINE}">${pesc(val)}</span></div>`;
  // Towards: three dotted lines, each filled before the next, as written by hand
  const towards = (val: unknown) => {
    const lines = ['', '', ''];
    let i = 0;
    for (const w of String(val || '').split(' ')) {
      if (i > 2) break;
      const c = lines[i] ? lines[i] + ' ' + w : w;
      if (c.length <= 52 || !lines[i]) lines[i] = c;
      else if (++i < 3) lines[i] = w;
    }
    return `<div style="display:flex;align-items:flex-start;margin-bottom:5px"><span style="${L};min-width:90px;flex-shrink:0;padding-top:2px">Towards</span>
      <div style="flex:1;display:flex;flex-direction:column;gap:4px">${lines.map(l => `<div style="${LINE}">${l ? pesc(l) : '&nbsp;'}</div>`).join('')}</div></div>`;
  };
  let F = isCV
    ? row('Credit A/c', (v.ac_name || 'Credit') + (v.head && v.head !== v.ac_name ? ' — ' + v.head : '')) + row('Received from', v.received_from)
    : row(isOA ? 'On Account' : 'Debit A/c', isOA ? '' : v.head) + row('Paid to', v.paid_to);
  F += row('Rupees', v.amt_words) + towards(v.towards) + row('Block', v.block);
  if (isOA) F += row('Status', (v.cleared_on ? 'CLEAR — ' + dmy(v.cleared_on) : 'PENDING') + (v.recipient_phone ? ' / Ph: ' + v.recipient_phone : ''));
  if (v.remarks) F += row('Remarks', v.remarks);
  const logo = LOGO[s.logo || 'smgg'];
  const lines = String(s.inst_lines || '')
    .split('\n')
    .filter(Boolean)
    .map(pesc)
    .join('<br>');
  return `<div class="vch" style="width:148mm;background:#fff;border:2px solid #111;font-family:Arial,sans-serif;box-sizing:border-box;color:#111">
  <div style="display:flex;border-bottom:2px solid #111">
    ${logo ? `<div style="width:52px;flex-shrink:0;display:flex;align-items:center;justify-content:center;padding:3px"><img src="${logo}" width="46" height="46" style="object-fit:contain;display:block" alt=""></div>` : ''}
    <div style="flex:1;padding:3px 6px 3px 5px;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center">
      <div style="font-size:12pt;font-weight:900;line-height:1.2;font-family:'Arial Black',Arial,sans-serif;letter-spacing:.3px">${pesc(String(s.inst_name || '').toUpperCase())}</div>
      ${lines ? `<div style="font-size:6.5pt;line-height:1.5">${lines}</div>` : ''}
    </div>
  </div>
  <div style="display:flex;border-bottom:1px solid #888;align-items:stretch">
    <div style="flex:1;background:#2b2b2b;color:#fff;font-size:13.5pt;font-weight:900;letter-spacing:3px;text-align:center;padding:4px 6px;font-family:'Arial Black',Arial,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact">${TYPE}</div>
    <div style="width:200px;flex-shrink:0;display:flex;align-items:center;padding:4px 8px;border-left:2px solid #111">
      <span style="font-size:10pt;font-weight:700;margin-right:8px">Date :</span><span style="font-size:10pt;border-bottom:1.5px dotted #555;flex:1;text-align:center">${dmy(v.date)}</span>
    </div>
  </div>
  <div style="padding:7px 8px 3px 8px">${F}</div>
  <div style="display:grid;grid-template-columns:1fr 1fr 1fr;border-top:2px solid #111">
    <div style="padding:5px 8px;display:flex;flex-direction:column;justify-content:flex-end;min-height:55px"><div style="font-size:8.5pt;font-weight:700;border-top:1px solid #444;padding-top:3px;margin-top:32px">Checked by${v.checked_by ? ' : ' + pesc(v.checked_by) : ''}</div></div>
    <div style="padding:6px 8px"><div style="display:flex;align-items:center;gap:6px;margin-top:4px"><span style="font-size:12.5pt;font-weight:900;letter-spacing:2px;font-family:'Arial Black',Arial,sans-serif">RS.</span>
      <div style="border:2px solid #111;flex:1;min-height:34px;display:flex;align-items:center;justify-content:center;font-size:11pt;font-weight:900;padding:2px 6px">${pesc(Number(v.amount).toLocaleString('en-IN', { maximumFractionDigits: 2 }))}</div></div></div>
    <div style="padding:5px 8px;display:flex;flex-direction:column;justify-content:flex-end;min-height:55px"><div style="font-size:8.5pt;font-weight:700;border-top:1px solid #444;padding-top:3px;margin-top:32px">${SIG}</div></div>
  </div>
  <div style="border-top:1px solid #aaa;padding:2px 8px;font-size:7.5pt;color:#444;display:flex;justify-content:space-between">
    <span>${pesc(v.voucher_no || '')}${v.prep_by ? ' · Prepared by ' + pesc(v.prep_by) : ''}</span><span>Mode: ${pesc(v.mode || 'Cash')}${v.cheque ? ' | Ref: ' + pesc(v.cheque) : ''}</span>
  </div>
</div>`;
}

const page = (title: string, css: string, body: string) =>
  `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${pesc(title)}</title><base href="${location.origin}/"><style>*{box-sizing:border-box;margin:0;padding:0}html,body{background:#fff;color:#111;font-family:Arial,sans-serif}${css}</style></head><body>${body}</body></html>`;
// the vouchers ready to print, laid out for the paper chosen
export function vouchersPage(list: Printable[], s: Partial<Settings>, paper = 'a4_single') {
  const one = (v: Printable) => voucherHtml(v, s);
  if (paper === 'a5')
    return page(
      'Vouchers',
      '@page{size:148mm 210mm portrait;margin:5mm}.slot{width:138mm;overflow:hidden;page-break-after:always}.slot .vch{zoom:.932}',
      list.map(v => `<div class="slot">${one(v)}</div>`).join(''),
    );
  if (paper === 'a4_double') {
    const pages = [];
    for (let i = 0; i < list.length; i += 2) pages.push(list.slice(i, i + 2));
    return page(
      'Vouchers',
      '@page{size:210mm 297mm portrait;margin:6mm}.pg{width:198mm;height:284mm;page-break-after:always;overflow:hidden}.slot{height:142mm;overflow:hidden}.slot+.slot{border-top:1px dashed #bbb;padding-top:2mm}.slot .vch{zoom:1.337}',
      pages.map(p => `<div class="pg">${p.map(v => `<div class="slot">${one(v)}</div>`).join('')}</div>`).join(''),
    );
  }
  return page(
    'Vouchers',
    '@page{size:210mm 297mm portrait;margin:6mm}.slot{width:198mm;page-break-after:always}.slot .vch{zoom:1.337}',
    list.map(v => `<div class="slot">${one(v)}</div>`).join(''),
  );
}

const A4 = `@page{size:A4 portrait;margin:10mm}body{font-size:10pt}h1{font-size:15pt;margin-bottom:2px}h2{font-size:11pt;margin:10px 0 4px}
  .sub{color:#444;font-size:9pt;margin-bottom:8px}table{width:100%;border-collapse:collapse;font-size:8.5pt}th,td{border:1px solid #999;padding:3px 5px;text-align:left;vertical-align:top}
  th{background:#eee;-webkit-print-color-adjust:exact;print-color-adjust:exact}td.r,th.r{text-align:right;white-space:nowrap}tfoot td{font-weight:700}.two{display:grid;grid-template-columns:1fr 1fr;gap:8px}`;
const head = (s: Partial<Settings>, title: string, sub: string) =>
  `<h1>${pesc(s.inst_name || '')}</h1><div class="sub">${pesc(title)}${sub ? ' · ' + pesc(sub) : ''}</div>`;
const period = (from: string, to: string) => (from || to ? `${from ? dmy(from) : 'start'} to ${to ? dmy(to) : 'today'}` : 'All dates');

export interface CashLine {
  id: string;
  date: string;
  voucher_no: string;
  head: string;
  particulars: string;
  cash: number;
  bank: number;
}
export interface CashBook {
  from: string;
  to: string;
  receipts: CashLine[];
  payments: CashLine[];
  totals: { receipts_cash: number; receipts_bank: number; payments_cash: number; payments_bank: number };
}
export function cashBookPage(cb: CashBook, s: Partial<Settings>) {
  const side = (
    title: string,
    rows: CashLine[],
    cash: number,
    bank: number,
  ) => `<div><h2>${title}</h2><table><thead><tr><th>Date</th><th>Particulars</th><th class="r">Cash</th><th class="r">Bank / Cheque</th></tr></thead>
    <tbody>${rows.map(r => `<tr><td>${dmy(r.date)}</td><td>${pesc(r.head)}${r.particulars ? ' — ' + pesc(r.particulars) : ''}<br><small>${pesc(r.voucher_no)}</small></td><td class="r">${r.cash ? inr(r.cash) : ''}</td><td class="r">${r.bank ? inr(r.bank) : ''}</td></tr>`).join('') || '<tr><td colspan="4">None</td></tr>'}</tbody>
    <tfoot><tr><td colspan="2">Total</td><td class="r">${inr(cash)}</td><td class="r">${inr(bank)}</td></tr></tfoot></table></div>`;
  const t = cb.totals;
  return page(
    'Cash book',
    A4,
    head(s, 'Cash book', period(cb.from, cb.to)) +
      `<div class="two">${side('Receipts (credit vouchers)', cb.receipts, t.receipts_cash, t.receipts_bank)}${side('Payments (debit and on-account)', cb.payments, t.payments_cash, t.payments_bank)}</div>
      <h2>Net</h2><table><tr><td>Cash: receipts − payments</td><td class="r">${inr(t.receipts_cash - t.payments_cash)}</td></tr><tr><td>Bank: receipts − payments</td><td class="r">${inr(t.receipts_bank - t.payments_bank)}</td></tr></table>`,
  );
}

export function ledgerPage(v: VendorDetail, s: Partial<Settings>) {
  return page(
    'Vendor ledger',
    A4,
    head(s, `Vendor ledger statement — ${v.vendor_code}`, new Date().toLocaleDateString('en-IN')) +
      `<table><tr><th>Vendor</th><td>${pesc(v.company_name)}${v.contact_name ? ' (' + pesc(v.contact_name) + ')' : ''}</td><th>Phone</th><td>${pesc(v.phone)}</td></tr>
      <tr><th>PAN</th><td>${pesc(v.pan)}</td><th>GST</th><td>${pesc(v.gst_number)}</td></tr>
      <tr><th>Work</th><td colspan="3">${pesc(v.work)}</td></tr>
      <tr><th>Agreement</th><td>${dmy(v.period_start) || '—'} to ${dmy(v.period_end) || '—'}</td><th>Agreed</th><td>${inr(v.agreed)}<br><small>${pesc(v.amt_words)}</small></td></tr></table>
      <h2>Payments</h2><table><thead><tr><th>Date</th><th>Voucher</th><th>Towards</th><th>Mode</th><th class="r">Paid</th><th class="r">Balance</th></tr></thead>
      <tbody>${v.ledger.map(p => `<tr><td>${dmy(p.date)}</td><td>${pesc(p.voucher_no)}</td><td>${pesc(p.towards)}${p.counted ? '' : ' <i>(before the agreement: not counted)</i>'}</td><td>${pesc(p.mode)}${p.cheque ? ' ' + pesc(p.cheque) : ''}</td><td class="r">${inr(p.amount)}</td><td class="r">${p.counted ? inr(p.balance) : ''}</td></tr>`).join('') || '<tr><td colspan="6">No payments yet</td></tr>'}</tbody>
      <tfoot><tr><td colspan="4">Total paid against the agreement (${v.paid_pct}%)</td><td class="r">${inr(v.paid)}</td><td class="r">${inr(v.balance)}</td></tr></tfoot></table>
      <p style="margin-top:28px;display:flex;justify-content:space-between"><span>Prepared by</span><span>Accounts officer</span><span>${pesc(v.auth_role || 'Authorised signatory')}</span></p>`,
  );
}

// print through a hidden frame; the frame is removed after printing
export const printPage = (html: string) =>
  new Promise<void>(res => {
    const f = document.createElement('iframe');
    f.setAttribute('aria-hidden', 'true');
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    document.body.append(f);
    const w = f.contentWindow!,
      d = w.document;
    d.open();
    d.write(html);
    d.close();
    const go = () => {
      try {
        w.focus();
        w.print();
      } catch {
        /* blocked */
      }
      setTimeout(() => {
        f.remove();
        res();
      }, 1500);
    };
    // the logo must be loaded before the print dialog takes its picture of the page
    const imgs = [...d.images].filter(i => !i.complete);
    if (!imgs.length) setTimeout(go, 250);
    else Promise.all(imgs.map(i => new Promise(r => (i.onload = i.onerror = r)))).then(() => setTimeout(go, 100));
  });
