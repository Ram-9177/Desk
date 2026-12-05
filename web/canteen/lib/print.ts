// Printing bills and KOTs on a 58 mm or 80 mm thermal printer (or any printer) through the browser's print, and the
// print stations: the counter and kitchen computers print by themselves, with no print window; other screens send their
// prints there. The slips are plain HTML documents for the printer (not React): what is printed is exactly this.
import { emojiFor } from '../../../public/shared.js';
import { ls } from './core.ts';

export { emojiFor };
export interface PrintCfg {
  paper: string;
  tagline?: string;
  footer?: string;
  auto_bill?: boolean;
  auto_kot?: boolean;
  kot_at_counter?: boolean;
  kot_to?: string;
  sections?: boolean;
}
export interface OrderItem {
  name: string;
  qty: number;
  price_paise: number;
  mrp_paise?: number | null;
  booked?: boolean;
}
export interface Order {
  id: string;
  token: string;
  token_no: number;
  name: string;
  phone?: string;
  status: string;
  created_at: string;
  paid_at?: string | null;
  accepted_at?: string | null;
  ready_at?: string | null;
  out_at?: string | null;
  kot_started_at?: string | null;
  channel?: string;
  service?: string;
  table_no?: string | null;
  fulfil?: string;
  deliver_to?: string;
  cashier?: string;
  bill_no?: number | string | null;
  items: OrderItem[];
  total: string;
  total_paise: number;
  pay_mode: string;
  pay_status: string;
  upi_ref?: string | null;
  cash_tendered_paise?: number | null;
  delivery_fee_paise?: number;
  note?: string | null;
  reject_reason?: string | null;
  has_booked?: boolean;
  earlier?: boolean;
  day?: string;
  check_code?: string;
  bill_prints?: number;
  [k: string]: unknown;
}
export const pesc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const slip = (paper: string, title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${pesc(title)}</title><style>@page{size:${paper}mm auto;margin:0}*{box-sizing:border-box}
  body{font:${paper === '58' ? 11 : 12.5}px/1.35 ui-monospace,Menlo,Consolas,monospace;margin:0;padding:3mm;width:${paper}mm;color:#000}h1{font-size:1.45em;margin:0;text-align:center}.c{text-align:center}
  table{width:100%;border-collapse:collapse}td{padding:1px 0;vertical-align:top}td.r{text-align:right;white-space:nowrap;padding-left:6px}td.q{font-weight:700;font-size:1.5em;width:2.2em}hr{border:0;border-top:1px dashed #000;margin:4px 0}hr.s{border-top-style:solid;border-top-width:1.5px}.sm{font-size:.85em}td.it{font-size:1.15em;padding:3px 0}.b{font-weight:700}.big{font-size:1.4em;font-weight:700}.dup{border:1px solid #000;text-align:center;font-weight:700;margin:3px 0}</style></head><body>${body}</body></html>`;
const when = (iso: string | null | undefined) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(iso || Date.now()))
      .map(x => [x.type, x.value]),
  );
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
};
const serviceText = (o: Order) =>
  o.service === 'dine_in'
    ? `Dine In${o.table_no ? ': ' + pesc(o.table_no) : ''}`
    : o.service === 'delivery' || o.fulfil === 'delivery'
      ? 'Delivery'
      : o.channel === 'counter'
        ? 'Takeaway'
        : 'Online · Pickup';
