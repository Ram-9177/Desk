import { emojiFor } from '../shared.js';
import { H, ls } from './core.js';

// ---- printing: bills and KOTs on a 58 mm or 80 mm thermal printer (or any printer) through the browser's print ----
// For printing with no dialog at the counter, open Chrome with --kiosk-printing and set the thermal printer as the default.
export const pesc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const slip = (
  paper,
  title,
  body,
) => `<!doctype html><html><head><meta charset="utf-8"><title>${pesc(title)}</title><style>@page{size:${paper}mm auto;margin:0}*{box-sizing:border-box}
  body{font:${paper === '58' ? 11 : 12.5}px/1.35 ui-monospace,Menlo,Consolas,monospace;margin:0;padding:3mm;width:${paper}mm;color:#000}h1{font-size:1.45em;margin:0;text-align:center}.c{text-align:center}
  table{width:100%;border-collapse:collapse}td{padding:1px 0;vertical-align:top}td.r{text-align:right;white-space:nowrap;padding-left:6px}td.q{font-weight:700;font-size:1.5em;width:2.2em}hr{border:0;border-top:1px dashed #000;margin:4px 0}hr.s{border-top-style:solid;border-top-width:1.5px}.sm{font-size:.85em}td.it{font-size:1.15em;padding:3px 0}.b{font-weight:700}.big{font-size:1.4em;font-weight:700}.dup{border:1px solid #000;text-align:center;font-weight:700;margin:3px 0}</style></head><body>${body}</body></html>`;
const when = iso => {
  const d = new Date(iso || Date.now()),
    p = Object.fromEntries(
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: '2-digit',
        year: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(d)
        .map(x => [x.type, x.value]),
    );
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
};
const serviceText = o =>
  o.service === 'dine_in'
    ? `Dine In${o.table_no ? ': ' + pesc(o.table_no) : ''}`
    : o.service === 'delivery' || o.fulfil === 'delivery'
      ? 'Delivery'
      : o.channel === 'counter'
        ? 'Takeaway'
        : 'Online · Pickup';
const amt = p => (p / 100).toFixed(2);
// the bill, laid out like a counter receipt: name, tagline, customer, date / type, cashier / bill no, token, items, totals, how it was paid
export const billHtml = (o, name, pr, dup) =>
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
// the KOT, like a kitchen ticket: date, KOT number, dine in / takeaway / delivery, item · special note · qty
export const kotHtml = (o, name, pr, dup) =>
  slip(
    pr.paper,
    `KOT ${o.token_no}`,
    `<div class="c">${when(o.accepted_at)}</div><div class="c big">KOT - ${o.token_no}</div><div class="c b">${serviceText(o)}</div>${dup ? '<div class="dup">REPRINT</div>' : ''}
  ${o.fulfil === 'delivery' ? `<div class="c">${pesc(o.deliver_to)}</div>` : ''}<hr>
  <table><tr><td>Item</td><td class="c">Special Note</td><td class="r">Qty.</td></tr>${o.items.map((i, k) => `<tr><td class="b it">${pesc(i.name)}</td><td class="c">${k === 0 && o.note ? pesc(o.note) : '--'}</td><td class="r b">${i.qty}</td></tr>`).join('')}</table>
  <hr><div class="c sm">${pesc(name)} · ${o.channel === 'counter' ? 'Counter' : 'Online'} · items ${o.items.reduce((n, i) => n + i.qty, 0)}</div>`,
  );
// print through a hidden frame (no pop-up to allow); the page is removed after printing
export const printHtml = html =>
  new Promise(res => {
    const f = document.createElement('iframe');
    f.setAttribute('aria-hidden', 'true');
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    document.body.append(f);
    const d = f.contentWindow.document;
    d.open();
    d.write(html);
    d.close();
    setTimeout(() => {
      try {
        f.contentWindow.focus();
        f.contentWindow.print();
      } catch {
        /* blocked */
      }
      setTimeout(() => {
        f.remove();
        res();
      }, 1500);
    }, 250);
  });
// ---- print stations: the counter and kitchen computers print by themselves, with no print window ----
// A computer becomes a station from its canteen screen (Printer on this computer). Chrome or Edge opened with --kiosk-printing
// prints straight to the computer's default printer. Other screens (phones, a manager's laptop) send their prints to the station.
const ST_KEY = 'canteen-station',
  ROLE_NAME = { counter: 'counter', kitchen: 'kitchen' };