const amt = (p: number) => (p / 100).toFixed(2);
// the bill, laid out like a counter receipt
export const billHtml = (o: Order, name: string, pr: PrintCfg, dup?: boolean) =>
  slip(
    pr.paper,
    `Bill ${o.bill_no || o.token}`,
    `<h1>${pesc(name)}</h1>${pr.tagline ? `<div class="c">${pesc(pr.tagline)}</div>` : ''}${dup ? '<div class="dup">DUPLICATE COPY</div>' : ''}<hr class="s">
  <div>Name: ${o.name && o.name !== 'Walk-in' ? pesc(o.name) : ''}</div><hr class="s">
  <table><tr><td>Date: ${when(o.paid_at || o.created_at)}</td><td class="r b">${serviceText(o)}</td></tr><tr><td>Cashier: ${pesc(o.cashier || '')}</td><td class="r">Bill No.: ${o.bill_no ?? ''}</td></tr><tr><td class="b">Token No.: ${o.token_no}</td><td class="r">${o.channel === 'counter' ? 'Counter' : 'Online'}</td></tr></table>
  ${o.fulfil === 'delivery' ? `<div>Deliver to: ${pesc(o.deliver_to)}</div>` : ''}<hr class="s">
  <table><tr class="b"><td>Item</td><td class="r">Qty.</td><td class="r">Price</td><td class="r">Amount</td></tr><tr><td colspan="4"><hr class="s"></td></tr>${o.items.map(i => `<tr><td>${pesc(i.name)}</td><td class="r">${i.qty}</td><td class="r">${amt(i.price_paise)}</td><td class="r">${amt(i.qty * i.price_paise)}</td></tr>`).join('')}</table><hr class="s">
  <table><tr><td>Total Qty: ${o.items.reduce((n, i) => n + i.qty, 0)}</td><td class="r">Sub Total ${amt(o.items.reduce((n, i) => n + i.qty * i.price_paise, 0))}</td></tr>
  ${o.items.some(i => i.mrp_paise) ? `<tr><td colspan="2" class="r">You saved ${amt(o.items.reduce((s, i) => s + ((i.mrp_paise || i.price_paise) - i.price_paise) * i.qty, 0))}</td></tr>` : ''}${o.delivery_fee_paise ? `<tr><td colspan="2" class="r">Delivery ${amt(o.delivery_fee_paise)}</td></tr>` : ''}</table><hr class="s">
  <table><tr class="big"><td class="r">Grand Total</td><td class="r">₹${amt(o.total_paise)}</td></tr></table>
  <div class="sm">Paid via ${o.pay_mode === 'upi' ? 'UPI' : 'Cash'}${o.pay_mode === 'upi' && o.upi_ref ? ' · UTR ' + pesc(o.upi_ref) : ''}${o.cash_tendered_paise != null && o.pay_mode !== 'upi' && o.cash_tendered_paise > o.total_paise ? ` · received ${amt(o.cash_tendered_paise)} · change ${amt(o.cash_tendered_paise - o.total_paise)}` : ''}</div><hr class="s">
  <div class="c">${pesc(pr.footer || '')}</div>`,
  );
// the KOT, like a kitchen ticket
export const kotHtml = (o: Order, name: string, pr: PrintCfg, dup?: boolean) =>
  slip(
    pr.paper,
    `KOT ${o.token_no}`,
    `<div class="c">${when(o.accepted_at)}</div><div class="c big">KOT - ${o.token_no}</div><div class="c b">${serviceText(o)}</div>${dup ? '<div class="dup">REPRINT</div>' : ''}
  ${o.fulfil === 'delivery' ? `<div class="c">${pesc(o.deliver_to)}</div>` : ''}<hr>
  <table><tr><td>Item</td><td class="c">Special Note</td><td class="r">Qty.</td></tr>${o.items.map((i, k) => `<tr><td class="b it">${pesc(i.name)}</td><td class="c">${k === 0 && o.note ? pesc(o.note) : '--'}</td><td class="r b">${i.qty}</td></tr>`).join('')}</table>
  <hr><div class="c sm">${pesc(name)} · ${o.channel === 'counter' ? 'Counter' : 'Online'} · items ${o.items.reduce((n, i) => n + i.qty, 0)}</div>`,
  );
// print through a hidden frame (no pop-up to allow); the frame goes after printing
export const printHtml = (html: string) =>
  new Promise<void>(res => {
    const f = document.createElement('iframe');
    f.setAttribute('aria-hidden', 'true');
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    document.body.append(f);
    const d = f.contentWindow!.document;
    d.open();
    d.write(html);
    d.close();
    setTimeout(() => {
      try {
        f.contentWindow!.focus();
        f.contentWindow!.print();
      } catch {
        /* blocked */
      }
      setTimeout(() => {
        f.remove();
        res();
      }, 1500);
    }, 250);
  });