export const station = () => {
  const s = ls.get(ST_KEY, null);
  return s && ROLE_NAME[s.role] && s.tid === (localStorage.getItem('tid') || '') ? s : null;
};
const kotTo = pr => (pr.auto_kot ? 'kitchen' : pr.kot_at_counter ? 'counter' : 'kitchen');
// a bill or KOT: printed here when this computer is its station; else sent to the station when one is on; else printed here
// hand = someone pressed Print (a reprint is printed even if it was printed before); otherwise it is the automatic print after a payment
export const sendPrint = async (kind, o, name, pr, hand) => {
  if (!o) return;
  const st = station(),
    to = kind === 'bill' ? 'counter' : kotTo(pr);
  try {
    const r = await H.api(`/canteen/orders/${o.id}/printed`, {
      method: 'POST',
      quiet: true,
      body: st?.role === to || (hand && st) ? { kind, claim: !hand } : { kind, route: true, hand: !!hand },
    });
    if (r.routed) {
      if (hand) H.toast(`${kind === 'bill' ? 'Bill' : 'KOT'} ${o.token} sent to the ${r.routed} printer`);
      return;
    }
    if (r.skip) return; // the station printed it already
    await printHtml(kind === 'kot' ? kotHtml(o, name, pr, r.duplicate) : billHtml(o, name, pr, r.duplicate));
    if (st?.role === to) stDone++;
  } catch (e) {
    H.toast(e.message);
  }
};
let stTimer = null,
  stBusy = false,
  stLast = null,
  stDone = 0,
  stCtx = null;