// ---- print stations ----
export const ST_KEY = 'canteen-station';
export interface Station {
  role: 'counter' | 'kitchen';
  tid: string;
  since?: string | null;
}
export const station = (): Station | null => {
  const s = ls.get<Station | null>(ST_KEY, null);
  return s && (s.role === 'counter' || s.role === 'kitchen') && s.tid === (localStorage.getItem('tid') || '') ? s : null;
};
const kotTo = (pr: PrintCfg) => (pr.auto_kot ? 'kitchen' : pr.kot_at_counter ? 'counter' : 'kitchen');
type Api = <T = any>(path: string, opts?: { method?: string; body?: unknown; raw?: boolean; quiet?: boolean }) => Promise<T>;
export const stationStats = { done: 0, last: null as null | { at: number; ok: boolean; error?: string; other?: Record<string, boolean>; kot_to?: string } };
// a bill or KOT: printed here when this computer is its station; else sent to the station when one is on; else printed here.
// hand = someone pressed Print (a reprint is printed even if it was printed before); otherwise the automatic print after a payment
export async function sendPrint(api: Api, toast: (m: string) => void, kind: 'bill' | 'kot', o: Order | undefined, name: string, pr: PrintCfg, hand?: boolean) {
  if (!o) return;
  const st = station(),
    to = kind === 'bill' ? 'counter' : kotTo(pr);
  try {
    const r = await api<{ routed?: string; skip?: boolean; duplicate?: boolean }>(`/canteen/orders/${o.id}/printed`, {
      method: 'POST',
      quiet: true,
      body: st?.role === to || (hand && st) ? { kind, claim: !hand } : { kind, route: true, hand: !!hand },
    });
    if (r.routed) {
      if (hand) toast(`${kind === 'bill' ? 'Bill' : 'KOT'} ${o.token} sent to the ${r.routed} printer`);
      return;
    }
    if (r.skip) return; // the station printed it already
    await printHtml(kind === 'kot' ? kotHtml(o, name, pr, r.duplicate) : billHtml(o, name, pr, r.duplicate));
    if (st?.role === to) stationStats.done++;
  } catch (e) {
    toast((e as Error).message);
  }
}
// the station's loop: every 4 s, the prints waiting for this computer
let stTimer: ReturnType<typeof setInterval> | null = null,
  stBusy = false;
const listeners = new Set<() => void>();
export const onStation = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};
async function stTick(api: Api) {
  const st = station();
  if (!st || !document.body.classList.contains('cn-page')) {
    if (stTimer) clearInterval(stTimer);
    stTimer = null;
    return;
  }
  if (stBusy) return;
  stBusy = true;
  try {
    const q = await api<{
      since: string;
      other: Record<string, boolean>;
      kot_to: string;
      jobs: { kind: 'bill' | 'kot'; order: Order }[];
      name: string;
      print: PrintCfg;
    }>(`/canteen/print/queue?role=${st.role}${st.since ? '&since=' + encodeURIComponent(st.since) : ''}`);
    if (!st.since) ls.set(ST_KEY, { ...st, since: q.since });
    stationStats.last = { at: Date.now(), ok: true, other: q.other, kot_to: q.kot_to };
    for (const j of q.jobs) {
      const r = await api<{ skip?: boolean; duplicate?: boolean }>(`/canteen/orders/${j.order.id}/printed`, {
        method: 'POST',
        quiet: true,
        body: { kind: j.kind, claim: true },
      }).catch(() => ({ skip: true, duplicate: false }));
      if (r.skip) continue;
      await printHtml(j.kind === 'kot' ? kotHtml(j.order, q.name, q.print, r.duplicate) : billHtml(j.order, q.name, q.print, r.duplicate));
      stationStats.done++;
    }
  } catch (e) {
    stationStats.last = { at: Date.now(), ok: false, error: (e as Error).message };
  } finally {
    stBusy = false;
    listeners.forEach(f => f());
  }
}
export const startStation = (api: Api) => {
  if (!station() || stTimer) return;
  stTimer = setInterval(() => void stTick(api), 4000);
  void stTick(api);
};
export const stopStation = () => {
  if (stTimer) clearInterval(stTimer);
  stTimer = null;
};
// the start file: opens the canteen screen in its own Chrome / Edge window that prints straight to the default printer
export const startFile = (browser: 'chrome' | 'edge', role: string) => {
  const url = `${location.origin}/#/c/canteen`,
    exe = browser === 'edge' ? 'msedge' : 'chrome';
  const txt = `@echo off\r\nrem ONE Desk: the canteen ${role} printer. Opens the canteen screen in its own ${browser === 'edge' ? 'Edge' : 'Chrome'} window that prints\r\nrem straight to this computer's default printer, with no print window. Keep that window open (it may sit behind others).\r\nstart "" ${exe} --kiosk-printing --user-data-dir="%LOCALAPPDATA%\\OneDeskPrinter-${role}" --new-window "${url}"\r\n`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([txt], { type: 'application/octet-stream' }));
  a.download = `ONE Desk ${role} printer (${browser === 'edge' ? 'Edge' : 'Chrome'}).cmd`;
  document.body.append(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
};