// the open desk screen hands itself to the print station button (canteenPage)
export const setStCtx = v => {
  stCtx = v;
};
document.addEventListener('click', e => {
  if (stCtx && e.target.closest?.('#cnstation') && stCtx.main.contains(e.target))
    stationDialog(stCtx.pr() || { paper: '80', kot_to: 'counter' }, stCtx.name(), stCtx.draw);
});
const stPaint = () => {
  const b = document.getElementById('cnstation');
  if (b) b.outerHTML = stButton();
  const w = document.getElementById('ststate');
  if (w) w.innerHTML = stState();
};
const stState = () => {
  const st = station();
  if (!st) return 'This computer is not a printer station.';
  if (!stLast) return 'Starting…';
  if (!stLast.ok) return `<span class="err">Can't reach ONE Desk: ${H.esc(stLast.error || '')}. Retrying…</span>`;
  const other = st.role === 'counter' ? stLast.other?.kitchen : stLast.other?.counter;
  return `On · checked ${new Date(stLast.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })} · printed ${stDone} here${stLast.kot_to === 'kitchen' && st.role === 'counter' && !other ? '<br><span class="err">No kitchen printer is on: KOTs wait until the kitchen computer opens its canteen screen.</span>' : ''}`;
};
export const stButton = () => {
  const st = station(),
    bad = st && stLast && !stLast.ok;
  return `<button type="button" class="btn soft cn-stbtn ${st ? (bad ? 'bad' : 'on') : ''}" id="cnstation" aria-haspopup="dialog">${H.I('printer', 16)} ${st ? `${st.role === 'counter' ? 'Counter' : 'Kitchen'} printer${bad ? ' · offline' : ' · on'}` : 'Printer on this computer'}</button>`;
};
const stTick = async () => {
  const st = station();
  if (!st || !document.body.classList.contains('cn-page')) {
    clearInterval(stTimer);
    stTimer = null;
    return;
  }
  if (stBusy) return;
  stBusy = true;
  try {
    const q = await H.api(`/canteen/print/queue?role=${st.role}${st.since ? '&since=' + encodeURIComponent(st.since) : ''}`);
    if (!st.since) ls.set(ST_KEY, { ...st, since: q.since });
    stLast = { at: Date.now(), ok: true, other: q.other, kot_to: q.kot_to };
    for (const j of q.jobs) {
      const r = await H.api(`/canteen/orders/${j.order.id}/printed`, { method: 'POST', quiet: true, body: { kind: j.kind, claim: true } }).catch(() => ({
        skip: true,
      }));
      if (r.skip) continue;
      await printHtml(j.kind === 'kot' ? kotHtml(j.order, q.name, q.print, r.duplicate) : billHtml(j.order, q.name, q.print, r.duplicate));
      stDone++;
    }
  } catch (e) {
    stLast = { at: Date.now(), ok: false, error: e.message };
  } finally {
    stBusy = false;
    stPaint();
  }
};
export const startStation = () => {
  if (!station() || stTimer) return;
  stTimer = setInterval(stTick, 4000);
  stTick();
};
// the start file: opens the canteen screen in its own Chrome / Edge window that prints straight to the default printer
const startFile = (browser, role) => {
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
// Printer on this computer: be the counter or the kitchen printer, the one-time set-up, a test print
const stationDialog = (pr, name, redraw) => {
  const st = station(),
    cur = st?.role || '',
    role0 = cur || 'counter',
    esc = H.esc;
  const d = H.dlg(
    `<h3>Printer on this computer</h3><p class="muted small">Make the computer at the counter and the one in the kitchen <b>print stations</b>. They print by themselves the moment an order is paid: nobody presses Print, and no print window. Phones and other screens send their prints there.</p>
    <div class="cn-strole"><label class="chk"><input type="radio" name="role" value="counter" ${cur === 'counter' ? 'checked' : ''}> <span><b>Counter printer</b><span class="muted small">Bills${pr.kot_to === 'counter' ? ' and KOTs (one printer)' : ''}</span></span></label>
    <label class="chk"><input type="radio" name="role" value="kitchen" ${cur === 'kitchen' ? 'checked' : ''}> <span><b>Kitchen printer</b><span class="muted small">KOTs${pr.kot_to === 'kitchen' ? '' : ' you print by hand (Set up → printing says KOTs print ' + (pr.kot_to === 'counter' ? 'at the counter' : 'nowhere') + ')'}</span></span></label>
    <label class="chk"><input type="radio" name="role" value="" ${cur ? '' : 'checked'}> <span><b>Not a printer</b><span class="muted small">Prints from this screen go to the stations</span></span></label></div>
    <div class="card cn-stsetup"><b>Once per computer: print with no print window</b><ol class="small">
      <li>Make the receipt printer this computer's <b>default printer</b> (Windows: Settings → Bluetooth &amp; devices → Printers &amp; scanners; turn off “Let Windows manage my default printer”).</li>
      <li>Download the start file, put it on the desktop (and in the Startup folder to open by itself), and open it. It opens this canteen screen in its own window that prints straight to the default printer.</li>
      <li>In that window, sign in, open the canteen and pick the same printer here again. Then press <b>Test print</b>: a slip should come out with no print window.</li></ol>
      <p class="row"><button type="button" class="btn soft" data-sf="chrome">${H.I('download', 15)} Start file · Chrome</button><button type="button" class="btn soft" data-sf="edge">${H.I('download', 15)} Start file · Edge</button></p>
      <details class="small"><summary>Mac or Linux</summary><p>Mac: <code>open -na "Google Chrome" --args --kiosk-printing --user-data-dir="$HOME/OneDeskPrinter" "${esc(location.origin)}/#/c/canteen"</code></p><p>Linux: <code>google-chrome --kiosk-printing --user-data-dir="$HOME/.onedesk-printer" "${esc(location.origin)}/#/c/canteen"</code></p></details>
      <p class="muted small">Keep the canteen screen open in that window (it can sit behind other windows; don't minimise it). If a print window still appears, the window was not opened with the start file. If the computer is off, its prints wait and come out when it is back (from the last 6 hours).</p></div>
    <p class="small" id="ststate">${stState()}</p><p class="row"><button type="button" class="btn" id="sttest">Test print</button></p>`,
    async f => {
      const r = f.role.value;
      if (r) {
        ls.set(ST_KEY, { role: r, tid: localStorage.getItem('tid') || '', since: cur === r ? st.since : null });
        stLast = null;
        startStation();
        H.toast(`This computer is now the ${r} printer`);
      } else {
        try {
          localStorage.removeItem(ST_KEY);
        } catch {
          /* private mode */
        }
        clearInterval(stTimer);
        stTimer = null;
        H.toast('This computer is no longer a printer');
      }
      redraw && redraw();
    },
    'Save',
  );
  d.querySelectorAll('[data-sf]').forEach(b => (b.onclick = () => startFile(b.dataset.sf, d.querySelector('[name=role]:checked')?.value || role0)));
  d.querySelector('#sttest').onclick = () => {
    const o = {
        id: 'test',
        token: '#000',
        token_no: 0,
        name: 'Printer test',
        cashier: '',
        bill_no: 'TEST',
        created_at: new Date().toISOString(),
        paid_at: new Date().toISOString(),
        accepted_at: new Date().toISOString(),
        channel: 'counter',
        service: 'takeaway',
        items: [{ name: 'Test item (not a sale)', qty: 1, price_paise: 100 }],
        total_paise: 100,
        pay_mode: 'cash',
        note: 'printer test',
      },
      r = d.querySelector('[name=role]:checked')?.value;
    printHtml(r === 'kitchen' ? kotHtml(o, name, pr, false) : billHtml(o, name, pr, false));
  };
};
// an emoji for an item without a photo: the creator's pick, else from its name and category (public/shared.js)
export { emojiFor };
// A photo that cannot load goes (data-gone), and the counter's bar scrolls to the bill: wired here once, since the site's
// Content-Security-Policy runs no handler written into the page (onerror=, onclick=)
document.addEventListener(
  'error',
  e => {
    if (e.target?.matches?.('img[data-gone]')) e.target.remove();
  },
  true,
);
document.addEventListener('click', e => {
  if (!e.target.closest?.('#posbar')) return;
  e.preventDefault();
  document.getElementById('posf')?.scrollIntoView({ behavior: 'smooth' });
});
