// Canteen screens. Student side (#/d/<campus>/canteen…): browse the menu without logging in, verify email once per device,
// order, get a token, watch the status refresh by itself, collect at the counter. Desk side (#/c/canteen): canteen managers
// open the canteen for the day, run the order board, build the menu and see reports; the super admin sets it up.
// app.js hands in its helpers so this file looks and behaves like the rest of ONE Desk.
import { emojiFor, itemEmoji, EMOJI_GROUPS } from './shared.js';
// an item shows its photo unless the canteen chose its emoji for it (show_photo 0)
const pic = it => !!it?.img && it.show_photo !== 0;
// switched to unavailable by the canteen: shown, but nobody can order it (online or at the counter) until it is switched back
const na = it => it?.available === 0;
// a combo's parts and saving, under its name (student menu, counter)
const comboLine = (it, rupees) =>
  it?.is_combo
    ? `<span class="cn-parts">${(it.parts || []).map(p => `${p.qty > 1 ? p.qty + '× ' : ''}${H.esc(p.name)}`).join(' + ')}${it.saves_paise > 0 ? ` <b class="cn-save">saves ${rupees(it.saves_paise)}</b>` : ''}</span>`
    : '';
let H; // { api, esc, toast, I, dlg, app }
export const initCanteen = h => {
  H = h;
};
const rupees = p => '₹' + (p / 100).toFixed(p % 100 ? 2 : 0);
// a wait in minutes, as people say it: 12 min, 1 h 5 min, 1 day 18 h (an order left from yesterday read "2525 min")
const minsText = m =>
  m < 60
    ? `${m} min`
    : m < 1440
      ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
      : `${Math.floor(m / 1440)} day${m >= 2880 ? 's' : ''}${Math.floor((m % 1440) / 60) ? ` ${Math.floor((m % 1440) / 60)} h` : ''}`;
const ls = {
  get: (k, d) => {
    try {
      return JSON.parse(localStorage.getItem(k)) ?? d;
    } catch {
      return d;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* private mode */
    }
  },
};
let timer = null,
  S_find = '',
  kotSeen = null,
  posCart = {},
  posLast = null,
  openDone = false,
  posCat = 'all',
  invQ = '',
  invCat = '',
  invLow = false;
const every = (ms, fn, hash) => {
  clearInterval(timer);
  timer = setInterval(() => {
    if (location.hash.split('?')[0] !== hash) return clearInterval(timer);
    if (!document.hidden) fn();
  }, ms);
};
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const t12 = hm => {
  if (!hm) return '';
  const [h, m] = hm.split(':').map(Number);
  return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`;
};
const daysText = d =>
  d.length === 7 ? 'every day' : d.join() === '1,2,3,4,5,6' ? 'Mon–Sat' : d.join() === '1,2,3,4,5' ? 'Mon–Fri' : d.map(x => DAYS[x]).join(', ');
export const hoursText = h =>
  h ? `${t12(h.open)} – ${t12(h.close)}, ${daysText(h.days)}${h.last_order_min ? ` · last orders ${h.last_order_min} min before closing` : ''}` : '';
// One line for the student banner, from the server's state
const stateLine = st =>
  ({
    open: `<b>Open now.</b> ${st.mins_left != null && st.mins_left <= 30 ? `Hurry, last orders in ${st.mins_left} min.` : st.closes_at ? `Order until ${t12(st.last_order_at)}.` : 'Order ahead, collect with your token.'}`,
    later: `<b>Opens at ${t12(st.opens_at)}.</b> Look at the menu now, order once it opens.`,
    closed: '<b>Closed right now.</b> Ordering starts when the canteen opens.',
    over: '<b>Closed for today.</b> See you tomorrow!',
    last_orders_done: `<b>Last orders are over.</b> The counter closes at ${t12(st.closes_at)}.`,
    not_today: '<b>Closed today.</b>',
    off: '<b>Closed.</b>',
  })[st.why] || '<b>Closed right now.</b>';
// a short chime + buzz when the order is ready (if the phone allows sound)
const chime = () => {
  try {
    navigator.vibrate?.([200, 100, 200]);
    const a = new (window.AudioContext || window.webkitAudioContext)(),
      o = a.createOscillator(),
      g = a.createGain();
    o.connect(g);
    g.connect(a.destination);
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.2, a.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + 0.8);
    o.start();
    o.stop(a.currentTime + 0.8);
  } catch {
    /* no sound */
  }
};
// deal and speed badges, shared by the student menu and the manager's list
const minsLeft = iso => (iso ? Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 6e4)) : null);
const left = iso => {
  const m = minsLeft(iso);
  return m == null ? '' : m >= 60 ? ` · ${Math.floor(m / 60)}h ${m % 60 ? (m % 60) + 'm ' : ''}left` : ` · ${m} min left`;
};
const dealBadge = d =>
  !d
    ? ''
    : d.kind === 'flash'
      ? `<span class="cn-deal flash">⚡ Flash sale −${d.pct}%${left(d.until)}</span>`
      : d.kind === 'eod'
        ? `<span class="cn-deal eod">🌙 End-of-day −${d.pct}%${left(d.until)}</span>`
        : `<span class="cn-deal">−${d.pct}% off${left(d.until)}</span>`;
const priceHtml = it => (it.deal ? `<s class="muted">${rupees(it.price_paise)}</s> ${rupees(it.price_now)}` : rupees(it.price_paise));
// ---- small charts for the reports (inline SVG, no library) ----
const CH = ['#1E4B8F', '#16A34A', '#F59E0B', '#7C3AED', '#DC2626', '#0891B2'];
// ring chart with a legend: parts = [[label, value, shown]]
const donut = (title, parts) => {
  const tot = parts.reduce((s, p) => s + p[1], 0);
  let a = 0;
  const r = 42,
    c = 2 * Math.PI * r;
  const arcs = tot
    ? parts
        .map((p, i) => {
          const len = (p[1] / tot) * c,
            el = `<circle r="${r}" cx="60" cy="60" fill="none" stroke="${CH[i % CH.length]}" stroke-width="18" stroke-dasharray="${len} ${c - len}" stroke-dashoffset="${-a}" transform="rotate(-90 60 60)"><title>${p[0]}: ${p[2]}</title></circle>`;
          a += len;
          return el;
        })
        .join('')
    : `<circle r="${r}" cx="60" cy="60" fill="none" stroke="#E5E7EB" stroke-width="18"/>`;
  return `<div class="card cn-chart"><b>${title}</b><div class="cn-donut"><svg viewBox="0 0 120 120" width="120" height="120" role="img" aria-label="${title}">${arcs}</svg>
    <ul>${parts.map((p, i) => `<li><i style="background:${CH[i % CH.length]}"></i>${p[0]}<b>${p[2]}</b><span class="muted small">${tot ? Math.round((p[1] / tot) * 100) : 0}%</span></li>`).join('')}</ul></div></div>`;
};
// horizontal bars: rows = [[label, value, shown]]
const hbars = (title, rows, empty) => {
  const m = Math.max(1, ...rows.map(r => r[1]));
  return `<div class="card cn-chart"><b>${title}</b>${rows.length ? `<div class="cn-hb">${rows.map((r, i) => `<div class="cn-hbr"><span class="l" title="${r[0]}">${r[0]}</span><span class="t"><i style="width:${Math.max(2, Math.round((r[1] / m) * 100))}%;background:${CH[i % CH.length]}"></i></span><b>${r[2]}</b></div>`).join('')}</div>` : `<p class="muted small">${empty}</p>`}</div>`;
};
// sold out / back in stock during the shift (counter, kitchen and managers)
const stockDialog = async redraw => {
  const list = await H.api('/canteen/stock');
  const d = H.dlg(
    `<h3>Stock</h3><p class="muted small"><b>Sold out</b>: run out for today; resets when the canteen opens on a new day (students can still book it). <b>Available</b> off: nobody can order it, online or here, until it is switched back on.</p>
    <div class="cn-stock">${list.map(i => `<div class="cn-strow"><span class="cn-stn">${H.esc(i.name)}${i.sold_out_by === 'stock' ? ' <span class="muted small">· store out</span>' : ''}</span><label class="chk cn-sw"><input type="checkbox" data-aid="${i.id}" ${i.available === 0 ? '' : 'checked'}> Available</label><label class="chk cn-sw"><input type="checkbox" data-sid="${i.id}" ${i.sold_out ? 'checked' : ''}> Sold out</label></div>`).join('') || '<p class="muted small">No items on the menu.</p>'}</div>`,
    async () => {},
  );
  d.querySelectorAll('[data-aid]').forEach(
    c =>
      (c.onchange = async () => {
        try {
          await H.api(`/canteen/items/${c.dataset.aid}/stock`, { method: 'POST', body: { available: c.checked } });
          H.toast(c.checked ? 'Available again' : 'Unavailable: nobody can order it until it is switched back');
        } catch (e) {
          c.checked = !c.checked;
          H.toast(e.message);
        }
      }),
  );
  d.querySelectorAll('[data-sid]').forEach(
    c =>
      (c.onchange = async () => {
        try {
          const r = await H.api(`/canteen/items/${c.dataset.sid}/stock`, { method: 'POST', body: { sold_out: c.checked } });
          H.toast(
            c.checked
              ? 'Marked sold out'
              : r?.short?.length
                ? `Back in stock, but the store is short: ${r.short.join('; ')}. Stock in or count it, or it goes sold out again with the next stock change.`
                : 'Back in stock',
            r?.short?.length ? 8000 : undefined,
          );
        } catch (e) {
          c.checked = !c.checked;
          H.toast(e.message);
        }
      }),
  );
  d.addEventListener('close', () => redraw && redraw());
};
// ---- printing: bills and KOTs on a 58 mm or 80 mm thermal printer (or any printer) through the browser's print ----
// For printing with no dialog at the counter, open Chrome with --kiosk-printing and set the thermal printer as the default.
const pesc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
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
const sendPrint = async (kind, o, name, pr, hand) => {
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
const stButton = () => {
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
const startStation = () => {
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
const thumb = (src, cls = '') => (src ? `<img class="cn-th ${cls}" src="${src}" alt="" loading="lazy" data-gone>` : '');
// a photo picked on the phone or PC, made small (JPEG, longest side 900 px) before upload
const shrinkImg = f =>
  new Promise((ok, no) => {
    const u = URL.createObjectURL(f),
      im = new Image();
    im.onload = () => {
      const k = Math.min(1, 900 / Math.max(im.naturalWidth, im.naturalHeight)),
        c = document.createElement('canvas');
      c.width = Math.round(im.naturalWidth * k);
      c.height = Math.round(im.naturalHeight * k);
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(im, 0, 0, c.width, c.height);
      URL.revokeObjectURL(u);
      ok(c.toDataURL('image/jpeg', 0.82));
    };
    im.onerror = () => {
      URL.revokeObjectURL(u);
      const r = new FileReader();
      r.onload = () => ok(r.result);
      r.onerror = no;
      r.readAsDataURL(f);
    };
    im.src = u;
  }); // HEIC that the browser can't open goes as it is: the server converts it
const vegDot = v => `<i class="cn-veg ${v ? 'v' : 'nv'}" title="${v ? 'Veg' : 'Non-veg'}" aria-label="${v ? 'Veg' : 'Non-veg'}"></i>`;

// ================= student =================
// A card on the campus home when the canteen is on
export async function canteenCard(slug, el) {
  try {
    const c = await H.api(`/public/${slug}/canteen`);
    if (!c.on || !el) return;
    el.innerHTML = `<a class="svc" href="#/d/${slug}/canteen"><span class="chip c3">${H.I('utensils', 22)}</span><span class="t"><b>Order from ${H.esc(c.name)}</b><span class="muted small">${c.open ? 'Open now · order ahead, collect with your token' : 'Closed right now · see the menu'}</span></span><span class="chev">${H.I('chev')}</span></a>`;
  } catch {
    /* no canteen */
  }
}

export async function studentCanteen(slug, view, id, q) {
  document.body.className = 'cn-stu'; // canteen-only sizing for kiosks, desktops and phones (style.css)
  const { app, I, esc } = H,
    cartKey = 'canteen-cart:' + slug,
    devKey = 'canteen-dev:' + slug;
  const back = (href, title) => `<div class="head"><a class="iconbtn" href="${href}" aria-label="Back">${I('back')}</a><h1>${title}</h1></div>`;
  if (view === 'o') return orderPage(slug, id, q.get('k'));
  if (view === 'mine') return minePage(slug);
  const c = await H.api(`/public/${slug}/canteen`);
  document.title = `${c.name} · ${c.campus}`;
  if (!c.on) {
    app.innerHTML = `<div class="wrap">${back(`#/d/${slug}`, esc(c.name))}<div class="card empty"><span class="et">No canteen ordering here yet</span><span>${esc(c.campus)} has not started canteen orders on ONE Desk.</span></div></div>`;
    return;
  }
  const items = new Map([...c.categories.flatMap(x => x.items.map(i => Object.assign(i, { cat: x.name }))), ...c.uncategorised].map(i => [i.id, i]));
  let cart = ls.get(cartKey, {});
  for (const k of Object.keys(cart)) if (!items.has(k) || na(items.get(k))) delete cart[k];
  const save = () => ls.set(cartKey, cart),
    count = () => Object.values(cart).reduce((s, n) => s + n, 0),
    total = () => Object.entries(cart).reduce((s, [k, n]) => s + items.get(k).price_now * n, 0);
  const mine = ls.get('canteen-mine:' + slug, []).length,
    pop = new Set(c.popular || []),
    fast = new Set(c.fast || []);
  const stepper = it =>
    na(it)
      ? '' // the "Unavailable" badge by its name says it
      : !c.open
        ? it.sold_out
          ? '<span class="cn-so">Out of stock</span>'
          : ''
        : !cart[it.id] && it.sold_out
          ? `<button type="button" class="btn cn-add cn-book" data-inc="${it.id}" title="Out of stock: book it and the canteen confirms">Book</button>`
          : cart[it.id]
            ? `<span class="cn-step"><button type="button" data-dec="${it.id}" aria-label="One less ${esc(it.name)}">−</button><b>${cart[it.id]}</b><button type="button" data-inc="${it.id}" aria-label="One more ${esc(it.name)}">+</button></span>`
            : `<button type="button" class="btn soft cn-add" data-inc="${it.id}">Add</button>`;
  const row = it =>
    `<div class="cn-item ${it.sold_out || na(it) ? 'off' : ''}" data-name="${esc((it.name + ' ' + (it.description || '')).toLowerCase())}" data-veg="${it.is_veg ? 1 : 0}" data-price="${it.price_now}" data-deal="${it.deal ? 1 : 0}" data-i="${it.sort_order ?? 0}"><div class="cn-in">${pic(it) ? `<span class="cn-mic">${thumb(it.img, 'lg')}<span class="cn-emo" aria-hidden="true">${itemEmoji(it, it.cat)}</span></span>` : `<span class="cn-emo solo" aria-hidden="true">${itemEmoji(it, it.cat)}</span>`}${vegDot(it.is_veg)}<div><b>${esc(it.name)}</b>${it.is_combo ? ' <span class="cn-combo">Combo</span>' : ''}${na(it) ? ' <span class="cn-oos">Unavailable</span>' : it.sold_out ? ' <span class="cn-oos">Out of stock</span>' : ''}${fast.has(it.id) ? ' <span class="cn-fast">🔥 Fast moving</span>' : pop.has(it.id) ? ' <span class="cn-pop">★ Popular</span>' : ''}${it.deal ? ' ' + dealBadge(it.deal) : ''}${it.is_combo ? `<div class="small">${comboLine(it, rupees)}</div>` : ''}${it.description ? `<div class="muted small">${esc(it.description)}</div>` : ''}<div class="cn-price">${priceHtml(it)}</div></div></div><div id="st-${it.id}">${stepper(it)}</div></div>`;
  const groups = [...c.categories, ...(c.uncategorised.length ? [{ id: 'x', name: c.categories.length ? 'More' : 'Menu', items: c.uncategorised }] : [])];
  const bar = () => {
    const n = count(),
      b = document.getElementById('cnbar');
    if (!b) return;
    b.hidden = !n || !c.open;
    b.innerHTML = `<a class="btn primary big" href="#/d/${slug}/canteen/cart">${I('utensils', 18)} ${n} item${n === 1 ? '' : 's'} · ${rupees(total())} <span style="margin-left:auto">View cart ${I('chev', 16)}</span></a>`;
  };
  if (view === 'cart') return cartPage();
  app.innerHTML = `<div class="wrap cn-wrap">${back(`#/d/${slug}`, esc(c.name))}
    <div class="cn-banner ${c.open ? 'on' : ''}">${I(c.open ? 'ccheck' : 'clock', 18)}<span>${stateLine(c.state)}${c.state.hours ? `<span class="cn-hrs">${I('clock', 13)} ${hoursText(c.state.hours)}</span>` : ''}${c.open && c.busy ? `<span class="cn-hrs">${c.busy} order${c.busy === 1 ? '' : 's'} in the kitchen${c.wait_min ? ` · usually ready in about ${c.wait_min} min` : ''}</span>` : ''}</span></div>
    ${timeMenuLine(c.time_menus)}
    <div id="cnlive"></div>
    ${
      c.popular?.length && c.open
        ? `<div class="cn-picks"><b>Popular this week</b><div>${c.popular
            .map(k => items.get(k))
            .filter(Boolean)
            .map(
              it =>
                `<button type="button" class="cn-pick" ${it.sold_out || na(it) ? 'disabled' : `data-inc="${it.id}"`}><b>${esc(it.name)}</b><span>${na(it) ? 'Unavailable' : it.sold_out ? 'Sold out' : rupees(it.price_now) + ' · Add'}</span></button>`,
            )
            .join('')}</div></div>`
        : ''
    }
    <div class="cn-search">${I('search', 18)}<input id="cnq" type="search" placeholder="Search the menu" aria-label="Search the menu" autocomplete="off"></div>
    <div class="cn-filters" role="group" aria-label="Filters"><button type="button" class="tab cn-fclear" id="cnfclear" hidden>✕ Clear filters</button>${[...items.values()].some(i => i.deal) ? '<button type="button" class="tab cn-offf" data-f="deal">🏷️ Offers</button>' : ''}<button type="button" class="tab" data-f="veg"><i class="cn-veg v" aria-hidden="true"></i> Veg only</button><button type="button" class="tab" data-f="cheap">Under ₹50</button><button type="button" class="tab" data-f="avail">Available now</button><button type="button" class="tab" data-f="sort">Price: low to high</button></div>
    ${mine ? `<a class="svc" href="#/d/${slug}/canteen/mine"><span class="chip c2">${I('ticket', 22)}</span><span class="t"><b>My orders</b><span class="muted small">Tokens and live status</span></span><span class="chev">${I('chev')}</span></a>` : ''}
    ${groups.length > 1 ? `<div class="tabs cn-cats">${groups.map(g => `<a class="tab" href="#" data-go="${g.id}">${esc(g.name)}</a>`).join('')}</div>` : ''}
    <p class="muted" id="cnnone" hidden ${groups.length ? '' : 'data-empty="1"'}>Nothing on the menu matches. <button type="button" class="linkbtn" id="cnfclear2">Clear filters</button></p>
    ${groups.map(g => `<section class="cn-cat" id="cat-${g.id}"><h2>${esc(g.name)} <span class="muted small">${g.items.length} item${g.items.length === 1 ? '' : 's'}</span></h2><div class="card cn-list">${g.items.map(row).join('')}</div></section>`).join('') || '<div class="card empty"><span class="et">The menu is being prepared</span><span>Please check back soon.</span></div>'}
    </div><div class="cn-bar" id="cnbar" hidden></div>`;
  app.querySelectorAll('[data-go]').forEach(
    a =>
      (a.onclick = e => {
        e.preventDefault();
        document.getElementById('cat-' + a.dataset.go)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }),
  );
  app.onclick = e => {
    const inc = e.target.closest('[data-inc]'),
      dec = e.target.closest('[data-dec]');
    if (!inc && !dec) return;
    const k = (inc || dec).dataset.inc || (inc || dec).dataset.dec;
    cart[k] = Math.max(0, Math.min(20, (cart[k] || 0) + (inc ? 1 : -1)));
    if (!cart[k]) delete cart[k];
    save();
    const st_ = document.getElementById('st-' + k);
    if (st_) st_.innerHTML = stepper(items.get(k));
    bar();
    if (inc && cart[k] === 1)
      H.toast(
        items.get(k).sold_out ? `${items.get(k).name} booked: the canteen confirms before cooking` : `${items.get(k).name} added`,
        items.get(k).sold_out ? 3000 : 1500,
      );
  };
  bar();
  // search (name and description) + filters (veg, under ₹50, available) + sort by price, all together; the choices are remembered
  const F = new Set(ls.get('canteen-filters', [])),
    qi = document.getElementById('cnq');
  const apply = () => {
    const v = qi.value.trim().toLowerCase();
    app.querySelectorAll('[data-f]').forEach(b => b.classList.toggle('on', F.has(b.dataset.f)));
    app.querySelectorAll('.cn-cat').forEach(sec => {
      let any = false;
      const list = sec.querySelector('.cn-list');
      [...list.children]
        .sort((a, b) => (F.has('sort') ? a.dataset.price - b.dataset.price : a.dataset.i - b.dataset.i || a.dataset.name.localeCompare(b.dataset.name)))
        .forEach(r => list.append(r));
      list.querySelectorAll('.cn-item').forEach(r => {
        const hit =
          (!v || r.dataset.name.includes(v)) &&
          (!F.has('veg') || r.dataset.veg === '1') &&
          (!F.has('cheap') || +r.dataset.price < 5000) &&
          (!F.has('avail') || !r.classList.contains('off')) &&
          (!F.has('deal') || r.dataset.deal === '1');
        r.hidden = !hit;
        any ||= hit;
      });
      sec.hidden = !any;
    });
    const nm = document.getElementById('cnnone');
    if (nm) nm.hidden = !!nm.dataset.empty || !!app.querySelector('.cn-cat:not([hidden])');
    document.getElementById('cnfclear').hidden = !F.size && !v;
  };
  const clearF = () => {
    F.clear();
    ls.set('canteen-filters', []);
    qi.value = '';
    apply();
  };
  // a pop-up for a live flash or end-of-day sale, once per sale on this phone
  const sale = [...items.values()].filter(i => i.deal && i.deal.kind !== 'discount' && !i.sold_out && !na(i)),
    sk = sale.length ? 'canteen-sale:' + slug + ':' + sale[0].deal.kind + sale[0].deal.until : '';
  if (sale.length && c.open && !ls.get(sk, false)) {
    ls.set(sk, true);
    const best = Math.max(...sale.map(i => i.deal.pct)),
      d = sale[0].deal,
      pop_ = document.createElement('div');
    pop_.className = 'cn-popup ' + d.kind;
    pop_.setAttribute('role', 'dialog');
    pop_.setAttribute('aria-label', 'Offer');
    pop_.innerHTML = `<button type="button" class="cn-px" aria-label="Close">${I('x', 18)}</button><b>${d.kind === 'flash' ? '⚡ Flash sale!' : '🌙 End-of-day sale!'}</b><span>Up to ${best}% off on ${sale.length} item${sale.length === 1 ? '' : 's'}${left(d.until)}</span>
      <div class="cn-pi">${sale
        .slice(0, 3)
        .map(i => `<span>${esc(i.name)} <b>${rupees(i.price_now)}</b></span>`)
        .join('')}</div><button type="button" class="btn primary" id="cnseeoff">See offers</button>`;
    document.body.append(pop_);
    const shut = () => {
      pop_.remove();
      removeEventListener('hashchange', shut);
    };
    addEventListener('hashchange', shut);
    pop_.querySelector('.cn-px').onclick = shut;
    setTimeout(shut, 15000);
    pop_.querySelector('#cnseeoff').onclick = () => {
      shut();
      F.add('deal');
      ls.set('canteen-filters', [...F]);
      apply();
      document.querySelector('.cn-filters')?.scrollIntoView({ behavior: 'smooth' });
    };
  }
  if (sale.length)
    every(
      60000,
      () => !count() && !document.getElementById('cnq')?.value && document.activeElement?.id !== 'cnq' && studentCanteen(slug, view, id, q),
      location.hash.split('?')[0],
    ); // keep countdowns fresh (not while a cart is being built)
  qi.oninput = apply;
  document.getElementById('cnfclear').onclick = clearF;
  document.getElementById('cnfclear2').onclick = clearF;
  app.querySelectorAll('[data-f]').forEach(
    b =>
      (b.onclick = () => {
        F.has(b.dataset.f) ? F.delete(b.dataset.f) : F.add(b.dataset.f);
        ls.set('canteen-filters', [...F]);
        apply();
      }),
  );
  apply();
  // a live order on this phone sits on top; the last collected one can be ordered again in one tap
  const dev0 = localStorage.getItem(devKey);
  if (dev0)
    H.api(`/public/${slug}/canteen/mine`, { method: 'POST', body: { device: dev0 } })
      .then(rows => {
        const el = document.getElementById('cnlive');
        if (!el) return;
        const live = rows.filter(o => ['placed', 'accepted', 'ready', 'out'].includes(o.status)),
          last = rows.find(o => o.status === 'collected');
        el.innerHTML =
          live
            .map(
              o =>
                `<a class="cn-livecard s-${o.status}" href="#/d/${slug}/canteen/o/${o.id}?k=${o.key}"><span class="cn-tk s-${o.status}">${o.token}</span><span><b>${esc(o.status_text)}</b><span class="muted small">${o.status === 'placed' ? (o.pay_mode === 'cash' ? `Pay ${o.total} at the counter with this token` : o.pay_status === 'claimed' ? 'Payment being checked' : `Pay ${o.total} by UPI`) : o.status === 'ready' && o.fulfil !== 'delivery' ? 'Show the token at the counter' : 'Tap to follow it live'}</span></span>${I('chev', 18)}</a>`,
            )
            .join('') +
          (last && !last.rated && !live.length
            ? `<a class="cn-livecard s-collected" href="#/d/${slug}/canteen/o/${last.id}?k=${last.key}&rate=1"><span class="cn-tk s-collected">${last.token}</span><span><b>How was your food?</b><span class="muted small">Rate ${last.items.map(i => esc(i.name)).join(', ')}</span></span>${I('chev', 18)}</a>`
            : '') +
          (last && c.open
            ? `<button type="button" class="cn-again" id="cnagain">${I('history', 18)}<span><b>Order again</b><span class="muted small">${last.items.map(i => `${i.qty}× ${esc(i.name)}`).join(', ')}</span></span></button>`
            : '');
        const ag = document.getElementById('cnagain');
        if (ag)
          ag.onclick = () => {
            let n = 0;
            for (const i of last.items) {
              const it = items.get(i.id);
              if (it && !it.sold_out && !na(it)) {
                cart[i.id] = Math.min(20, (cart[i.id] || 0) + i.qty);
                n++;
              }
            }
            save();
            if (!n) return H.toast('Those items are not available right now');
            location.hash = `#/d/${slug}/canteen/cart`;
          };
      })
      .catch(() => {});

  function cartPage() {
    app.onclick = null;
    if (!count() || !c.open) {
      if (!c.open) H.toast(`${c.name} is closed right now`);
      location.replace(`#/d/${slug}/canteen`);
      return;
    }
    if (!c.pay.upi) {
      // online orders are paid by UPI and this canteen has no UPI yet: buying is at the counter only
      app.innerHTML = `<div class="wrap">${back(`#/d/${slug}/canteen`, 'Your order')}<div class="card"><b>Order at the canteen counter</b><p class="muted">Online orders are paid by UPI, and ${esc(c.name)} hasn't set up UPI yet. Show this menu at the counter and pay there (cash or UPI).</p><a class="btn primary" href="#/d/${slug}/canteen">${I('back', 16)} Back to the menu</a></div></div>`;
      return;
    }
    const who = ls.get('canteen-who', {}),
      dev = localStorage.getItem(devKey),
      ad = who.addr || {};
    app.innerHTML = `<div class="wrap">${back(`#/d/${slug}/canteen`, 'Your order')}
      <div class="card cn-list">${Object.entries(cart)
        .map(([k, n]) => {
          const it = items.get(k);
          return `<div class="cn-item"><div class="cn-in">${vegDot(it.is_veg)}<div><b>${esc(it.name)}</b>${it.sold_out ? ' <span class="cn-oos">Out of stock · booked</span>' : ''}<div class="muted small">${n} × ${priceHtml(it)}${it.deal ? ' ' + dealBadge(it.deal) : ''}</div></div></div><b>${rupees(n * it.price_now)}</b></div>`;
        })
        .join('')}
        ${Object.keys(cart).some(k => items.get(k).sold_out) ? '<div class="cn-note">Some items are out of stock right now. You can still book them: the canteen confirms they can make them before cooking, or rejects with a reason (any payment is refunded at the counter).</div>' : ''}
        <div class="cn-item" id="feerow" hidden><span>Delivery</span><b>${rupees(c.pay.delivery_fee_paise)}</b></div>
        <div class="cn-item cn-tot"><b>Total</b><b id="cntot">${rupees(total())}</b></div>
        <div class="cn-cartacts"><a class="btn soft" href="#/d/${slug}/canteen">${I('plus', 16)} Add more</a><button type="button" class="btn" id="cnclear">${I('x', 16)} Clear cart</button></div></div>
      <form id="cnf" class="card">
        ${
          c.pay.delivery
            ? `<b>How do you want it?</b><div class="cn-opts"><label class="cn-opt"><input type="radio" name="fulfil" value="pickup" ${who.fulfil !== 'delivery' ? 'checked' : ''}><span>${I('utensils', 18)}<b>Pickup</b><small>Collect at the counter</small></span></label>
          <label class="cn-opt"><input type="radio" name="fulfil" value="delivery" ${who.fulfil === 'delivery' ? 'checked' : ''}><span>${I('pin', 18)}<b>Deliver to me</b><small>${c.pay.delivery_fee_paise ? rupees(c.pay.delivery_fee_paise) + ' delivery' : 'Free delivery'}</small></span></label></div>
          <div id="dbox" class="cn-addr" hidden><b>Delivery address</b>${c.pay.delivery_note ? `<div class="muted small">${esc(c.pay.delivery_note)}</div>` : ''}
            <label>Block / building</label>${c.pay.blocks.length ? `<select name="a_block"><option value="">Pick your block</option>${c.pay.blocks.map(x => `<option ${ad.block === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>` : `<input name="a_block" maxlength="60" value="${esc(ad.block || '')}" placeholder="e.g. Boys hostel B, Main block">`}
            <div class="cn-hgrid2"><div><label>Floor</label><select name="a_floor"><option value="">—</option>${c.pay.floors.map(x => `<option ${ad.floor === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div>
            <div><label>Room / class no.</label><input name="a_room" maxlength="40" value="${esc(ad.room || '')}" placeholder="e.g. 214"></div></div>
            <label>Landmark <span class="muted small">(optional)</span></label><input name="a_landmark" maxlength="80" value="${esc(ad.landmark || '')}" placeholder="e.g. next to the lift, Lab 3"></div>`
            : ''
        }
        <b style="display:block;margin-top:12px">How will you pay?</b><div class="cn-opts"><label class="cn-opt"><input type="radio" name="pay_mode" value="upi" checked><span>${I('phone', 18)}<b>UPI</b><small>GPay, PhonePe, Paytm…</small></span></label></div>
        <div class="muted small" id="paynote"></div>
        <label>Your name</label><input name="name" required maxlength="80" value="${esc(who.name || '')}" autocomplete="name">
        <label>Phone <span class="muted small" id="phopt">(optional)</span></label><input name="phone" type="tel" maxlength="20" value="${esc(who.phone || '')}" autocomplete="tel">
        <label>Note for the canteen <span class="muted small">(optional)</span></label><input name="note" maxlength="200" placeholder="e.g. less spicy">
        <div id="vbox"></div><div class="err" id="cnerr"></div>
        <button class="btn primary big" id="cnplace">${I('check', 18)} Place order</button></form></div>`;
    document.getElementById('cnclear').onclick = () => {
      if (!confirm('Remove everything from your cart?')) return;
      cart = {};
      save();
      H.toast('Cart cleared');
      location.replace(`#/d/${slug}/canteen`);
    };
    const f = document.getElementById('cnf'),
      err = document.getElementById('cnerr'),
      vbox = document.getElementById('vbox');
    const sync = () => {
      const del = f.fulfil && f.fulfil.value === 'delivery';
      const db = document.getElementById('dbox');
      if (db) db.hidden = !del;
      if (f.a_block) {
        f.a_block.required = del;
        f.a_room.required = del;
      }
      f.phone.required = del;
      document.getElementById('phopt').textContent = del ? '(for the delivery person)' : '(optional)';
      document.getElementById('feerow').hidden = !del;
      document.getElementById('cntot').textContent = rupees(total() + (del ? c.pay.delivery_fee_paise : 0));
      // online orders are paid by UPI; cash is only for buying at the canteen counter
      document.getElementById('paynote').textContent =
        `After placing the order you pay with your UPI app${c.pay.pay_window_min ? ` (within ${c.pay.pay_window_min} min)` : ''} and enter the reference number. The canteen checks it, then starts cooking. To pay cash, buy at the canteen counter.`;
    };
    f.onchange = sync;
    sync();
    let verified = false;
    const verifyUI = () => {
      vbox.innerHTML = `<div class="cn-otp"><b>Verify your email</b><div class="muted small">Only for your first order on this phone. We send a 6-digit code; the canteen emails you when your food is ready.</div>
        <label>Email</label><div class="row"><input name="email" type="email" required maxlength="120" value="${esc(who.email || '')}" autocomplete="email" style="flex:1"><button type="button" class="btn soft" id="sendc">Send code</button></div>
        <div id="cbox" hidden><label>Code from the email</label><input name="code" inputmode="numeric" maxlength="6" pattern="\\d{6}" autocomplete="one-time-code" placeholder="6 digits"></div></div>`;
      document.getElementById('sendc').onclick = async () => {
        err.textContent = '';
        const email = f.email.value.trim();
        try {
          const r = await H.api(`/public/${slug}/canteen/otp`, { method: 'POST', body: { email } });
          document.getElementById('cbox').hidden = false;
          f.code.focus();
          H.toast(`Code sent to ${email}. It works for ${r.minutes} minutes.`);
          document.getElementById('sendc').textContent = 'Send again';
        } catch (e) {
          err.textContent = e.message;
        }
      };
    };
    if (dev)
      H.api(`/public/${slug}/canteen/device`, { method: 'POST', body: { device: dev } })
        .then(r => {
          verified = r.ok;
          if (!r.ok) {
            localStorage.removeItem(devKey);
            verifyUI();
          } else vbox.innerHTML = `<p class="muted small">${I('ccheck', 14)} Verified as ${esc(r.email)}</p>`;
        })
        .catch(verifyUI);
    else verifyUI();
    f.onsubmit = async e => {
      e.preventDefault();
      err.textContent = '';
      const btn = document.getElementById('cnplace');
      btn.disabled = true;
      try {
        if (!verified) {
          if (!f.code || f.code.closest('[hidden]')) throw new Error('Tap “Send code” and enter the code from your email');
          const r = await H.api(`/public/${slug}/canteen/verify`, { method: 'POST', body: { email: f.email.value.trim(), code: f.code.value.trim() } });
          localStorage.setItem(devKey, r.device);
          verified = true;
          ls.set('canteen-who', { ...ls.get('canteen-who', {}), email: r.email });
        }
        const fulfil = f.fulfil?.value || 'pickup',
          pay_mode = 'upi';
        const addr =
          fulfil === 'delivery'
            ? {
                block: f.a_block.value.trim(),
                floor: f.a_floor.value,
                room: f.a_room.value.trim(),
                landmark: f.a_landmark.value.trim(),
                other: !c.pay.blocks.length,
              }
            : undefined;
        ls.set('canteen-who', {
          ...ls.get('canteen-who', {}),
          name: f.name.value.trim(),
          phone: f.phone.value.trim(),
          fulfil,
          pay_mode,
          ...(addr ? { addr } : {}),
        });
        const o = await H.api(`/public/${slug}/canteen/orders`, {
          method: 'POST',
          body: {
            device: localStorage.getItem(devKey),
            name: f.name.value,
            phone: f.phone.value,
            note: f.note.value,
            fulfil,
            pay_mode,
            addr,
            expect_paise: total() + (fulfil === 'delivery' ? c.pay.delivery_fee_paise : 0),
            items: Object.entries(cart).map(([id, qty]) => ({ id, qty })),
          },
        });
        cart = {};
        save();
        ls.set('canteen-mine:' + slug, [{ id: o.id, key: o.key }, ...ls.get('canteen-mine:' + slug, [])].slice(0, 20));
        location.hash = `#/d/${slug}/canteen/o/${o.id}?k=${o.key}&new=1`;
      } catch (e2) {
        err.textContent = e2.message;
        if (e2.code === 'PRICE_CHANGED') {
          H.toast(e2.message, 7000);
          setTimeout(() => studentCanteen(slug, 'cart', id, q), 1500);
          return;
        }
        if (e2.code === 'VERIFY') {
          localStorage.removeItem(devKey);
          verified = false;
          verifyUI();
        }
        btn.disabled = false;
      }
    };
  }
}

// The live receipt: drawn from the server every few seconds, with today's colour and word (staff see the same),
// this order's check code, a ticking clock and a moving band. A screenshot or an old copy freezes and shows "not live".
let rcTick = null,
  rcLast = 0;
const liveReceipt = o => `<div class="card cn-rc s-${o.status}" style="--ck:${o.check.hex}" aria-live="polite">
  <div class="cn-rcband"><span>${pesc(o.check.color)}</span><b>${pesc(o.canteen)}</b><span>${pesc(o.check.day.split('-').reverse().join('/'))}</span></div>
  <div class="cn-rcbody"><div class="cn-rcrow"><span>Receipt · today's colour ${pesc(o.check.color)}</span><span class="cn-rclive" id="rclive">● LIVE</span></div>
    <div class="cn-rcbig"><div><small>Token</small><b>${o.token}</b></div><div><small>Check code</small><b class="mono">${o.check.code}</b></div><div><small>Bill no.</small><b>${o.bill_no ?? '—'}</b></div></div>
    <div class="cn-rcclock" id="rcclock"></div>
    <div class="cn-rcitems">${o.items.map(i => `<div><span>${i.qty} × ${pesc(i.name)}</span><b>${rupees(i.qty * i.price_paise)}</b></div>`).join('')}${o.delivery_fee_paise ? `<div><span>Delivery</span><b>${rupees(o.delivery_fee_paise)}</b></div>` : ''}
      <div class="t"><span>Paid · ${o.pay_mode === 'upi' ? 'UPI' : 'Cash'}</span><b>${o.total}</b></div></div>
    <div class="muted small" id="rcseen"></div>${o.status === 'collected' ? `<div class="cn-rcstamp">${o.fulfil === 'delivery' ? 'DELIVERED' : 'COLLECTED'}</div>` : ''}</div>
  <div class="muted small cn-rchelp">Show this live screen at the counter. Staff check today's colour and the check code. Screenshots don't work: the clock stops and it says not live.</div></div>`;
const rcStart = () => {
  clearInterval(rcTick);
  rcTick = setInterval(() => {
    const c = document.getElementById('rcclock'),
      l = document.getElementById('rclive'),
      seen = document.getElementById('rcseen');
    if (!c) return clearInterval(rcTick);
    c.textContent = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    const age = Math.round((Date.now() - rcLast) / 1000),
      stale = age > 25 || !navigator.onLine;
    l.textContent = stale ? '● NOT LIVE' : '● LIVE';
    l.classList.toggle('off', stale);
    seen.textContent = stale
      ? 'Not checked with the canteen just now: connect to the internet and reload.'
      : `Checked with the canteen ${age <= 1 ? 'just now' : age + ' s ago'}`;
  }, 1000);
};
async function orderPage(slug, id, key) {
  const { app, I, esc } = H,
    hash = location.hash.split('?')[0];
  let prev = null;
  // UPI: what the student typed or pasted survives the page refreshing, and leaving for the UPI app and coming back
  let utrDraft = (() => {
    try {
      return sessionStorage.getItem('cn-utr:' + id) || '';
    } catch {
      return '';
    }
  })();
  const upiBack = () => {
    try {
      const t = +sessionStorage.getItem('cn-upi-go:' + id);
      return !!t && Date.now() - t < 30 * 6e4;
    } catch {
      return false;
    }
  };
  // feedback once the food is collected / delivered: 1-5 stars for each item taken, an optional comment each, a note for the canteen
  let rateEdit = false;
  const stars = {};
  const rateBox = o => {
    if (o.status !== 'collected' || (!o.can_rate && !o.rated)) return '';
    const mine = Object.fromEntries((o.ratings || []).map(r => [r.item_id, r]));
    if (o.rated && !rateEdit)
      return `<div class="card cn-rate done" id="cnrate"><b>${I('ccheck', 18)} Thanks for your feedback!</b>
      ${o.items.map(it => (mine[it.id] ? `<div class="cn-item"><span>${esc(it.name)}${mine[it.id].comment ? `<span class="muted small" style="display:block">“${esc(mine[it.id].comment)}”</span>` : ''}</span><span class="cn-stars ro" aria-label="${mine[it.id].stars} of 5 stars">${'★'.repeat(mine[it.id].stars)}<i>${'★'.repeat(5 - mine[it.id].stars)}</i></span></div>` : '')).join('')}
      ${o.feedback_note ? `<p class="muted small">Your note: ${esc(o.feedback_note)}</p>` : ''}${o.can_rate ? '<button type="button" class="btn soft" id="cnrateedit">Change my feedback</button>' : ''}</div>`;
    for (const it of o.items) if (stars[it.id] == null && mine[it.id]) stars[it.id] = mine[it.id].stars;
    return `<form class="card cn-rate" id="cnrate"><b>How was your food?</b><p class="muted small">Rate each item you took. It helps the canteen know what to keep and what to fix.</p>
      ${o.items
        .map(
          it => `<div class="cn-rit"><div class="cn-in">${thumb(it.img, 'sm')}<b>${esc(it.name)}</b></div>
        <div class="cn-stars" role="radiogroup" aria-label="Stars for ${esc(it.name)}">${[1, 2, 3, 4, 5].map(n => `<button type="button" role="radio" aria-checked="${stars[it.id] === n}" aria-label="${n} star${n === 1 ? '' : 's'}" data-star="${n}" data-it="${it.id}" class="${(stars[it.id] || 0) >= n ? 'on' : ''}">★</button>`).join('')}</div>
        <input name="c_${it.id}" maxlength="300" placeholder="Add a comment on ${esc(it.name)}" value="${esc(mine[it.id]?.comment || '')}" autocomplete="off"></div>`,
        )
        .join('')}
      <label>Anything else for the canteen?</label><input name="note" maxlength="500" value="${esc(o.feedback_note || '')}" placeholder="e.g. great taste, a bit cold" autocomplete="off">
      <div class="err" id="cnrerr"></div><button class="btn primary big">${I('check', 18)} Send feedback</button></form>`;
  };
  const wireRate = o => {
    const f = document.getElementById('cnrate'),
      ed = document.getElementById('cnrateedit');
    if (ed)
      ed.onclick = () => {
        rateEdit = true;
        draw();
      };
    if (!f || f.tagName !== 'FORM') return;
    f.querySelectorAll('[data-star]').forEach(
      b =>
        (b.onclick = () => {
          const k = b.dataset.it,
            n = +b.dataset.star;
          stars[k] = n;
          f.querySelectorAll(`[data-it="${k}"]`).forEach(x => {
            x.classList.toggle('on', +x.dataset.star <= n);
            x.setAttribute('aria-checked', String(+x.dataset.star === n));
          });
        }),
    );
    f.onsubmit = async e => {
      e.preventDefault();
      const err = document.getElementById('cnrerr'),
        btn = f.querySelector('button.primary');
      err.textContent = '';
      const items = o.items.filter(it => stars[it.id]).map(it => ({ id: it.id, stars: stars[it.id], comment: f['c_' + it.id]?.value || '' }));
      if (!items.length) {
        err.textContent = 'Tap the stars for at least one item';
        return;
      }
      btn.disabled = true;
      try {
        await H.api(`/public/${slug}/canteen/orders/${id}/feedback`, { method: 'POST', body: { k: key, items, note: f.note.value } });
        rateEdit = false;
        H.toast('Thanks for your feedback!');
        await draw();
      } catch (er) {
        err.textContent = er.message;
        btn.disabled = false;
      }
    };
  };
  const draw = async () => {
    if (document.getElementById('cnrate')?.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return; // keep a comment being typed
    if (document.activeElement?.id === 'cnutr' || document.getElementById('cnutr')?.value || document.querySelector('.cn-qrpay[open]')) return; // keep a typed reference and an open UPI QR
    let o;
    try {
      o = await H.api(`/public/${slug}/canteen/orders/${id}?k=${encodeURIComponent(key || '')}`);
      rcLast = Date.now();
    } catch (e) {
      app.innerHTML = `<div class="wrap"><h1>Order not found</h1><p class="muted">${esc(e.message)}</p><a href="#/d/${slug}/canteen">Back to the menu</a></div>`;
      return clearInterval(timer);
    }
    const del = o.fulfil === 'delivery',
      steps = [
        ['placed', o.status === 'placed' ? 'Payment' : 'Paid'],
        ['accepted', 'Preparing'],
        del ? ['out', 'On the way'] : ['ready', 'Ready'],
        ['collected', del ? 'Delivered' : 'Collected'],
      ];
    const rank = { placed: 0, accepted: 1, ready: del ? 1.5 : 2, out: 2, collected: 3 }[o.status] ?? -1,
      end = ['rejected', 'cancelled'].includes(o.status);
    const mins = o.pay_by ? Math.max(0, Math.ceil((Date.parse(o.pay_by) - Date.now()) / 6e4)) : null;
    const payBox =
      o.status !== 'placed'
        ? ''
        : o.pay_mode === 'cash'
          ? `<div class="card cn-pay"><b>${I('cash', 18)} Pay ${o.total} at the counter</b><p>Show token <b>${o.token}</b> and pay in cash. Your order goes to the kitchen as soon as you have paid.</p>${mins != null ? `<p class="muted small">Please pay within ${mins} min, or the order is cancelled.</p>` : ''}</div>`
          : o.pay_status === 'claimed'
            ? `<div class="card cn-pay ok"><b>${I('ccheck', 18)} Payment sent</b><p>The canteen is checking UPI reference <b>${esc(o.upi_ref)}</b>. Your order goes to the kitchen once it is confirmed.</p></div>`
            : (() => {
                const q = o.upi ? o.upi.link.split('?')[1] : '',
                  back = upiBack(),
                  apps = o.upi
                    ? [
                        ['Any UPI app', `upi://pay?${q}`, 'upi'],
                        ['Google Pay', `${IOS ? 'gpay' : 'tez'}://upi/pay?${q}`, 'gpay'],
                        ['PhonePe', `phonepe://pay?${q}`, 'phonepe'],
                        ['Paytm', `paytmmp://pay?${q}`, 'paytm'],
                      ].filter(a => !(IOS && a[2] === 'upi'))
                    : [];
                return `<div class="card cn-pay"><b>${I('cash', 18)} Pay ${o.total} with UPI</b>
            ${
              o.upi
                ? (PHONE
                    ? `<p class="muted small">Tap your UPI app: it opens with the canteen and ${o.total} filled in. Pay, then come back here.</p><div class="cn-upiapps">${apps.map(([l, h, k]) => `<a class="btn ${k === 'upi' || (IOS && k === 'gpay') ? 'primary' : 'soft'}" href="${esc(h)}" data-upiapp="${k}">${esc(l)}</a>`).join('')}</div>
            <details class="cn-qrpay"><summary>Paying from another phone? Show the UPI QR</summary>`
                    : '<p class="muted small">Scan this with the UPI app on your phone: the canteen and the amount fill in by themselves.</p><div class="cn-qrpay">') +
                  `<img src="/api/public/${slug}/canteen/orders/${id}/upi.svg?k=${encodeURIComponent(key)}" alt="UPI QR code for ${o.total}" width="200" height="200"><div class="muted small">UPI ID: ${esc(o.upi.id)}</div>${PHONE ? '</details>' : '</div>'}`
                : ''
            }
            <form id="cnutrf" class="${back ? 'back' : ''}">${back ? `<div class="cn-upiback">${I('ccheck', 16)} <span><b>Paid?</b> In your UPI app, open this payment and copy its <b>UTR / UPI Ref. No.</b> (12 digits), then tap Paste.</span></div>` : ''}
              <label for="cnutr">After paying, enter the UPI reference number (UTR)</label><div class="row cn-utrrow"><input id="cnutr" inputmode="text" maxlength="200" placeholder="e.g. 412345678901" autocomplete="off" value="${esc(utrDraft)}" required>${navigator.clipboard?.readText ? '<button type="button" class="btn soft" id="cnutrp">Paste</button>' : ''}<button class="btn primary">Send</button></div>
            <div class="muted small">You can paste the whole payment message: the 12-digit UTR is picked out of it. The order goes to the kitchen once the canteen sees your payment.</div><div class="err" id="cnutre"></div></form>
            ${mins != null ? `<p class="muted small">Please pay within ${mins} min, or the order is cancelled.</p>` : ''}</div>`;
              })();
    const msg = {
      accepted: 'Paid. Your food is being prepared; this page refreshes by itself.',
      ready: del ? 'Packed and waiting for the delivery person.' : 'Show this token at the counter to collect.',
      out: `On its way to ${esc(o.deliver_to || '')}.`,
      collected: del ? 'Delivered. Enjoy your food!' : 'Collected. Enjoy your food!',
    }[o.status];
    app.innerHTML = `<div class="wrap"><div class="head"><a class="iconbtn" href="#/d/${slug}/canteen" aria-label="Back">${I('back')}</a><h1>Your order</h1></div><p class="muted small">${esc(o.canteen)} · ${del ? `Delivery to ${esc(o.deliver_to)}` : 'Pickup at the counter'} · ${o.pay_mode === 'upi' ? 'UPI' : 'Cash'}</p>
      <div class="card cn-token s-${o.status}"><span class="muted small">Token</span><b>${o.token}</b><span class="cn-stat">${esc(o.status_text)}</span>${msg ? `<p>${msg}</p>` : ''}
        ${o.status === 'accepted' ? `<p class="cn-eta">${o.ahead ? `${o.ahead} order${o.ahead === 1 ? '' : 's'} ahead of you` : 'You are next'}${o.wait_min ? ` · usually about ${o.wait_min} min` : ''}</p>` : ''}
        ${end && o.reject_reason ? `<p class="err">${o.status === 'cancelled' ? '' : 'Reason: '}${esc(o.reject_reason)}</p>` : ''}${o.status === 'rejected' && ['paid', 'claimed'].includes(o.pay_status) ? '<p>If you paid, collect your refund at the counter with this token.</p>' : ''}</div>
      ${payBox}${o.check ? liveReceipt(o) : ''}
      ${end ? '' : `<ol class="cn-steps">${steps.map(([, l], i) => `<li class="${i < rank ? 'done' : i === Math.floor(rank) || (o.status === 'placed' && i === 0) ? 'now' : ''}"><i></i>${l}</li>`).join('')}</ol>`}
      <div class="card cn-list">${o.items.map(it => `<div class="cn-item"><span class="cn-in">${thumb(it.img, 'sm')}<span>${it.qty} × ${esc(it.name)}</span></span><b>${rupees(it.qty * it.price_paise)}</b></div>`).join('')}
        ${o.delivery_fee_paise ? `<div class="cn-item"><span>Delivery</span><b>${rupees(o.delivery_fee_paise)}</b></div>` : ''}
        <div class="cn-item cn-tot"><b>Total${o.pay_status === 'paid' ? ' · paid' : ''}</b><b>${o.total}</b></div>${o.note ? `<div class="muted small" style="padding-top:8px">Note: ${esc(o.note)}</div>` : ''}</div>
      ${o.status === 'placed' && o.pay_status === 'unpaid' ? '<p><button class="btn danger" id="cncancel">Cancel order</button></p>' : ''}
      ${rateBox(o)}
      <p><a class="btn" href="#/d/${slug}/canteen">${I('utensils', 18)} Back to the menu</a></p></div>`;
    if (o.check) rcStart();
    wireRate(o);
    const cb = document.getElementById('cncancel');
    if (cb)
      cb.onclick = async () => {
        if (!confirm('Cancel this order?')) return;
        try {
          await H.api(`/public/${slug}/canteen/orders/${id}/cancel`, { method: 'POST', body: { k: key } });
          H.toast('Order cancelled');
          draw();
        } catch (e) {
          H.toast(e.message);
          draw();
        }
      };
    const uf = document.getElementById('cnutrf');
    if (uf) {
      const inp = document.getElementById('cnutr'),
        keep = v => {
          utrDraft = v;
          try {
            sessionStorage.setItem('cn-utr:' + id, v);
          } catch {
            /* private mode */
          }
        };
      const fill = t => {
        const u = utrOf(t);
        if (u) {
          inp.value = u;
          keep(u);
          document.getElementById('cnutre').textContent = '';
          utrCheck();
          return true;
        }
        return false;
      };
      // a UTR already used on another order (any campus) is said while it is typed, and Send waits until it is changed
      let utrT = 0;
      const utrCheck = () => {
        clearTimeout(utrT);
        const v = utrOf(inp.value) || inp.value.trim(),
          send = uf.querySelector('button.primary'),
          er = document.getElementById('cnutre');
        if (!/^[A-Za-z0-9]{6,30}$/.test(v)) {
          send.disabled = false;
          if (er.dataset.utr) {
            er.textContent = '';
            delete er.dataset.utr;
          }
          return;
        }
        utrT = setTimeout(async () => {
          try {
            const r = await H.api(`/public/${slug}/canteen/orders/${id}/utr-check?k=${encodeURIComponent(key || '')}&ref=${encodeURIComponent(v)}`);
            if ((utrOf(inp.value) || inp.value.trim()) !== v) return;
            send.disabled = r.taken;
            er.textContent = r.taken ? 'This UTR is already used on another order. Check the 12-digit UTR / UPI Ref. No. of YOUR payment in your UPI app.' : '';
            if (r.taken) er.dataset.utr = '1';
            else delete er.dataset.utr;
          } catch {
            /* checked again on Send */
          }
        }, 350);
      };
      inp.oninput = () => {
        keep(inp.value);
        utrCheck();
      };
      if (inp.value) utrCheck();
      inp.onpaste = e => {
        const t = e.clipboardData?.getData('text') || '';
        if (utrOf(t) && utrOf(t) !== t.trim()) {
          e.preventDefault();
          fill(t);
        }
      }; // a whole payment message: just its UTR
      const pb = document.getElementById('cnutrp');
      if (pb)
        pb.onclick = async () => {
          try {
            const t = await navigator.clipboard.readText();
            if (!fill(t)) document.getElementById('cnutre').textContent = 'No UTR in what you copied. Copy the 12-digit UTR / UPI Ref. No. from your UPI app.';
          } catch {
            inp.focus();
            document.getElementById('cnutre').textContent = 'Long-press the box and choose Paste.';
          }
        };
      document.querySelectorAll('[data-upiapp]').forEach(
        a =>
          (a.onclick = () => {
            try {
              sessionStorage.setItem('cn-upi-go:' + id, String(Date.now()));
            } catch {
              /* private mode */
            }
          }),
      );
    }
    if (uf)
      uf.onsubmit = async e => {
        e.preventDefault();
        const inp = document.getElementById('cnutr'),
          v = utrOf(inp.value) || inp.value.trim();
        inp.blur();
        try {
          await H.api(`/public/${slug}/canteen/orders/${id}/upi-ref`, { method: 'POST', body: { k: key, ref: v } });
          try {
            sessionStorage.removeItem('cn-utr:' + id);
            sessionStorage.removeItem('cn-upi-go:' + id);
          } catch {
            /* private mode */
          }
          H.toast('Thanks! The canteen will check your payment.');
          draw();
        } catch (er) {
          document.getElementById('cnutre').textContent = er.message;
        }
      };
    const done = del ? 'out' : 'ready';
    if (o.status === done && prev && prev !== done) {
      chime();
      H.toast(del ? `Your order ${o.token} is on its way!` : `Your order ${o.token} is ready!`, 6000);
    }
    if (o.status === 'accepted' && prev === 'placed') H.toast('Payment confirmed. Your order is in the kitchen.', 5000);
    document.title =
      o.status === 'ready' && !del ? `✅ ${o.token} ready · ${o.canteen}` : o.status === 'out' ? `🛵 ${o.token} on its way` : `${o.token} · ${o.canteen}`;
    prev = o.status;
    if (['collected', 'rejected', 'cancelled'].includes(o.status)) clearInterval(timer);
    return o;
  };
  const o = await draw();
  if (o && new URLSearchParams(location.hash.split('?')[1]).get('new')) H.toast(`Order placed. Your token is ${o.token}.`);
  if (o && new URLSearchParams(location.hash.split('?')[1]).get('rate')) document.getElementById('cnrate')?.scrollIntoView({ block: 'start' }); // from the "Rate my food" email
  if (o && !['collected', 'rejected', 'cancelled'].includes(o.status)) every(8000, () => document.activeElement?.id !== 'cnutr' && draw(), hash); // never while the UTR is being typed
  // back from the UPI app: show the page fresh, with the "Paid? paste the UTR" help
  const onBack = () => {
    if (document.visibilityState === 'visible' && location.hash.split('?')[0] === hash && upiBack())
      draw().then(() => document.getElementById('cnutrf')?.scrollIntoView({ block: 'center' }));
  };
  document.removeEventListener('visibilitychange', upiVis);
  upiVis = onBack;
  document.addEventListener('visibilitychange', upiVis);
}
let upiVis = () => {};
// the UTR in what a student pastes: the 12-digit UPI reference, else a 6–30 letter/digit reference; whole messages from UPI apps work too
export const utrOf = t => {
  const s = String(t || '').trim(),
    m = s.match(/(?:^|\D)(\d{12})(?!\d)/);
  if (m) return m[1];
  const c = s.replace(/\s/g, '');
  return /^[A-Za-z0-9]{6,30}$/.test(c) ? c : '';
};
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
  PHONE = IOS || /Android|Mobile/.test(navigator.userAgent);

async function minePage(slug) {
  const { app, I, esc } = H,
    hash = location.hash.split('?')[0];
  const draw = async () => {
    const rows = await H.api(`/public/${slug}/canteen/mine`, { method: 'POST', body: { device: localStorage.getItem('canteen-dev:' + slug) } }).catch(() => []);
    app.innerHTML = `<div class="wrap"><div class="head"><a class="iconbtn" href="#/d/${slug}/canteen" aria-label="Back">${I('back')}</a><h1>My orders</h1></div>
      ${
        rows
          .map(
            o =>
              `<a class="svc" href="#/d/${slug}/canteen/o/${o.id}?k=${o.key}"><span class="cn-tk s-${o.status}">${o.token}</span><span class="t"><b>${esc(o.status_text)}</b><span class="muted small">${o.items.map(i => `${i.qty}× ${esc(i.name)}`).join(', ')} · ${o.total}</span>${o.status === 'collected' && !o.rated ? '<span class="cn-ratehint">★ Rate your food</span>' : ''}</span><span class="chev">${I('chev')}</span></a>`,
          )
          .join('') || '<div class="card empty"><span class="et">No recent orders on this phone</span></div>'
      }</div>`;
  };
  await draw();
  every(15000, draw, hash);
}

// ================= canteen desk =================
let stateFor = null;
export async function canteenPage(main) {
  document.body.classList.add('cn-page'); // canteen-only sizing (style.css); the shell resets body classes on the next page
  clearInterval(timer); // a poller from another campus or screen stops here
  const tid = localStorage.getItem('tid') || '';
  if (stateFor !== tid) {
    stateFor = tid;
    posCart = {};
    posLast = null;
    kotSeen = null;
    S_find = '';
    openDone = false;
    posCat = 'all';
    invQ = '';
    invCat = '';
    invLow = false;
  }
  const { I, esc, api, toast, dlg } = H,
    acc = await api('/canteen/access');
  const can = acc.can || {},
    anyCan = pre => Object.keys(can).some(k => k.startsWith(pre) && can[k]),
    want = sessionStorage.getItem('canteen-go');
  sessionStorage.removeItem('canteen-go'); // #/c/inventory lands on the Inventory tab
  const allTabs = [
    can.pos && ['counter', 'Counter (POS)'],
    can.orders && ['orders', 'Orders'],
    can.kitchen && ['kitchen', 'Kitchen (KOT)'],
    anyCan('inv_') && ['inventory', 'Inventory'],
    (anyCan('menu_') || anyCan('settings_')) && ['menu', 'Menu'],
    can.reports && ['report', 'Reports'],
    can.settings_print && ['printers', 'Printers'],
    acc.setup && ['setup', 'Set up'],
  ].filter(Boolean);
  // several roles (read from what the person can do): a switcher, and each role shows only its own tabs. Admins and managers keep every tab.
  const ROLE = {
    counter: ['Counter', ['counter', 'orders']],
    kitchen: ['Kitchen', ['kitchen']],
    inventory: ['Inventory', ['inventory']],
    owner: ['Owner / reports', ['report']],
    manager: ['Menu & settings', ['menu', 'printers']],
  };
  const myRoles = acc.job && acc.job !== 'manager' && !(acc.also || []).includes('manager') ? (acc.roles || []).filter(r => ROLE[r]) : [];
  const roleTabs = Object.fromEntries(myRoles.map(r => [r, allTabs.filter(t => ROLE[r][1].includes(t[0]))]));
  const spare = allTabs.filter(t => !myRoles.some(r => roleTabs[r].includes(t))),
    home = myRoles.find(r => r === 'manager') || myRoles.find(r => r === 'owner') || myRoles[0]; // never hide a screen: one no role covers goes with Menu & settings (or Owner, or the first role)
  if (home) roleTabs[home].push(...spare);
  const roleKey = 'canteen-role:' + tid,
    jobRole = { counter: 'counter', kitchen: 'kitchen', inventory: 'inventory', owner: 'owner' }[acc.job];
  let role =
    myRoles.length > 1
      ? [want && myRoles.find(r => roleTabs[r].some(t => t[0] === want)), ls.get(roleKey, null), jobRole].find(
          r => r && myRoles.includes(r) && roleTabs[r].length,
        ) || myRoles.find(r => roleTabs[r].length)
      : null;
  const tabKey = 'canteen-tab' + (role ? '-role-' + role : acc.job && acc.job !== 'manager' ? '-' + acc.job : ''),
    first = { counter: 'counter', owner: 'report', inventory: 'inventory', kitchen: 'kitchen' }[acc.job] || 'orders';
  const st = want || ls.get(tabKey, first),
    hash = '#/c/canteen';
  let tabs = role ? roleTabs[role] : allTabs;
  let tab = tabs.some(t => t[0] === st) ? st : tabs[0]?.[0];
  if (!tab) {
    main.innerHTML =
      '<div class="card empty"><span class="et">Canteen is not set up for you</span><span>The super admin switches the canteen on and gives each person their canteen job and features.</span></div>';
    return;
  }
  // UPI at the counter: a QR for the exact amount on this screen, then the cashier checks the canteen's UPI app and confirms.
  // ref0 = the UTR the student already sent (shown so it can be matched); the UTR box is optional. Resolves { ref } or null.
  const upiCheck = (amount, upiId, ref0 = '', orderId = '') =>
    new Promise(done => {
      const d = document.createElement('dialog');
      d.className = 'cn-upid';
      d.innerHTML = `<form method="dialog"><h3>UPI payment · ${rupees(amount)}</h3>${
        upiId
          ? `<p class="muted small">Turn the screen to the customer. They scan with any UPI app and pay <b>${rupees(amount)}</b> to ${esc(upiId)}.</p>
      <img alt="UPI QR for ${rupees(amount)}" width="240" height="240" class="cn-upiqr" id="upiimg">`
          : ''
      }
      ${ref0 ? `<div class="cn-warn" style="display:block">The student sent UTR <b class="mono">${esc(ref0)}</b>. Find a payment of <b>${rupees(amount)}</b> with this number in the canteen's UPI app.</div>` : ''}
      <ol class="small"><li>Open the canteen's UPI app and find the payment of <b>${rupees(amount)}</b>.</li><li>${ref0 ? 'Check the reference number matches (correct it if the app shows another).' : 'Type its reference number (UTR) below if you can, then confirm.'}</li></ol>
      <label>UTR from the canteen's UPI app <span class="muted small">(optional)</span></label><input name="ref" maxlength="30" autocomplete="off" inputmode="text" value="${esc(ref0)}">
      <div class="err" id="upierr"></div><p class="row"><button class="btn" value="no">Cancel · not paid</button><button class="btn primary" value="yes">${I('check', 16)} Payment received</button></p></form>`;
      document.body.append(d);
      d.showModal();
      if (upiId)
        api(`/canteen/pos/upi.svg?amount=${amount}`, { raw: true })
          .then(async r => {
            if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error?.message || 'QR could not load');
            d.querySelector('#upiimg').src = URL.createObjectURL(await r.blob());
          })
          .catch(e => {
            d.querySelector('#upierr').textContent = e.message;
          });
      // a UTR already used on another order (any campus) is said at once, and Payment received waits until it is changed or cleared
      {
        const inp = d.querySelector('[name=ref]'),
          yesB = d.querySelector('button[value=yes]'),
          er = d.querySelector('#upierr');
        let tm = 0;
        const chk = () => {
          clearTimeout(tm);
          const v = inp.value.trim().replace(/\s/g, '');
          if (!/^[A-Za-z0-9]{6,30}$/.test(v)) {
            yesB.disabled = false;
            if (er.dataset.utr) {
              er.textContent = '';
              delete er.dataset.utr;
            }
            return;
          }
          tm = setTimeout(async () => {
            try {
              const r = await api(`/canteen/utr-check?ref=${encodeURIComponent(v)}&order=${encodeURIComponent(orderId)}`);
              if (inp.value.trim().replace(/\s/g, '') !== v) return;
              yesB.disabled = r.taken;
              er.textContent = r.taken ? `UTR ${v} is already used on another order. Check the number in the canteen's UPI app.` : '';
              if (r.taken) er.dataset.utr = '1';
              else delete er.dataset.utr;
            } catch {
              /* checked again on save */
            }
          }, 300);
        };
        inp.addEventListener('input', chk);
        chk();
      }
      d.querySelector('form').onsubmit = e => {
        const yes = e.submitter?.value === 'yes',
          ref = d.querySelector('[name=ref]').value.trim().replace(/\s/g, '');
        if (yes && ref && !/^[A-Za-z0-9]{6,30}$/.test(ref)) {
          e.preventDefault();
          d.querySelector('#upierr').textContent = 'A UTR is 6 to 30 letters or digits (or leave it empty)';
          return;
        }
        if (yes && !confirm(`Have you seen ${rupees(amount)} arrive in the canteen's UPI app?`)) {
          e.preventDefault();
          return;
        }
        setTimeout(() => d.remove(), 0);
        done(yes ? { ref } : null);
      };
      d.oncancel = () => {
        setTimeout(() => d.remove(), 0);
        done(null);
      };
    });
  const roleBar = () =>
    !role
      ? ''
      : `<div class="cn-roles" role="group" aria-label="Work as">${myRoles
          .filter(r => roleTabs[r].length)
          .map(r => `<button type="button" class="cn-role ${r === role ? 'on' : ''}" data-role="${r}" aria-pressed="${r === role}">${ROLE[r][0]}</button>`)
          .join('')}</div>`;
  const stOk = can.print_bill || can.kitchen,
    stRow = () => (stOk && ['counter', 'orders', 'kitchen'].includes(tab) ? `<div class="cn-strow">${stButton()}</div>` : '');
  const head = () =>
    roleBar() +
    stRow() +
    (tabs.length < 2
      ? ''
      : `<div class="tabs" data-subnav>${tabs.map(([k, l]) => `<button class="tab ${tab === k ? 'on' : ''}" data-t="${k}">${l}</button>`).join('')}</div>`);
  let prNow = null,
    nameNow = ''; // the open tab's print settings, for the printer dialog
  stCtx = { main, pr: () => prNow, name: () => nameNow, draw: () => draw() };
  if (stOk) startStation();
  const wire = () => {
    main.querySelectorAll('[data-t]').forEach(
      b =>
        (b.onclick = () => {
          tab = b.dataset.t;
          ls.set(role ? 'canteen-tab-role-' + role : tabKey, tab);
          clearInterval(timer);
          draw();
        }),
    );
    const rb = [...main.querySelectorAll('[data-role]')];
    rb.forEach((b, k) => {
      b.onclick = () => {
        if (b.dataset.role === role) return;
        role = b.dataset.role;
        ls.set(roleKey, role);
        tabs = roleTabs[role];
        tab = tabs[0][0];
        ls.set('canteen-tab-role-' + role, tab);
        clearInterval(timer);
        draw().then(() => main.querySelector(`[data-role="${role}"]`)?.focus());
      };
      b.onkeydown = e => {
        const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!d) return;
        e.preventDefault();
        rb[(k + d + rb.length) % rb.length].focus();
      };
    });
  };
  // a screen that fails: say why in plain words; after an update the usual cause is a server that was not restarted
  const draw = async () => {
    try {
      await { counter, orders, kitchen, inventory, menu, report, printers, setup }[tab]();
    } catch (e) {
      const v = await fetch('/api/version', { cache: 'no-store' })
          .then(r => r.json())
          .catch(() => null),
        stale = v?.restart_needed || e instanceof TypeError;
      main.innerHTML =
        head() +
        (stale
          ? `<div class="card cn-warn" style="display:block"><b>This screen could not load.</b> ${v?.restart_needed ? `The server has new code (${esc(v.on_disk)}) but is still running the old version (${esc(v.commit)}).` : 'The server may be running an older version than this page.'}
      <div style="margin-top:6px">On the server, in the app folder, run <code>npm ci --omit=dev</code> and then <code>pm2 restart one-desk</code>, then reload this page.</div><div class="muted small" style="margin-top:4px">Details: ${esc(e.message)}</div></div>`
          : `<p class="err">${esc(e.message)}</p>`);
      wire();
    }
  };
  await draw();

  async function orders() {
    const d = await api('/canteen/orders'),
      by = s => d.orders.filter(o => s.includes(o.status));
    const rej = (o, t) => (can.reject ? `<button class="btn danger" data-a="rejected" data-id="${o.id}">${t}</button>` : '');
    const card =
      o => `<div class="card cn-oc s-${o.status}" data-tk="${o.token_no}"><div class="cn-oh"><span class="cn-tk s-${o.status}">${o.token}</span><div><b>${esc(o.name)}</b>${o.earlier ? ` <span class="cn-so">from ${esc(o.day)}</span>` : ''}<div class="muted small">${new Date(o.created_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })}${o.phone ? ' · ' + esc(o.phone) : ''}</div></div><b class="cn-amt">${o.total}</b></div>
      <div class="cn-sum"><span><small>Order</small><b>${o.token}</b></span><span><small>Amount</small><b>${o.total}</b></span>${o.pay_status === 'paid' && o.check_code ? `<span><small>Check</small><b class="mono">${o.check_code}</b></span>` : ''}<span><small>${o.pay_mode === 'upi' ? 'UTR' : 'Payment'}</small><b class="mono">${o.pay_mode === 'upi' ? (o.upi_ref ? esc(o.upi_ref) : '—') : 'Cash'}</b></span></div>
      ${o.has_booked && o.status === 'placed' ? `<div class="cn-warn">${I('alert', 14)} Has out-of-stock items: confirm you can make them before sending to the kitchen.</div>` : ''}
      <div class="cn-badges">${o.channel === 'counter' ? '<span class="cn-b ctr">Counter</span>' : ''}<span class="cn-b ${o.pay_status}">${o.pay_mode === 'upi' ? 'UPI' : 'Cash'} · ${o.pay_status === 'paid' ? 'paid' : o.pay_status === 'claimed' ? `ref ${esc(o.upi_ref)}` : 'not paid yet'}</span>${o.fulfil === 'delivery' ? `<span class="cn-b del">${I('pin', 12)} ${esc(o.deliver_to)}</span>` : '<span class="cn-b">Pickup</span>'}</div>
      <table class="cn-itab"><thead><tr><th>Item</th><th>Qty</th><th>Amount</th></tr></thead><tbody>${o.items.map(i => `<tr><td>${esc(i.name)}${i.booked ? ' <span class="cn-oos">out of stock</span>' : ''}</td><td>${i.qty}</td><td>${rupees(i.qty * i.price_paise)}</td></tr>`).join('')}
        ${o.delivery_fee_paise ? `<tr><td>Delivery</td><td></td><td>${rupees(o.delivery_fee_paise)}</td></tr>` : ''}</tbody><tfoot><tr><td>Total</td><td>${o.items.reduce((n, i) => n + i.qty, 0)}</td><td>${o.total}</td></tr></tfoot></table>${o.kot_started_at && o.status === 'accepted' ? '<div class="cn-b paid" style="margin-top:6px;display:inline-flex">Kitchen is cooking</div>' : ''}${o.status === 'accepted' && o.accepted_at && (Date.now() - Date.parse(o.accepted_at)) / 6e4 > (d.sla?.prep || 15) ? `<div class="cn-b unpaid" style="margin-top:6px;display:inline-flex">Past the ${d.sla?.prep || 15}-min kitchen target</div>` : ''}${o.status === 'out' && o.out_at && (Date.now() - Date.parse(o.out_at)) / 6e4 > (d.sla?.delivery || 20) ? `<div class="cn-b unpaid" style="margin-top:6px;display:inline-flex">Past the ${d.sla?.delivery || 20}-min delivery target</div>` : ''}${o.note ? `<div class="cn-note">${I('pencil', 13)} ${esc(o.note)}</div>` : ''}
      ${o.status === 'rejected' ? `<div class="muted small">Rejected: ${esc(o.reject_reason)}</div>` : ''}
      ${can.print_bill && o.pay_status === 'paid' && !['rejected', 'cancelled'].includes(o.status) ? `<p class="cn-prow"><button class="btn" data-bill="${o.id}">${I('file', 15)} ${o.bill_prints ? 'Reprint bill' : 'Print bill'}</button><button class="btn" data-kotp="${o.id}">KOT</button></p>` : ''}
      ${o.status === 'placed' && o.pay_status === 'claimed' ? `<div class="cn-warn" style="display:block">${I('alert', 14)} The student says they paid by UPI: UTR <b class="mono">${esc(o.upi_ref)}</b>. Check the canteen's UPI app before you approve.</div>` : ''}
      <div class="fact">${
        o.status === 'placed'
          ? (can.pay
              ? // an online order is paid by UPI (one placed as cash before that rule can still be closed as cash); the counter takes both
                (o.channel === 'counter' || o.pay_mode === 'cash' ? ['cash', ...(d.upi || o.pay_mode === 'upi' ? ['upi'] : [])] : ['upi'])
                  .sort((x, y) => (y === o.pay_mode) - (x === o.pay_mode))
                  .map(
                    (pm, k) =>
                      `<button class="btn ${k ? '' : 'primary'}" data-a="accepted" data-pm="${pm}" data-id="${o.id}" data-ref="${esc(o.upi_ref || '')}" data-amt="${o.total}" data-paise="${o.total_paise}" data-booked="${o.has_booked ? 1 : ''}">${I('check', 16)} ${pm === 'cash' ? 'Cash received' : o.pay_status === 'claimed' ? 'UPI checked' : 'UPI received'} · to kitchen</button>`,
                  )
                  .join('')
              : '') + rej(o, 'Reject')
          : o.status === 'accepted'
            ? (can.ready
                ? `<button class="btn primary" data-a="ready" data-id="${o.id}">${I('bell', 16)} ${o.fulfil === 'delivery' ? 'Packed' : 'Mark ready'}</button>`
                : '') + rej(o, 'Reject')
            : o.status === 'ready'
              ? (!can.handover
                  ? ''
                  : o.fulfil === 'delivery'
                    ? `<button class="btn primary" data-a="out" data-id="${o.id}">${I('send', 16)} Out for delivery</button>`
                    : `<button class="btn primary" data-a="collected" data-id="${o.id}">${I('ccheck', 16)} Collected</button>`) + rej(o, 'Not collected')
              : o.status === 'out'
                ? (can.handover ? `<button class="btn primary" data-a="collected" data-id="${o.id}">${I('ccheck', 16)} Delivered</button>` : '') +
                  rej(o, 'Not delivered')
                : ''
      }</div></div>`;
    // the board shows small cards (token, name, amount, time and a few signs); a tap opens the whole order with its buttons
    const late = o =>
      (o.status === 'accepted' && o.accepted_at && (Date.now() - Date.parse(o.accepted_at)) / 6e4 > (d.sla?.prep || 15)) ||
      (o.status === 'out' && o.out_at && (Date.now() - Date.parse(o.out_at)) / 6e4 > (d.sla?.delivery || 20));
    const mini =
      o => `<button type="button" class="card cn-om s-${o.status} ${late(o) ? 'late' : ''}" data-open="${o.id}" data-tk="${o.token_no}" aria-haspopup="dialog" aria-label="Order ${o.token}, ${esc(o.name)}, ${o.total}: open">
      <span class="cn-tk s-${o.status}">${o.token}</span><span class="cn-omn"><b>${esc(o.name)}</b><small>${new Date(o.created_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })}${o.earlier ? ' · ' + esc(new Date(o.day + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })) : ''} · ${o.items.reduce((n, i) => n + i.qty, 0)} item${o.items.reduce((n, i) => n + i.qty, 0) === 1 ? '' : 's'}</small></span><b class="cn-amt">${o.total}</b>
      <span class="cn-omb"><span class="cn-b ${o.pay_status}">${o.pay_mode === 'upi' ? 'UPI' : 'Cash'} · ${o.pay_status === 'paid' ? 'paid' : o.pay_status === 'claimed' ? 'check UTR' : 'not paid'}</span>${o.fulfil === 'delivery' ? `<span class="cn-b del">${I('pin', 11)} Delivery</span>` : ''}${o.channel === 'counter' ? '<span class="cn-b ctr">Counter</span>' : ''}${o.kot_started_at && o.status === 'accepted' ? '<span class="cn-b paid">Cooking</span>' : ''}${late(o) ? '<span class="cn-b unpaid">Late</span>' : ''}${o.has_booked && o.status === 'placed' ? `<span class="cn-b unpaid">${I('alert', 11)} Out of stock</span>` : ''}${o.note ? `<span class="cn-b" title="${esc(o.note)}">${I('pencil', 11)} Note</span>` : ''}</span></button>`;
    const col = (t, list, empty) =>
      `<section class="cn-col"><h3>${t} <span class="cnt">${list.length}</span></h3>${list.map(mini).join('') || `<p class="muted small">${empty}</p>`}</section>`;
    const done = by(['collected', 'rejected', 'cancelled']),
      pend = by(['placed', 'accepted', 'ready', 'out']).length;
    main.innerHTML = `${head()}<div class="card cn-openbar ${d.open ? 'on' : ''}"><div class="cn-ob"><div class="cn-obh"><span class="cn-obi">${I(d.open ? 'ccheck' : 'clock', 18)}</span><span class="cn-obt"><b class="cn-obn">${esc(d.name)}</b><span class="cn-obs">${d.open ? 'Open today' : 'Closed'}</span></span></div><div class="muted small">${d.open && d.state && !d.state.accepting ? 'Opened, but outside the canteen timings: students can order once the timings allow. ' : ''}${d.state?.hours ? hoursText(d.state.hours) + ' · ' : ''}${d.open ? 'Students can order now. Mark items sold out with the Stock button.' : 'Open the canteen to start taking orders. Sold-out marks reset each new day.'}</div>${d.today_check ? `<div class="cn-todayck" style="--ck:${d.today_check.hex}"><i aria-hidden="true"></i><span>Today's receipt colour</span><b>${esc(d.today_check.color)}</b></div>` : ''}</div>
      <input id="cnfind" class="cn-find" inputmode="numeric" placeholder="Find token, e.g. 47" aria-label="Find token">${can.openclose ? `<button class="btn ${d.open ? '' : 'primary'}" id="cnopen">${d.open ? 'Close for today' : 'Open canteen for the day'}</button>` : ''}</div>
      <div class="cn-board">${col('Waiting for payment', by(['placed']).reverse(), 'Nobody waiting to pay')}${col('In the kitchen', by(['accepted']).reverse(), 'Nothing being prepared')}${col('Ready', by(['ready']).reverse(), 'Nothing waiting')}${col('Out for delivery', by(['out']).reverse(), 'No deliveries on the way')}</div>
      <details class="card cn-done" ${openDone ? 'open' : ''}><summary><b>Done today</b> · ${done.length} (${by(['collected']).length} collected)</summary>${done.map(o => `<div class="cn-item"><span><span class="cn-tk sm s-${o.status}">${o.token}</span> ${esc(o.name)} · ${o.items.map(i => `${i.qty}× ${esc(i.name)}`).join(', ')}</span><span class="muted small">${o.status === 'rejected' ? (['paid', 'claimed'].includes(o.pay_status) ? 'Rejected · refund ' + o.total : 'Rejected') : o.status === 'cancelled' ? esc(o.reject_reason || 'Cancelled by student') : o.total + (o.fulfil === 'delivery' ? ' · delivered' : '')}</span></div>`).join('') || '<p class="muted small">Nothing yet.</p>'}</details>`;
    wire();
    const cno = document.getElementById('cnopen');
    if (cno)
      cno.onclick = async () => {
        try {
          if (
            d.open &&
            !confirm(
              `Close the canteen? Students can no longer place orders.${pend ? ` ${pend} order${pend === 1 ? ' is' : 's are'} still in progress: you can still finish ${pend === 1 ? 'it' : 'them'}.` : ''}`,
            )
          )
            return;
          await api(d.open ? '/canteen/close' : '/canteen/open', { method: 'POST' });
          toast(d.open ? 'Canteen closed' : 'Canteen open for today');
        } catch (e) {
          toast(e.message);
        }
        draw();
      };
    const fi = document.getElementById('cnfind');
    fi.value = S_find;
    fi.oninput = () => {
      S_find = fi.value.replace(/\D/g, '');
      filt();
    };
    const filt = () =>
      main.querySelectorAll('.cn-om').forEach(c => {
        c.hidden = !!S_find && +c.dataset.tk !== +S_find;
      });
    filt();
    main.querySelectorAll('.cn-done').forEach(
      x =>
        (x.ontoggle = () => {
          openDone = x.open;
        }),
    );
    const find = id => d.orders.find(x => x.id === id);
    prNow = d.print;
    nameNow = d.name;
    const openOrder = id => {
      const o = find(id);
      if (!o) return;
      document.querySelector('dialog.cn-odlg')?.close();
      const pd = document.createElement('dialog');
      pd.className = 'cn-odlg';
      pd.setAttribute('aria-label', `Order ${o.token}`);
      pd.innerHTML = `<button type="button" class="iconbtn cn-odx" aria-label="Close">${I('x', 18)}</button>${card(o)}`;
      document.body.append(pd);
      pd.showModal();
      pd.querySelector('.cn-odx').onclick = () => pd.close();
      pd.onclick = e => {
        if (e.target === pd) pd.close();
      }; // a tap outside closes it
      pd.onclose = () => {
        pd.remove();
        if (pd.dataset.changed) draw();
      };
      wireOrder(pd);
    };
    main.querySelectorAll('[data-open]').forEach(b => (b.onclick = () => openOrder(b.dataset.open)));
    const wireOrder = root => {
      root.querySelectorAll('[data-bill]').forEach(
        b =>
          (b.onclick = async () => {
            await sendPrint('bill', find(b.dataset.bill), d.name, d.print, true);
            root.dataset.changed = '1';
          }),
      );
      // with section printers on, KOT means the order's section slips through the print helper (never a full KOT on this screen)
      root.querySelectorAll('[data-kotp]').forEach(
        b =>
          (b.onclick = async () => {
            if (!d.print.sections) return sendPrint('kot', find(b.dataset.kotp), d.name, d.print, true);
            b.disabled = true;
            try {
              const r = await api(`/canteen/orders/${b.dataset.kotp}/kot`, { method: 'POST' });
              toast(`KOT sent to ${r.slips} section printer${r.slips === 1 ? '' : 's'}`);
            } catch (e) {
              toast(e.message);
            }
            b.disabled = false;
          }),
      );
      root.querySelectorAll('[data-a]').forEach(
        b =>
          (b.onclick = async () => {
            const go = async body => {
              const r = await api(`/canteen/orders/${b.dataset.id}/${b.dataset.a}`, { method: 'POST', body });
              root.dataset.changed = '1';
              if (root.close) root.close();
              else draw();
              return r;
            };
            if (
              b.dataset.a === 'accepted' &&
              b.dataset.booked &&
              !confirm('This order has out-of-stock items. Can the kitchen make them? If not, press Cancel and reject the order.')
            )
              return;
            let body = {};
            if (b.dataset.a === 'accepted' && b.dataset.pm === 'upi') {
              const ok = await upiCheck(+b.dataset.paise, d.upi?.id || '', b.dataset.ref, b.dataset.id);
              if (!ok) return;
              body = { pay_mode: 'upi', upi_ref: ok.ref };
            } else if (b.dataset.a === 'accepted') {
              if (!confirm(`Did you receive ${b.dataset.amt} in cash? The order goes to the kitchen.`)) return;
              body = { pay_mode: 'cash' };
            }
            if (b.dataset.a !== 'rejected') {
              b.disabled = true;
              try {
                const r = await go(body);
                if (b.dataset.a === 'accepted') {
                  if (d.print.auto_bill && can.print_bill) await sendPrint('bill', r, d.name, d.print);
                  if (d.print.kot_to !== 'none' && (can.print_bill || can.kitchen)) await sendPrint('kot', r, d.name, d.print);
                }
              } catch (e) {
                toast(e.message);
                draw();
              }
              return;
            }
            const reasons = ['Payment not received', 'Item sold out', 'Canteen closing', 'Too many orders right now', 'Not collected', 'Could not deliver'];
            const dd = dlg(
              `<h3>Reject order</h3><p class="muted small">The student sees this reason and gets an email.</p><div class="cn-chips">${reasons.map(r => `<button type="button" class="tab" data-r="${esc(r)}">${esc(r)}</button>`).join('')}</div>
        <label>Reason</label><textarea name="reason" required minlength="3" maxlength="200"></textarea>`,
              async f => {
                await go({ reason: f.reason.value });
                toast('Order rejected');
              },
            );
            dd.querySelectorAll('[data-r]').forEach(
              x =>
                (x.onclick = () => {
                  dd.querySelector('[name=reason]').value = x.dataset.r;
                }),
            );
          }),
      );
    };
    // a token typed in Find opens that order when it is the only one left
    fi.onkeydown = e => {
      if (e.key !== 'Enter') return;
      const hit = [...main.querySelectorAll('.cn-om')].filter(c => !c.hidden);
      if (hit.length === 1) openOrder(hit[0].dataset.open);
    };
    every(10000, () => !document.querySelector('dialog') && document.activeElement?.id !== 'cnfind' && draw(), hash);
  }

  // Counter (POS): a customer at the counter (takeaway / dine in, no address) or a delivery (name, phone and address). Tap items, take cash (change shown) or UPI, charge: the order is paid,
  // goes straight to the kitchen as a KOT, and the bill prints.
  async function counter() {
    const p = await api('/canteen/pos'),
      sh = await api('/canteen/shift'),
      list = [...p.categories.flatMap(c => c.items.map(i => ({ ...i, cat: c.id, catName: c.name }))), ...p.uncategorised.map(i => ({ ...i, cat: 'none' }))];
    const cats = [
      ...p.categories.map(c => ({ id: c.id, name: c.name, n: c.items.length })),
      ...(p.uncategorised.length ? [{ id: 'none', name: 'Other', n: p.uncategorised.length }] : []),
    ];
    if (posCat !== 'all' && !cats.some(c => c.id === posCat)) posCat = 'all';
    const by = new Map(list.map(i => [i.id, i]));
    for (const k of Object.keys(posCart)) if (!by.has(k) || by.get(k).sold_out || na(by.get(k))) delete posCart[k];
    const fee = () => (document.getElementById('posf')?.svc.value === 'delivery' ? p.delivery_fee_paise || 0 : 0);
    const tot = () => Object.entries(posCart).reduce((s, [k, n]) => s + by.get(k).price_now * n, 0) + (n() ? fee() : 0),
      n = () => Object.values(posCart).reduce((s, x) => s + x, 0);
    main.innerHTML = `${head()}
      ${p.menus_now?.length ? timeMenuLine({ now: p.menus_now }) : ''}
      ${p.open ? '' : `<div class="card cn-warn" style="margin:8px 0">${I('alert', 16)} The canteen is closed.${can.openclose ? ' <button class="btn soft" id="posopen" style="margin-left:auto">Open for the day</button>' : ' Ask the manager to open it.'}</div>`}
      <div class="cn-pos3"><nav class="cn-poscats" aria-label="Categories">${[{ id: 'all', name: 'All items', n: list.length }, ...cats].map(c => `<button type="button" class="${posCat === c.id ? 'on' : ''}" data-cat="${esc(c.id)}"><span>${esc(c.name)}</span><b>${c.n}</b></button>`).join('')}</nav>
      <div class="cn-posm"><div class="cn-search">${I('search', 18)}<input id="posq" type="search" placeholder="Find an item" aria-label="Find an item" autocomplete="off"></div>
        <div id="posgrid"></div></div>
      <form class="card cn-posb" id="posf"><b>Bill</b><div class="cn-opts">${[
        ['takeaway', 'Takeaway'],
        ['dine_in', 'Dine in'],
        ['delivery', 'Delivery'],
      ]
        .map(([v, l], k) => `<label class="cn-opt"><input type="radio" name="svc" value="${v}" ${k ? '' : 'checked'}><span><b>${l}</b></span></label>`)
        .join('')}</div>
        <div id="postab" hidden><label>Table no. <span class="muted small">(optional)</span></label><input name="table_no" maxlength="10" inputmode="numeric" autocomplete="off"></div>
        <div id="posdel" class="cn-addr" hidden><b>Deliver to</b><span class="muted small" style="display:block">Walk-in orders need no address; deliveries do.</span>
          <div class="cn-hgrid2"><div><label>Customer name</label><input name="d_name" maxlength="80" autocomplete="off"></div><div><label>Phone</label><input name="d_phone" type="tel" maxlength="20" autocomplete="off"></div></div>
          <label>Block / building</label>${p.blocks?.length ? `<select name="a_block"><option value="">Pick the block</option>${p.blocks.map(x => `<option>${esc(x)}</option>`).join('')}</select>` : '<input name="a_block" maxlength="60" placeholder="e.g. Boys hostel B, Main block">'}
          <div class="cn-hgrid2"><div><label>Floor</label><select name="a_floor"><option value="">—</option>${(p.floors || []).map(x => `<option>${esc(x)}</option>`).join('')}</select></div><div><label>Room / class no.</label><input name="a_room" maxlength="40" placeholder="e.g. 214" autocomplete="off"></div></div>
          <label>Landmark <span class="muted small">(optional)</span></label><input name="a_landmark" maxlength="80" placeholder="e.g. next to the lift" autocomplete="off"></div>
        <div id="posl"></div><div class="cn-item" id="posfee" hidden><span>Delivery charge</span><b>${rupees(p.delivery_fee_paise || 0)}</b></div>
        <div class="cn-item cn-tot"><b>Total</b><b id="post">₹0</b></div>
        <div class="cn-opts">${['cash', 'upi'].map(m => `<label class="cn-opt"><input type="radio" name="pm" value="${m}" ${m === 'cash' ? 'checked' : ''}><span>${I(m === 'cash' ? 'cash' : 'phone', 18)}<b>${m === 'cash' ? 'Cash' : 'UPI'}</b></span></label>`).join('')}</div>
        <div id="poscash"><label>Cash received (₹)</label><input name="tendered" inputmode="decimal" placeholder="Exact amount if empty" autocomplete="off"><div class="cn-quick" id="posqk"></div><div class="cn-change" id="posch"></div></div>
        <div id="posupi" hidden><p class="muted small">${p.upi_id ? "Charge shows a UPI QR for the exact bill. The customer scans and pays; you check the canteen's UPI app, then confirm." : "The customer pays to the canteen's UPI; you check the canteen's UPI app, then confirm. (Add the UPI ID under Set up → Payments to show a QR for the exact bill.)"} Nothing is billed until you confirm.</p></div>
        <details><summary class="muted small">Customer name / note</summary><label>Name</label><input name="name" maxlength="80" placeholder="Walk-in"><label>Note for the kitchen</label><input name="note" maxlength="200"></details>
        <div class="err" id="poserr"></div><button class="btn primary big" id="poscharge" disabled>Charge &amp; send to kitchen</button>
        <button type="button" class="btn" id="posclear">Clear</button>${can.stock ? '<button type="button" class="btn" id="posstock">Stock &amp; availability</button>' : ''}${posLast && can.print_bill ? `<button type="button" class="btn" id="posreb">${I('file', 15)} Reprint last bill ${posLast.token}</button>` : ''}</form></div>
      <a href="#posf" class="cn-posbar" id="posbar" hidden></a>
      <div class="card cn-shift"><b>My shift today</b><span>${sh.orders} paid order${sh.orders === 1 ? '' : 's'}</span><span>Cash <b>${rupees(sh.cash_paise)}</b></span><span>UPI <b>${rupees(sh.upi_paise)}</b></span>${sh.refunds_paise ? `<span>Refunds <b>${rupees(sh.refunds_paise)}</b></span>` : ''}</div>`;
    wire();
    const f = document.getElementById('posf'),
      render = () => {
        const t = tot();
        document.getElementById('posl').innerHTML =
          Object.entries(posCart)
            .map(([k, q]) => {
              const i = by.get(k);
              return `<div class="cn-item"><span>${esc(i.name)}<br><span class="muted small">${rupees(i.price_now)} each</span></span><span class="cn-step"><button type="button" data-pd="${k}" aria-label="One less">−</button><b>${q}</b><button type="button" data-pi="${k}" aria-label="One more">+</button></span><b>${rupees(i.price_now * q)}</b></div>`;
            })
            .join('') || '<p class="muted small">Tap items to add them.</p>';
        document.getElementById('post').textContent = rupees(t);
        const pb = document.getElementById('posbar');
        pb.hidden = !n();
        pb.textContent = `${n()} item${n() === 1 ? '' : 's'} · ${rupees(t)} · Go to bill ↓`;
        document.getElementById('poscharge').disabled = posBusy || !n() || !p.open;
        document.getElementById('poscharge').textContent = n() ? `Charge ${rupees(t)} & send to kitchen` : 'Charge & send to kitchen';
        document.getElementById('postab').hidden = f.svc.value !== 'dine_in';
        const del = f.svc.value === 'delivery';
        document.getElementById('posdel').hidden = !del;
        document.getElementById('posfee').hidden = !del || !p.delivery_fee_paise;
        for (const k of ['d_name', 'd_phone', 'a_block', 'a_room']) f[k].required = del;
        const cash = f.pm.value === 'cash';
        document.getElementById('poscash').hidden = !cash;
        document.getElementById('posupi').hidden = cash;
        const notes = [...new Set([t, Math.ceil(t / 5000) * 5000, Math.ceil(t / 10000) * 10000, Math.ceil(t / 50000) * 50000])]
          .filter(x => x >= t && x > 0)
          .slice(0, 4);
        document.getElementById('posqk').innerHTML = t
          ? notes.map(x => `<button type="button" class="tab" data-tq="${x / 100}">${rupees(x)}</button>`).join('')
          : '';
        const got = f.tendered.value === '' ? t : Math.round(Number(f.tendered.value) * 100),
          ch = document.getElementById('posch');
        ch.innerHTML =
          !t || !cash
            ? ''
            : !Number.isFinite(got)
              ? '<span class="err">Enter a number</span>'
              : got < t
                ? `<span class="err">Short by ${rupees(t - got)}</span>`
                : `Give change <b>${rupees(got - t)}</b>`;
      };
    // the quantity in the bill, shown on each tile
    const marks = () =>
      main.querySelectorAll('.cn-pb[data-add]').forEach(b => {
        const q = posCart[b.dataset.add] || 0,
          m = b.querySelector('.cn-pbq');
        b.classList.toggle('in', !!q);
        if (m) m.textContent = q ? '×' + q : '';
      });
    const add = (k, d) => {
      posCart[k] = Math.max(0, Math.min(99, (posCart[k] || 0) + d));
      if (!posCart[k]) delete posCart[k];
      render();
      marks();
    };
    // the middle column: the chosen category (or a search across all), in two sections, Veg and Non-veg
    // an item tile: a picture area (the photo, or the item's first letter on a soft tint), the veg mark on its corner, name, price and +
    const tile =
      i => `<button type="button" class="cn-pb ${i.sold_out || na(i) ? 'off' : ''} ${i.is_veg ? 'v' : 'nv'}" data-add="${i.id}" ${i.sold_out || na(i) ? 'disabled' : ''} aria-label="Add ${esc(i.name)}, ${rupees(i.price_now)}${na(i) ? ', unavailable' : i.sold_out ? ', sold out' : ''}">
      <span class="cn-pbm">${pic(i) ? `<img src="${i.img}" alt="" loading="lazy" data-gone>` : ''}<span class="cn-pbl" aria-hidden="true">${itemEmoji(i, i.catName)}</span>${vegDot(i.is_veg)}<span class="cn-pbq"></span>${na(i) ? '<span class="cn-pbso">Unavailable</span>' : i.sold_out ? '<span class="cn-pbso">Sold out</span>' : ''}${i.deal ? `<span class="cn-pbdeal">${i.deal.kind === 'flash' ? '⚡' : i.deal.kind === 'eod' ? '🌙' : ''} −${i.deal.pct}%</span>` : ''}</span>
      <span class="cn-pbt"><b>${esc(i.name)}</b>${i.is_combo ? `<span class="cn-pbparts">${comboLine(i, rupees)}</span>` : ''}<span class="cn-pbp"><span>${priceHtml(i)}</span>${i.sold_out || na(i) ? '' : '<i aria-hidden="true">+</i>'}</span></span></button>`;
    const grid = () => {
      const v = (document.getElementById('posq')?.value || '').trim().toLowerCase(),
        g = document.getElementById('posgrid');
      if (!list.length) {
        g.innerHTML = `<div class="card empty"><span class="et">No items on the menu yet</span><span>${acc.manage ? 'Add categories and items with prices on the <b>Menu</b> tab.' : 'Ask the canteen manager to add items on the Menu tab.'}</span></div>`;
        return;
      }
      const shown = list.filter(i =>
        v ? i.name.toLowerCase().includes(v) || (i.description || '').toLowerCase().includes(v) : posCat === 'all' || i.cat === posCat,
      );
      const sec = (title, cls, items) =>
        items.length
          ? `<section class="cn-pss"><h3 class="${cls}"><span class="cn-pssl">${vegDot(cls === 'v')} ${title}<b>${items.length}</b></span></h3><div class="cn-posg">${items.map(tile).join('')}</div></section>`
          : '';
      g.innerHTML =
        (v ? `<p class="muted small">Results for “${esc(v)}” in all categories</p>` : '') +
        (sec(
          'Veg',
          'v',
          shown.filter(i => i.is_veg),
        ) +
          sec(
            'Non-veg',
            'nv',
            shown.filter(i => !i.is_veg),
          ) || '<p class="muted">Nothing matches.</p>');
      g.querySelectorAll('[data-add]').forEach(b => (b.onclick = () => add(b.dataset.add, 1)));
      marks();
    };
    main.querySelectorAll('[data-cat]').forEach(
      b =>
        (b.onclick = () => {
          posCat = b.dataset.cat;
          main.querySelectorAll('[data-cat]').forEach(x => x.classList.toggle('on', x === b));
          document.getElementById('posq').value = '';
          grid();
        }),
    );
    grid();
    f.onclick = e => {
      const i = e.target.closest('[data-pi]'),
        d = e.target.closest('[data-pd]'),
        q = e.target.closest('[data-tq]');
      if (i) add(i.dataset.pi, 1);
      if (d) add(d.dataset.pd, -1);
      if (q) {
        f.tendered.value = q.dataset.tq;
        render();
      }
    };
    f.oninput = render;
    f.onchange = render;
    document.getElementById('posq').oninput = grid;
    const pst = document.getElementById('posstock');
    if (pst) pst.onclick = () => stockDialog(draw);
    document.getElementById('posclear').onclick = () => {
      posCart = {};
      f.reset();
      render();
    };
    prNow = p.print;
    nameNow = p.name;
    const rb = document.getElementById('posreb');
    if (rb) rb.onclick = () => sendPrint('bill', posLast, p.name, p.print, true);
    const po = document.getElementById('posopen');
    if (po)
      po.onclick = async () => {
        try {
          await api('/canteen/open', { method: 'POST' });
          toast('Canteen open for today');
        } catch (e) {
          toast(e.message);
        }
        draw();
      };
    let posBusy = false;
    // the UPI step for a walk-in: QR for the amount on this screen; resolves with { ref } once the cashier confirms the money arrived, or null
    const upiConfirm = amount => upiCheck(amount, p.upi_id);
    f.onsubmit = async e => {
      e.preventDefault();
      if (posBusy) return;
      posBusy = true;
      const err = document.getElementById('poserr'),
        btn = document.getElementById('poscharge');
      err.textContent = '';
      btn.disabled = true;
      let force = false;
      const sell = (frc, dry) =>
        api('/canteen/pos', {
          method: 'POST',
          body: {
            items: Object.entries(posCart).map(([id, qty]) => ({ id, qty })),
            pay_mode: f.pm.value,
            tendered: f.tendered.value,
            upi_ref: f.pm.value === 'upi' ? f.dataset.ref || '' : '',
            expect_paise: tot(),
            name: f.svc.value === 'delivery' ? f.d_name.value : f.name.value,
            phone: f.svc.value === 'delivery' ? f.d_phone.value : '',
            note: f.note.value,
            service: f.svc.value,
            table_no: f.table_no.value,
            addr:
              f.svc.value === 'delivery'
                ? {
                    block: f.a_block.value.trim(),
                    floor: f.a_floor.value,
                    room: f.a_room.value.trim(),
                    landmark: f.a_landmark.value.trim(),
                    other: !p.blocks?.length,
                  }
                : undefined,
            force_stock: frc,
            dry,
          },
        });
      if (f.pm.value === 'upi') {
        // menu, prices and stock checked before the customer pays; then the money; then the bill
        try {
          await sell(false, true).catch(async er => {
            if (er.code === 'LOW_STOCK' && confirm(er.message)) {
              force = true;
              return sell(true, true);
            }
            throw er;
          });
        } catch (er) {
          posBusy = false;
          err.textContent = er.message;
          btn.disabled = false;
          if (er.code === 'PRICE_CHANGED') {
            const keep = posCart;
            await draw();
            posCart = keep;
          }
          return;
        }
        const ok = await upiConfirm(tot());
        if (!ok) {
          posBusy = false;
          btn.disabled = false;
          return;
        }
        f.dataset.ref = ok.ref;
      }
      try {
        const o = await sell(force).catch(async er => {
          if (er.code === 'LOW_STOCK' && confirm(er.message)) return sell(true);
          throw er;
        });
        posCart = {};
        posLast = o;
        toast(`Paid · token ${o.token} sent to the kitchen${o.change_paise ? ` · give change ${rupees(o.change_paise)}` : ''}`, 6000);
        if (p.print.auto_bill && can.print_bill) await sendPrint('bill', o, p.name, p.print);
        if (p.print.kot_to !== 'none' && (can.print_bill || can.kitchen)) await sendPrint('kot', o, p.name, p.print);
        draw();
      } catch (er) {
        posBusy = false;
        err.textContent = er.message;
        btn.disabled = false;
        if (er.code === 'PRICE_CHANGED') {
          const keep = posCart;
          await draw();
          posCart = keep;
        }
      }
    };
    render();
  }

  // Kitchen: each paid order is a KOT (kitchen order ticket): items and quantities, start cooking, then ready
  async function kitchen() {
    const k = await api('/canteen/kitchen'),
      age = iso => Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 6e4)) || 0; // no time known: 0, never NaN
    const ids = k.kots.map(o => o.id),
      fresh = kotSeen ? k.kots.filter(o => !kotSeen.includes(o.id)) : [];
    if (fresh.length) {
      chime();
      toast('New KOT in the kitchen');
    }
    kotSeen = ids;
    prNow = k.print;
    nameNow = k.name;
    const fq = n => (Math.round(n * 1000) / 1000).toLocaleString('en-IN');
    const kot =
      o => `<div class="card cn-kot ${o.kot_started_at ? 'cooking' : 'new'} ${age(o.accepted_at || o.paid_at || o.created_at) > (k.sla?.prep || 15) ? 'late' : ''}" data-tk="${o.token_no}"><div class="cn-koth"><b>KOT ${o.token}</b><span>${o.fulfil === 'delivery' ? `${I('pin', 13)} Delivery` : 'Pickup'}</span><span class="cn-age">${minsText(age(o.accepted_at || o.paid_at || o.created_at))}</span></div>
      <table class="cn-ktab"><tbody>${o.items.map(i => `<tr><td class="q">${i.qty}</td><td>${thumb(i.img, 'sm')}${esc(i.name)}${i.booked ? ' <span class="cn-oos">was out of stock</span>' : ''}${i.parts?.length ? `<div class="muted small">${i.parts.map(p => `${p.qty * i.qty} × ${esc(p.name)}`).join(' · ')}</div>` : ''}</td></tr>`).join('')}</tbody></table>
      ${o.note ? `<div class="cn-note">${I('pencil', 13)} ${esc(o.note)}</div>` : ''}<div class="muted small">${esc(o.name)} · paid ${new Date(o.accepted_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })}</div>
      <div class="fact">${o.kot_started_at ? `<button class="btn primary" data-k="ready" data-id="${o.id}">${I('bell', 16)} ${o.fulfil === 'delivery' ? 'Ready · packed' : 'Ready'}</button>` : `<button class="btn primary" data-k="start" data-id="${o.id}">${I('play', 16)} Start cooking</button>`}${k.sections_on ? `<button class="btn ${o.print?.some(p => p.status === 'failed') ? 'danger' : ''}" data-reslip="${o.id}" aria-label="Print KOT ${o.token} again on the section printers">${o.print?.some(p => p.status === 'failed') ? 'Reprint' : 'Print again'}</button>` : `<button class="btn" data-print="${o.id}" aria-label="Print KOT ${o.token}">Print</button>`}</div>
      ${k.sections_on && o.print?.length ? `<div class="cn-slips">${o.print.map(p => `<span class="cn-slip ${p.status}" title="${esc(p.error || '')}">${I(p.status === 'printed' ? 'check' : p.status === 'failed' ? 'alert' : 'clock', 12)} ${esc(p.section)}${p.status === 'failed' ? ' · printer failed' : p.status === 'printed' ? '' : ' · printing…'}</span>`).join('')}</div>` : ''}</div>`;
    main.innerHTML = `${head()}<div class="cn-kh"><b>${esc(k.name)} · Kitchen</b><span class="muted small">${k.kots.length} KOT${k.kots.length === 1 ? '' : 's'} · refreshes by itself</span>${k.take ? '<button type="button" class="btn soft" id="ktake">Take from store</button>' : ''}${can.stock ? '<button type="button" class="btn soft" id="kstock">Stock &amp; availability</button>' : ''}</div>
      ${k.low?.length ? `<div class="cn-low" role="status">${I('alert', 15)} <b>Running low in the store:</b> ${k.low.map(i => `<span class="cn-lowi ${i.out ? 'out' : ''}">${esc(i.name)} · ${fq(i.qty)} ${esc(i.unit)}${i.out ? ' · out' : ''}</span>`).join('')}</div>` : ''}
      <div class="cn-kots">${k.kots.map(kot).join('') || '<div class="card empty" style="grid-column:1/-1"><span class="et">No KOTs right now</span><span>Paid orders appear here as soon as the counter confirms the payment.</span></div>'}</div>
      <details class="card cn-done" ${openDone ? 'open' : ''}><summary><b>Done in the last 2 hours</b> · ${k.done.length}</summary>${k.done.map(o => `<div class="cn-item"><span><span class="cn-tk sm s-${o.status}">${o.token}</span> ${o.items.map(i => `${i.qty}× ${esc(i.name)}`).join(', ')}</span><span class="muted small">${esc(o.status_text)}</span></div>`).join('') || '<p class="muted small">Nothing yet.</p>'}</details>`;
    main.querySelectorAll('.cn-done').forEach(
      x =>
        (x.ontoggle = () => {
          openDone = x.open;
        }),
    );
    wire();
    const ks = document.getElementById('kstock');
    if (ks) ks.onclick = () => stockDialog(draw);
    main.querySelectorAll('[data-k]').forEach(
      b =>
        (b.onclick = async () => {
          b.disabled = true;
          try {
            await api(b.dataset.k === 'start' ? `/canteen/kitchen/${b.dataset.id}/start` : `/canteen/orders/${b.dataset.id}/ready`, { method: 'POST' });
            toast(b.dataset.k === 'start' ? 'Cooking' : 'Marked ready');
          } catch (e) {
            toast(e.message);
          }
          draw();
        }),
    );
    main.querySelectorAll('[data-print]').forEach(
      b =>
        (b.onclick = () =>
          sendPrint(
            'kot',
            k.kots.find(x => x.id === b.dataset.print),
            k.name,
            k.print,
            true,
          )),
    );
    main.querySelectorAll('[data-reslip]').forEach(
      b =>
        (b.onclick = async () => {
          b.disabled = true;
          try {
            const r = await api(`/canteen/orders/${b.dataset.reslip}/kot`, { method: 'POST' });
            toast(`Sent again to ${r.slips} section printer${r.slips === 1 ? '' : 's'}`);
          } catch (e) {
            toast(e.message);
          }
          draw();
        }),
    );
    const kt = document.getElementById('ktake');
    if (kt)
      kt.onclick = () => {
        if (!k.take.length) return toast('The inventory has no stock items yet');
        const dd = dlg(
          `<h3>Take from store</h3><p class="muted small">What the kitchen takes out of the store (oil, gas, vegetables…). The inventory goes down at once and keeps who took it.</p>
        <label>Stock item</label><select name="inv" required><option value="">Pick an item…</option>${k.take.map(i => `<option value="${i.id}">${esc(i.name)} · ${fq(i.qty)} ${esc(i.unit)} in stock</option>`).join('')}</select>
        <div class="cn-warn" id="ktrec" hidden>${I('alert', 14)} Orders already take this item out by their recipe. Take it out here only for what the recipes don't cover, or it is counted twice.</div>
        <label>How much <span class="muted small" id="ktunit"></span></label><input name="qty" inputmode="decimal" required autocomplete="off"><label>Note <span class="muted small">(optional)</span></label><input name="note" maxlength="150" placeholder="e.g. for the lunch curry">`,
          async f => {
            const it = k.take.find(i => i.id === f.inv.value);
            if (!it) throw new Error('Pick a stock item');
            const q = Number(String(f.qty.value).replace(/,/g, ''));
            if (!(q > 0)) throw new Error('Enter how much (more than 0)');
            if (q > it.qty + 1e-9) throw new Error(`Only ${fq(it.qty)} ${it.unit} in stock. Ask the store to count it if that is wrong.`);
            await api(`/canteen/inventory/${it.id}/move`, {
              method: 'POST',
              body: { kind: 'use', qty: q, note: 'Kitchen' + (f.note.value.trim() ? ': ' + f.note.value.trim() : '') },
            });
            toast(`Took ${fq(q)} ${it.unit} ${it.name}`);
            draw();
          },
          'Take out',
        );
        dd.querySelector('[name=inv]').onchange = e => {
          const it = k.take.find(i => i.id === e.target.value);
          dd.querySelector('#ktrec').hidden = !it?.recipe;
          dd.querySelector('#ktunit').textContent = it ? `(${it.unit})` : '';
        };
      };
    every(8000, () => !document.querySelector('dialog') && draw(), hash);
  }

  async function menu() {
    const m = await api('/canteen/menu'),
      cats = m.categories;
    const itemRow =
      it => `<div class="cn-item ${it.active ? '' : 'gone'} ${it.active && na(it) ? 'na' : ''}"><div class="cn-in">${it.active && can.menu_photos ? `<button type="button" class="cn-phb" data-photo="${it.id}" title="${it.img ? 'Change photo' : 'Add photo'}" aria-label="Photo of ${esc(it.name)}">${it.img ? thumb(it.img) : I('camera', 18)}</button>` : it.active && it.img ? thumb(it.img) : ''}${pic(it) ? '' : `<span class="cn-emo menu" title="Emoji (Edit to change)" aria-hidden="true">${itemEmoji(it, cats.find(c => c.id === it.category_id)?.name || '')}</span>`}${vegDot(it.is_veg)}<div><b>${esc(it.name)}</b>${it.menus?.length ? ` <span class="cn-tm ${it.off_now ? 'off' : ''}" title="${it.off_now ? 'Not on sale now: its time menu is not running' : 'On sale now'}">${I('clock', 11)} ${esc(it.menus.join(' · '))}${it.off_now ? ' · off now' : ''}</span>` : ''}${it.is_combo ? ` <span class="cn-combo">Combo</span> <span class="muted small">${comboLine(it, rupees)}</span>` : ''} ${it.active && can.menu_items ? `<label class="cn-qp">₹<input inputmode="decimal" data-price="${it.id}" value="${it.price_paise / 100}" aria-label="Price of ${esc(it.name)} in rupees"></label>` : `<span class="cn-price">${rupees(it.price_paise)}</span>`}${it.deal ? ' ' + dealBadge(it.deal) + ` <b class="cn-price">${rupees(it.price_now)}</b>` : ''}${it.description ? `<div class="muted small">${esc(it.description)}</div>` : ''}${it.active && m.left?.[it.id] != null ? `<div class="small ${m.left[it.id] ? 'muted' : 'err'}">${it.sold_out_by === 'stock' || !m.left[it.id] ? 'Out in the store: sold out until stock comes in' : `Store has enough for ${m.left[it.id]} plate${m.left[it.id] === 1 ? '' : 's'}`}</div>` : ''}</div></div>
      <div class="cn-acts">${
        it.active
          ? `${can.menu_deals ? `<button class="iconbtn" data-deal="${it.id}" aria-label="Deal on ${esc(it.name)}" title="Discount / flash sale">🏷️</button>` : ''}${can.stock || can.menu_items ? `<label class="chk cn-sw" title="${it.unavailable_by === 'part' ? 'A part of this combo is unavailable: make that item available again' : 'Off: shown as unavailable; nobody can order it, online or at the counter, until you switch it back'}"><input type="checkbox" data-av="${it.id}" ${na(it) ? '' : 'checked'} ${it.unavailable_by === 'part' ? 'disabled' : ''}> Available</label><label class="chk cn-sw"><input type="checkbox" data-so="${it.id}" ${it.sold_out ? 'checked' : ''}> Sold out</label>` : ''}
        ${can.menu_items && m.stock_items?.length ? `<button class="iconbtn" data-rec="${it.id}" aria-label="Recipe of ${esc(it.name)} (stock per plate)" title="Recipe: stock one plate takes">🧾</button>` : ''}${can.menu_items ? `<button class="iconbtn" data-edit="${it.id}" aria-label="Edit ${esc(it.name)}">${I('pencil', 16)}</button><button class="iconbtn" data-del="${it.id}" aria-label="Remove ${esc(it.name)}">${I('x', 16)}</button>` : ''}`
          : can.menu_items
            ? `<button class="btn soft" data-back="${it.id}">Put back</button>`
            : ''
      }</div></div>`;
    const all_ = [...cats.flatMap(c => c.items), ...m.uncategorised],
      groups = [...cats, ...(m.uncategorised.length ? [{ id: '', name: 'No category', items: m.uncategorised }] : [])];
    main.innerHTML = `${head()}<div class="card cn-openbar ${m.open ? 'on' : ''}"><img class="cn-qr" src="/api/canteen-qr/${esc(m.slug)}.svg" alt="QR code for the canteen menu" width="112" height="112"><div><b>Student link &amp; QR code</b><div class="muted small">Students scan the QR at the counter or open the link. No login needed to see the menu.</div><code class="cn-link">${esc(m.link)}</code>
      <p class="row cn-qrb" style="margin:8px 0 0"><button type="button" class="btn primary" id="cnposter">${I('download', 16)} Print QR poster</button><a class="btn" href="/api/canteen-qr/${esc(m.slug)}.svg" download="${esc(m.slug)}-cafeteria-qr.svg">Download QR</a></p></div>
      <button class="btn soft" id="cncopy">${I('copy', 16)} Copy</button></div>
      ${
        acc.rename
          ? `<details class="cn-set" ${m.hours ? '' : 'open'}><summary>${I('settings', 16)} ${esc(
              [can.settings_name && 'Name', can.settings_hours && 'timings', can.settings_payments && 'payments, delivery & printing']
                .filter(Boolean)
                .join(', ')
                .replace(/^./, c => c.toUpperCase()),
            )} <span class="muted small">${esc(m.name)}${m.hours ? ' · ' + hoursText(m.hours) : ' · no timings yet'}</span></summary>`
          : ''
      }${can.settings_name ? `<form class="card cn-openbar" id="cnname"><div><b>Canteen name</b><div class="muted small">Students see it on the menu, the order page and emails.</div><input name="name" maxlength="60" value="${esc(m.name)}" required></div><button class="btn soft">Save name</button><button type="button" class="btn" id="cnnamex">Reset to default</button></form>` : ''}
      ${
        can.settings_hours
          ? `<form class="card" id="cnhrs"><b>Canteen timings</b><div class="muted small">Students see these and can only order inside them. You still open the canteen each day.${m.hours ? '' : ' No timings yet: orders are taken whenever the canteen is open.'}</div>
        <div class="cn-hgrid"><label>Opens<input type="time" name="open" value="${m.hours?.open || '08:00'}" required></label><label>Closes<input type="time" name="close" value="${m.hours?.close || '20:00'}" required></label>
        <label>Last orders (min before closing)<input type="number" name="last" min="0" max="120" value="${m.hours?.last_order_min ?? 15}"></label></div>
        <div class="cn-days">${DAYS.map((d, i) => `<label class="chk"><input type="checkbox" name="d" value="${i}" ${(m.hours?.days || [1, 2, 3, 4, 5, 6]).includes(i) ? 'checked' : ''}> ${d}</label>`).join('')}</div>
        <p class="row"><button class="btn soft">Save timings</button>${m.hours ? '<button type="button" class="btn" id="cnhclr">No time limit</button>' : ''}</p></form>`
          : ''
      }
        ${
          can.settings_payments
            ? `<form class="card" id="cnpay"><b>Payments &amp; delivery</b><div class="muted small">No payment gateway: an order reaches the kitchen only after your staff confirm the payment (cash at the counter, or the UPI payment seen in the canteen's UPI app).</div>
          <div class="cn-note" style="margin-top:10px"><b>Cash is only for buying at the counter.</b> Orders placed online (pickup or delivery) are paid by UPI, so students can order online only once the canteen UPI ID is set below.</div>
          <div class="cn-hgrid"><label>Canteen UPI ID<input name="upi_id" value="${esc(m.pay.upi_id)}" placeholder="canteen@okhdfcbank" maxlength="100"></label><label>Name shown in UPI apps<input name="upi_name" value="${esc(m.pay.upi_name)}" placeholder="${esc(m.name)}" maxlength="60"></label>
          <label>Kitchen target (min, paid → ready)<input type="number" name="prep_sla_min" min="1" max="180" value="${m.pay.prep_sla_min ?? 15}"></label>
          <label>Delivery target (min, out → delivered)<input type="number" name="delivery_sla_min" min="1" max="180" value="${m.pay.delivery_sla_min ?? 20}"></label>
          <label>Minutes to pay before an order is cancelled<input type="number" name="pay_window_min" min="5" max="120" value="${m.pay.pay_window_min}"></label></div>
          <label class="chk" style="margin-top:10px"><input type="checkbox" name="delivery" ${m.pay.delivery ? 'checked' : ''}> Door delivery on campus</label>
          <div class="cn-hgrid"><label>Delivery charge (₹)<input type="number" name="delivery_fee" min="0" max="500" step="0.5" value="${m.pay.delivery_fee}"></label><label style="grid-column:span 2">Note for students<input name="delivery_note" maxlength="120" value="${esc(m.pay.delivery_note)}" placeholder="e.g. Hostels and academic blocks only"></label></div>
          <label>Blocks you deliver to <span class="muted small">(one per line; leave empty to use the campus's blocks${m.campus_blocks.length ? ': ' + esc(m.campus_blocks.slice(0, 6).join(', ')) + (m.campus_blocks.length > 6 ? '…' : '') : ''})</span></label><textarea name="delivery_blocks" rows="4" placeholder="Boys hostel A&#10;Girls hostel&#10;Main block">${esc((m.pay.delivery_blocks || []).join('\n'))}</textarea>
          <b style="display:block;margin-top:14px">Printing</b><div class="muted small">Bills and KOTs print by themselves on the <b>printer stations</b>: on the counter and kitchen computers, press <b>🖨 Printer on this computer</b> (on the Counter, Orders or Kitchen screen) once. It has the start file that prints with no print window. Other screens send their prints there; with no station on, a screen prints on its own printer.</div>
          <div class="cn-hgrid"><label>Paper width<select name="paper"><option value="80" ${m.pay.paper !== '58' ? 'selected' : ''}>80 mm</option><option value="58" ${m.pay.paper === '58' ? 'selected' : ''}>58 mm</option></select></label><label>Tagline on the bill<input name="tagline" maxlength="80" value="${esc(m.pay.tagline || '')}" placeholder="e.g. Good Food Good Fuel"></label><label>Bill footer<input name="bill_footer" maxlength="120" value="${esc(m.pay.bill_footer ?? '')}"></label></div>
          <label class="chk"><input type="checkbox" name="auto_bill" ${m.pay.auto_bill !== false ? 'checked' : ''}> Print the bill as soon as a payment is taken at the counter</label>
          <div class="muted small" style="margin-top:8px">Where do KOTs print?</div>
          <label class="chk"><input type="radio" name="kot_where" value="counter" ${m.pay.kot_at_counter !== false && !m.pay.auto_kot ? 'checked' : ''}> On the counter printer, right after the bill (one printer)</label>
          <label class="chk"><input type="radio" name="kot_where" value="kitchen" ${m.pay.auto_kot ? 'checked' : ''}> On a kitchen printer, from the kitchen screen</label>
          <label class="chk"><input type="radio" name="kot_where" value="none" ${m.pay.kot_at_counter === false && !m.pay.auto_kot ? 'checked' : ''}> Don't print KOTs (the kitchen works from the screen)</label>
          <p class="row"><button type="button" class="btn" id="cntestp">${I('file', 15)} Print test page</button></p>
          <p class="row"><button class="btn soft">Save payments, delivery &amp; printing</button></p></form>`
            : ''
        }${acc.rename ? '</details>' : ''}
      ${can.settings_hours || can.menu_items ? timeMenusCard(m, all_) : ''}
      <p class="row cn-mbtns">${can.menu_items ? `<button class="btn primary" id="additem">${I('plus', 16)} Add item</button><button class="btn soft" id="addcombo">${I('plus', 16)} Add combo</button>` : ''}${can.menu_categories ? `<button class="btn soft" id="addcat">${I('plus', 16)} Add category</button>` : ''}${can.menu_upload ? `<button class="btn soft" id="upmenu">${I('file', 16)} Upload menu</button>` : ''}${can.menu_deals ? '<button class="btn soft" id="eodall">🌙 Sale on everything</button>' : ''}${can.menu_deals && all_.some(i => i.deal) ? '<button class="btn" id="enddeals">End all deals</button>' : ''}</p>
      ${
        groups
          .map(
            g => `<section class="cn-cat"><div class="cn-ch"><h2>${esc(g.name)}</h2>${g.id && can.menu_categories ? `<span><button class="iconbtn" data-up="${g.id}" aria-label="Move ${esc(g.name)} up" ${cats[0]?.id === g.id ? 'disabled' : ''}>▲</button><button class="iconbtn" data-ren="${g.id}" aria-label="Rename">${I('pencil', 15)}</button><button class="iconbtn" data-cdel="${g.id}" aria-label="Remove category">${I('x', 15)}</button></span>` : ''}</div>
        <div class="card cn-list">${g.items.map(itemRow).join('') || '<p class="muted small">No items yet.</p>'}</div></section>`,
          )
          .join('') ||
        '<div class="card empty"><span class="et">Start your menu</span><span>Add a category (Snacks, Meals, Drinks…) and then its items with prices.</span></div>'
      }`;
    wire();
    wireTimeMenus(m, all_, draw);
    const hf = document.getElementById('cnhrs');
    if (hf) {
      hf.onsubmit = async e => {
        e.preventDefault();
        try {
          await api('/canteen/hours', {
            method: 'PUT',
            body: {
              open: hf.open.value,
              close: hf.close.value,
              last_order_min: +hf.last.value,
              days: [...hf.querySelectorAll('[name=d]:checked')].map(x => +x.value),
            },
          });
          toast('Timings saved');
          draw();
        } catch (er) {
          toast(er.message);
        }
      };
      const hc = document.getElementById('cnhclr');
      if (hc)
        hc.onclick = async () => {
          try {
            await api('/canteen/hours', { method: 'PUT', body: { clear: true } });
            toast('Time limit removed');
          } catch (e) {
            toast(e.message);
          }
          draw();
        };
    }
    const pf = document.getElementById('cnpay');
    if (pf)
      pf.onsubmit = async e => {
        e.preventDefault();
        try {
          await api('/canteen/payments', {
            method: 'PUT',
            body: {
              upi_id: pf.upi_id.value.trim(),
              upi_name: pf.upi_name.value.trim(),
              pay_window_min: +pf.pay_window_min.value,
              delivery: pf.delivery.checked,
              delivery_fee: +pf.delivery_fee.value,
              delivery_note: pf.delivery_note.value,
              delivery_blocks: pf.delivery_blocks.value,
              paper: pf.paper.value,
              tagline: pf.tagline.value,
              bill_footer: pf.bill_footer.value,
              auto_bill: pf.auto_bill.checked,
              auto_kot: pf.kot_where.value === 'kitchen',
              kot_at_counter: pf.kot_where.value === 'counter',
              prep_sla_min: +pf.prep_sla_min.value,
              delivery_sla_min: +pf.delivery_sla_min.value,
            },
          });
          toast('Payments & delivery saved');
        } catch (er) {
          toast(er.message);
        }
      };
    // a sample bill and KOT with the saved settings, to check the printer, paper width and layout (not recorded anywhere)
    const tp = document.getElementById('cntestp');
    if (tp)
      tp.onclick = async () => {
        const pr = { paper: pf.paper.value, footer: pf.bill_footer.value, tagline: pf.tagline.value };
        const o = {
          token_no: 0,
          token: '#000',
          bill_no: 'TEST',
          name: 'Printer test',
          cashier: 'Test',
          channel: 'counter',
          service: 'takeaway',
          paid_at: new Date().toISOString(),
          accepted_at: new Date().toISOString(),
          items: [{ name: 'Test item (not a sale)', qty: 1, price_paise: 100 }],
          total_paise: 100,
          pay_mode: 'cash',
          note: 'printer test',
        };
        await printHtml(billHtml(o, m.name, pr, false));
        if (pf.kot_where.value !== 'none') await printHtml(kotHtml(o, m.name, pr, false));
        toast('Test page sent to the printer');
      };
    const nx = document.getElementById('cnnamex');
    if (nx)
      nx.onclick = async () => {
        if (!confirm('Remove the canteen name? Students will see the default name.')) return;
        try {
          const r = await api('/canteen/name', { method: 'PUT', body: { name: '' } });
          toast(`Name reset to “${r.name}”`);
          draw();
        } catch (er) {
          toast(er.message);
        }
      };
    const nf = document.getElementById('cnname');
    if (nf)
      nf.onsubmit = async e => {
        e.preventDefault();
        try {
          await api('/canteen/name', { method: 'PUT', body: { name: nf.name.value } });
          toast('Name saved');
        } catch (er) {
          toast(er.message);
        }
      };
    // an A4 poster for the counter or notice board: name, timings, big QR, the short link
    document.getElementById('cnposter').onclick = () => {
      const w = window.open('', '_blank');
      if (!w) return toast('Allow pop-ups to print the poster');
      w.document
        .write(`<!doctype html><meta charset="utf-8"><title>${esc(m.name)} QR</title><style>body{font-family:Inter,Arial,sans-serif;text-align:center;margin:0;padding:48px 24px;color:#0F172A}h1{font-size:44px;margin:0 0 8px}p{font-size:20px;margin:6px 0;color:#475569}img{width:min(70vw,420px);height:auto;margin:28px auto;display:block}.u{font:600 22px ui-monospace,monospace;color:#1E4B8F}.s{display:flex;justify-content:center;gap:28px;margin-top:24px;font-size:18px}.s b{display:block;font-size:30px;color:#1E4B8F}@media print{button{display:none}}</style>
        <h1>${esc(m.name)}</h1><p>Scan to see the menu and order ahead</p>${m.hours ? `<p>${esc(hoursText(m.hours))}</p>` : ''}<img src="${location.origin}/api/canteen-qr/${esc(m.slug)}.svg" alt=""><div class="u">${esc(m.link)}</div>
        <div class="s"><div><b>1</b>Scan</div><div><b>2</b>Order</div><div><b>3</b>Get a token</div><div><b>4</b>Collect &amp; pay</div></div><p style="margin-top:28px"><button id="pp" style="font-size:18px;padding:10px 22px">Print</button></p>`);
      w.document.close();
      const pb = w.document.getElementById('pp');
      if (pb) pb.onclick = () => w.print();
    }; // set from here: the page's own inline script would not run (Content-Security-Policy)
    document.getElementById('cncopy').onclick = () => {
      navigator.clipboard?.writeText(main.querySelector('.cn-link').textContent).then(
        () => toast('Link copied'),
        () => toast('Copy the link from the box'),
      );
    };
    const catForm = (n = '') =>
      `<h3>${n ? 'Rename category' : 'New category'}</h3><label>Name</label><input name="name" required maxlength="60" value="${esc(n)}" placeholder="e.g. Snacks">`;
    const on = (id, fn) => {
      const el = document.getElementById(id);
      if (el) el.onclick = fn;
    };
    on('addcat', () =>
      dlg(catForm(), async f => {
        await api('/canteen/categories', { method: 'POST', body: { name: f.name.value } });
        draw();
      }),
    );
    const itemForm = (
      it = {},
    ) => `<h3>${it.id ? 'Edit item' : 'New item'}</h3><label>Name</label><input name="name" required maxlength="80" value="${esc(it.name || '')}" placeholder="e.g. Masala dosa">
      <label>Price (₹)</label><input name="price" required inputmode="decimal" value="${it.price_paise != null ? it.price_paise / 100 : ''}" placeholder="e.g. 40">
      <label>Category</label><select name="category_id"><option value="">No category</option>${cats.map(c => `<option value="${c.id}" ${c.id === it.category_id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <label>Description <span class="muted small">(optional)</span></label><input name="description" maxlength="200" value="${esc(it.description || '')}">
      <label class="chk"><input type="checkbox" name="is_veg" ${it.is_veg === 0 ? '' : 'checked'}> Vegetarian</label>
      ${emojiPick(it)}${it.img ? showPick(it) : ''}`;
    // the emoji (Automatic = from the name) and, for an item with a photo, whether the menu shows the photo or the emoji
    const emojiPick =
      it => `<label>Emoji <span class="muted small">(${it.img ? 'shown if you choose the emoji below' : 'shown when the item has no photo'})</span></label>
      <div class="cn-emopick" role="radiogroup" aria-label="Emoji">
        <label class="cn-emoauto"><input type="radio" name="emoji" value="" ${it.emoji ? '' : 'checked'}><span><b class="cn-emoa" aria-hidden="true">${emojiFor(it.name || '', cats.find(c => c.id === it.category_id)?.name || '')}</b>Automatic<small>from the name</small></span></label>
        ${EMOJI_GROUPS.map(([g, list]) => `<div class="cn-emog"><span class="muted small">${g}</span><div>${list.map(e => `<label title="${e}"><input type="radio" name="emoji" value="${e}" ${it.emoji === e ? 'checked' : ''} aria-label="${e}"><span>${e}</span></label>`).join('')}</div></div>`).join('')}</div>`;
    const showPick =
      it => `<label>On the menu, show</label><div class="cn-opts"><label class="cn-opt"><input type="radio" name="show_photo" value="1" ${it.show_photo !== 0 ? 'checked' : ''}><span><b>The photo</b></span></label>
      <label class="cn-opt"><input type="radio" name="show_photo" value="0" ${it.show_photo === 0 ? 'checked' : ''}><span><b>The emoji</b></span></label></div>`;
    const look = f => ({
      emoji: f.querySelector('[name=emoji]:checked')?.value || '',
      ...(f.querySelector('[name=show_photo]') ? { show_photo: f.querySelector('[name=show_photo]:checked')?.value === '1' } : {}),
    });
    const body = f => ({
      name: f.name.value,
      price: f.price.value,
      category_id: f.category_id.value,
      description: f.description.value,
      is_veg: f.is_veg.checked,
      ...look(f),
    });
    // a combo: its parts (menu items, not other combos) with how many of each; the price is the combo's own, the saving is shown as you go
    const comboForm = (c = {}) => {
      const have = Object.fromEntries((c.parts || []).map(p => [p.id, p.qty])),
        items = all_.filter(x => x.active && !x.is_combo);
      return `<h3>${c.id ? 'Edit combo' : 'New combo'}</h3><label>Name</label><input name="name" required maxlength="80" value="${esc(c.name || '')}" placeholder="e.g. Lunch combo">
      <label>Combo price (₹)</label><input name="price" required inputmode="decimal" value="${c.price_paise != null ? c.price_paise / 100 : ''}" placeholder="e.g. 99">
      <label>Category</label><select name="category_id"><option value="">No category</option>${cats.map(x => `<option value="${x.id}" ${x.id === c.category_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
      <label>What is in it <span class="muted small">(set how many of each)</span></label><div class="cn-cparts">${
        items
          .map(
            x => `<label class="cn-cpart"><span>${vegDot(x.is_veg)} ${esc(x.name)} <span class="muted small">${rupees(x.price_now)}</span></span>
        <input type="number" min="0" max="20" name="part" data-id="${x.id}" data-price="${x.price_now}" value="${have[x.id] || 0}" aria-label="How many ${esc(x.name)}"></label>`,
          )
          .join('') || '<p class="muted small">Add items to the menu first.</p>'
      }</div>
      <div class="cn-csum muted small" id="csum"></div>${emojiPick(c)}`;
    };
    const comboBody = f => ({
      name: f.name.value,
      price: f.price.value,
      category_id: f.category_id.value,
      emoji: f.querySelector('[name=emoji]:checked')?.value || '',
      parts: [...f.querySelectorAll('[name=part]')].filter(x => +x.value > 0).map(x => ({ item_id: x.dataset.id, qty: +x.value })),
    });
    const comboLive = d => {
      const f = d.querySelector('form'),
        out = d.querySelector('#csum'),
        sum = () => {
          const worth = [...f.querySelectorAll('[name=part]')].reduce((a, x) => a + (+x.value || 0) * +x.dataset.price, 0),
            price = Math.round(Number(f.price.value) * 100) || 0;
          out.innerHTML = worth
            ? `Items worth ${rupees(worth)}${price ? (price < worth ? ` · <b class="cn-save">saves ${rupees(worth - price)}</b>` : ' · no saving at this price') : ''}`
            : 'Pick at least one item';
        };
      f.addEventListener('input', sum);
      sum();
      emoLive(d);
      return d;
    };
    // the "Automatic" choice shows what the name would give, as it is typed
    const emoLive = d => {
      const f = d.querySelector('form') || d,
        a = f.querySelector('.cn-emoa');
      if (!a) return;
      const upd = () => {
        a.textContent = emojiFor(f.name.value, f.category_id.selectedOptions[0]?.textContent || '');
      };
      f.name.addEventListener('input', upd);
      f.category_id.addEventListener('change', upd);
    };
    const dealForm = (
      t,
      kinds,
    ) => `<h3>${t}</h3><label>Type</label><select name="kind">${kinds.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>
      <label>Discount (%)</label><input name="pct" type="number" min="1" max="90" required value="20"><label>For how long</label><select name="mins"><option value="15">15 minutes</option><option value="30" selected>30 minutes</option><option value="60">1 hour</option><option value="120">2 hours</option><option value="240">4 hours</option><option value="0">Until I end it (discount only)</option></select>
      <p class="muted small">Students see the badge and the new price straight away; a flash or end-of-day sale also pops up on their menu.</p>`;
    main.querySelectorAll('[data-photo]').forEach(
      b =>
        (b.onclick = () => {
          const it = all_.find(x => x.id === b.dataset.photo);
          const d = dlg(
            `<h3>Photo &amp; emoji · ${esc(it.name)}</h3><p class="muted small">Shown to students, at the counter and in the kitchen. Not printed on bills or KOTs.</p>
        <div class="cn-phprev">${it.img ? `<img src="${it.img}" alt="">` : '<span class="muted">No photo yet</span>'}</div>
        <input type="file" accept="image/*" name="file" aria-label="Choose a photo">${it.img ? '<p><button type="button" class="btn danger" id="phdel">Remove photo</button></p>' : ''}
        ${it.img ? showPick(it) : ''}${emojiPick(it)}`,
            async f => {
              const file = f.file.files[0];
              if (file) await api(`/canteen/items/${it.id}/photo`, { method: 'PUT', body: { data: await shrinkImg(file) } });
              await api('/canteen/items/' + it.id, { method: 'PATCH', body: look(f) });
              toast(file ? 'Photo saved' : 'Saved');
              draw();
            },
          );
          d.querySelector('[name=file]').onchange = async e => {
            const file = e.target.files[0];
            if (file) d.querySelector('.cn-phprev').innerHTML = `<img src="${await shrinkImg(file)}" alt="">`;
          };
          const pd = d.querySelector('#phdel');
          if (pd)
            pd.onclick = async () => {
              try {
                await api(`/canteen/items/${it.id}/photo`, { method: 'DELETE' });
                d.close();
                toast('Photo removed');
                draw();
              } catch (e) {
                toast(e.message);
              }
            };
        }),
    );
    main.querySelectorAll('[data-deal]').forEach(
      b =>
        (b.onclick = () => {
          const it = all_.find(x => x.id === b.dataset.deal);
          const d = dlg(
            dealForm(`Deal on ${esc(it.name)} (${rupees(it.price_paise)})`, [
              ['flash', '⚡ Flash sale'],
              ['eod', '🌙 End-of-day sale'],
              ['discount', 'Discount'],
            ]) + (it.deal ? '<p><button type="button" class="btn danger" id="nodeal">End this deal</button></p>' : ''),
            async f => {
              await api('/canteen/items/' + it.id, { method: 'PATCH', body: { deal_pct: +f.pct.value, deal_kind: f.kind.value, deal_minutes: +f.mins.value } });
              toast('Deal is live');
              draw();
            },
          );
          const nd = d.querySelector('#nodeal');
          if (nd)
            nd.onclick = async () => {
              await api('/canteen/items/' + it.id, { method: 'PATCH', body: { deal_pct: 0 } });
              d.close();
              toast('Deal ended');
              draw();
            };
        }),
    );
    on('eodall', () =>
      dlg(
        dealForm('Sale on everything in stock', [
          ['eod', '🌙 End-of-day sale'],
          ['flash', '⚡ Flash sale'],
        ]),
        async f => {
          if (!+f.mins.value) throw new Error('Pick how long the sale runs');
          const r = await api('/canteen/deals/all', { method: 'POST', body: { pct: +f.pct.value, minutes: +f.mins.value, kind: f.kind.value } });
          toast(`Sale on ${r.items} items`);
          draw();
        },
      ),
    );
    const ed = document.getElementById('enddeals');
    if (ed)
      ed.onclick = async () => {
        if (!confirm('End every deal now?')) return;
        try {
          await api('/canteen/deals', { method: 'DELETE' });
          toast('All deals ended');
        } catch (e) {
          toast(e.message);
        }
        draw();
      };
    on('additem', () =>
      emoLive(
        dlg(itemForm({ category_id: cats[0]?.id }), async f => {
          await api('/canteen/items', { method: 'POST', body: body(f) });
          toast('Item added');
          draw();
        }),
      ),
    );
    on('addcombo', () =>
      comboLive(
        dlg(
          comboForm({ category_id: cats[0]?.id }),
          async f => {
            await api('/canteen/combos', { method: 'POST', body: comboBody(f) });
            toast('Combo added');
            draw();
          },
          'Add combo',
        ),
      ),
    );
    // ---- Upload menu (CSV or Excel): choose a file → match its columns → preview (nothing saved) → Import. The server reads and checks; this only maps. ----
    const MU_F = [
      ['name', 'Item name', 1],
      ['price', 'Price (₹)', 1],
      ['category', 'Category'],
      ['description', 'Description'],
      ['is_veg', 'Veg (yes / no)'],
      ['sold_out', 'Sold out (yes / no)'],
      ['active', 'On the menu (yes / no)'],
      ['sort_order', 'Order in its category'],
      ['deal_pct', 'Deal %'],
      ['deal_kind', 'Deal type'],
      ['deal_minutes', 'Deal minutes'],
    ];
    // header names a file may use for each field, compared without case, spaces, underscores or symbols ("Item Name", "item_name", "Price (₹)")
    const MU_SYN = {
      name: ['name', 'item', 'itemname', 'dish', 'dishname'],
      price: ['price', 'rate', 'mrp', 'amount', 'cost'],
      category: ['category', 'section', 'group'],
      description: ['description', 'desc', 'details'],
      is_veg: ['isveg', 'veg', 'type', 'vegnonveg'],
      sold_out: ['soldout'],
      active: ['active'],
      sort_order: ['sortorder', 'order'],
      deal_pct: ['dealpct', 'deal', 'discount'],
      deal_kind: ['dealkind', 'dealtype'],
      deal_minutes: ['dealminutes', 'dealmins'],
    };
    const norm = v =>
        String(v)
          .toLowerCase()
          .replace(/[^a-z0-9]/g, ''),
      muKey = 'canteen-map-' + m.slug;
    const guess = (cols, saved) => {
      const used = new Set(),
        map = {},
        take = (f, i) => {
          if (i >= 0 && !used.has(i)) {
            map[f] = i;
            used.add(i);
          }
        };
      for (const [f] of MU_F) take(f, cols.indexOf(saved[f])); // the columns picked last time on this campus come first
      for (const [f] of MU_F)
        if (map[f] == null)
          take(
            f,
            cols.findIndex((c, i) => !used.has(i) && MU_SYN[f].includes(norm(c))),
          );
      return map;
    };
    const download = async (path, name, err) => {
      try {
        const res = await api(path, { raw: true });
        if (!res.ok) throw new Error('Could not download');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(await res.blob());
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      } catch (e) {
        err.textContent = e.message;
      }
    };
    on('upmenu', () => {
      const d = dlg('<h3>Upload menu</h3><div id="mu"></div>', async () => {}),
        f = d.querySelector('form'),
        box = d.querySelector('#mu'),
        go = d.querySelector('button[value=ok]'),
        err = d.querySelector('#derr');
      d.classList.add('mu');
      go.id = 'mugo';
      go.parentElement.prepend(err);
      let rd = null,
        file = '',
        rows = null,
        step = 1; // the message sits in the sticky button row: always in sight
      const show = (html, label, ready = true) => {
        box.innerHTML = html;
        go.textContent = label;
        go.disabled = !ready;
        err.textContent = '';
      };
      const pick = () => {
        step = 1;
        show(
          `<p class="muted small">A .csv or .xlsx file with one item per row and the column names in the first row. Next you match its columns, then see what will change before anything is saved.</p>
        <label class="mu-file">${I('file', 22)}<b>Choose a .csv or .xlsx file</b><span class="muted small">Up to 500 items, 5 MB</span><input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label>
        <div class="mu-dl"><span class="muted small"><b>Download a file to fill in:</b> your current menu, the Excel template with dropdowns (category, Veg / Non-veg, Yes / No, deal type) and sample dishes, the same sample as a CSV, or an empty CSV. A CSV can't hold dropdowns. Edit it and upload it here; a name already on the menu updates that item.</span>
          <button type="button" class="btn soft" data-dl="current">${I('download', 15)} Download my current menu</button><button type="button" class="btn soft" data-dl="xlsx">${I('download', 15)} Template with dropdowns (Excel)</button><button type="button" class="btn soft" data-dl="sample">${I('download', 15)} Sample (CSV)</button><button type="button" class="btn soft" data-dl="template">${I('download', 15)} Empty template (CSV)</button></div>`,
          'Next',
          false,
        );
        const inp = box.querySelector('input[type=file]');
        inp.onchange = () => {
          go.disabled = !inp.files.length;
          if (inp.files.length) act(read);
        };
        box.querySelector('[data-dl=template]').onclick = () => download('/canteen/menu-template.csv', 'canteen-menu-template.csv', err);
        box.querySelector('[data-dl=xlsx]').onclick = () => download('/canteen/menu-template.xlsx', 'canteen-menu-template.xlsx', err);
        box.querySelector('[data-dl=sample]').onclick = () => download('/canteen/menu-sample.csv', 'canteen-menu-sample.csv', err);
        box.querySelector('[data-dl=current]').onclick = () => download('/canteen/menu-export.csv', `canteen-menu-${m.slug}.csv`, err);
      };
      const read = async () => {
        const fl = box.querySelector('input[type=file]').files[0];
        if (!fl) throw new Error('Choose a file first');
        if (/\.xls$/i.test(fl.name)) throw new Error('This is an old Excel file (.xls). Save it as .xlsx or .csv and upload that');
        if (fl.size > 5 * 1024 * 1024) throw new Error('The file is bigger than 5 MB: a menu file is usually a few KB');
        go.textContent = 'Reading…';
        const data = await new Promise((ok, no) => {
          const r = new FileReader();
          r.onload = () => ok(r.result);
          r.onerror = () => no(new Error('Could not open the file'));
          r.readAsDataURL(fl);
        });
        rd = await api('/canteen/menu/read', { method: 'POST', body: { name: fl.name, data } });
        file = fl.name;
        mapping(guess(rd.columns, ls.get(muKey, {})));
      };
      const chosen = () => Object.fromEntries([...box.querySelectorAll('[data-map]')].filter(s => s.value !== '').map(s => [s.dataset.map, +s.value]));
      const mapping = map => {
        step = 2;
        show(
          `<p class="muted small"><b>${esc(file)}</b> · ${rd.total} row${rd.total === 1 ? '' : 's'}. Pick the column that holds each field; <b>Item name</b> and <b>Price</b> are needed.</p>
        <div class="mu-map">${MU_F.map(([k, l, req]) => `<label><span>${l}${req ? ' <b class="mu-req" aria-label="needed">*</b>' : ''}</span><select data-map="${k}"><option value="">Not in my file</option>${rd.columns.map((c, i) => `<option value="${i}" ${map[k] === i ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select><small class="muted" data-eg="${k}"></small></label>`).join('')}</div>
        <p><button type="button" class="btn soft" id="muother">Choose another file</button></p>`,
          'Preview',
        );
        const eg = () => {
          for (const s of box.querySelectorAll('[data-map]'))
            box.querySelector(`[data-eg=${s.dataset.map}]`).textContent =
              s.value === '' ? '' : rd.rows[0][+s.value] ? 'e.g. ' + rd.rows[0][+s.value].slice(0, 40) : 'first row: empty';
          go.disabled = !box.querySelector('[data-map=name]').value || !box.querySelector('[data-map=price]').value;
        };
        box.querySelectorAll('[data-map]').forEach(s => (s.onchange = eg));
        eg();
        box.querySelector('#muother').onclick = pick;
      };
      const preview = async () => {
        const map = chosen();
        ls.set(muKey, Object.fromEntries(Object.entries(map).map(([k, i]) => [k, rd.columns[i]]))); // remembered by column name for the next upload
        rows = rd.rows.map((r, i) => ({ ...Object.fromEntries(Object.entries(map).map(([k, c]) => [k, r[c]])), row: rd.lines[i] }));
        go.textContent = 'Checking…';
        const p = await api('/canteen/menu/import', { method: 'POST', body: { rows, dry_run: true } });
        step = 3;
        const dup = p.duplicates?.count
          ? `<p class="mu-note small"><b>${p.duplicates.count} name${p.duplicates.count === 1 ? ' appears' : 's appear'} more than once on your menu already:</b> ${p.duplicates.names.map(esc).join(', ')}${p.duplicates.count > 5 ? '…' : ''}. A row with that name updates the oldest one; remove the extra copies from the menu when you can.</p>`
          : '';
        show(
          `<div class="mu-sum">${[
            [p.added, 'to add'],
            [p.updated, 'to update', p.moved ? `${p.moved} of them move${p.moved === 1 ? 's' : ''} category` : ''],
            [p.categories_created, p.categories_created === 1 ? 'new category' : 'new categories'],
            [p.rejected.length, 'skipped'],
          ]
            .map(([n, l, sub], i) => `<div class="${i === 3 && n ? 'bad' : ''}"><b>${n}</b> ${l}${sub ? `<small>${sub}</small>` : ''}</div>`)
            .join('')}</div>
          <p class="muted small">A name already on the menu, in any category and whatever the capitals or spaces, updates that item (price, description, veg, sold out, order, deal); the file's spelling replaces the stored one; a different category in the file moves it there, an empty one leaves it where it is. A deal with the item's own % and type keeps its end time (change the % or type, or use the deal buttons, to restart it). Other names are added. Each name once per file. Nothing is removed, and nothing is saved until you press Import.</p>${dup}
          ${p.rejected.length ? `<b class="small">Rows that will be skipped</b><ul class="mu-rej">${p.rejected.map(r => `<li><b>Row ${r.row}</b> ${esc(r.reason)}</li>`).join('')}</ul>` : ''}
          <p><button type="button" class="btn soft" id="muback">Back to the columns</button></p>`,
          'Import',
          p.added + p.updated > 0,
        );
        box.querySelector('#muback').onclick = () => mapping(map);
      };
      const importNow = async () => {
        go.textContent = 'Importing…';
        const r = await api('/canteen/menu/import', { method: 'POST', body: { rows, dry_run: false } });
        d.close();
        toast(`Added ${r.added}, updated ${r.updated}${r.moved ? ` (${r.moved} moved)` : ''}, skipped ${r.rejected.length}`);
        draw();
      };
      // one button walks the steps (Next → Preview → Import); a failed step stays put with its message
      const act = async fn => {
        const label = go.textContent;
        go.disabled = true;
        err.textContent = '';
        try {
          await fn();
        } catch (e) {
          err.textContent = e.message;
          go.textContent = label;
          go.disabled = false;
        }
      };
      f.onsubmit = e => {
        if (e.submitter?.value !== 'ok') return;
        e.preventDefault();
        if (!go.disabled) act(step === 1 ? read : step === 2 ? preview : importNow);
      };
      pick();
    });
    main.querySelectorAll('[data-edit]').forEach(
      b =>
        (b.onclick = () => {
          const it = all_.find(x => x.id === b.dataset.edit);
          if (it.is_combo)
            return comboLive(
              dlg(comboForm(it), async f => {
                await api('/canteen/combos/' + it.id, { method: 'PATCH', body: comboBody(f) });
                toast('Combo saved');
                draw();
              }),
            );
          emoLive(
            dlg(itemForm(it), async f => {
              await api('/canteen/items/' + it.id, { method: 'PATCH', body: body(f) });
              draw();
            }),
          );
        }),
    );
    main.querySelectorAll('[data-av]').forEach(
      b =>
        (b.onchange = async () => {
          try {
            await api('/canteen/items/' + b.dataset.av, { method: 'PATCH', body: { available: b.checked } });
            toast(
              b.checked
                ? 'Available: students and the counter can order it again'
                : 'Unavailable: shown greyed out; nobody can order it until you switch it back',
            );
            b.closest('.cn-item')?.classList.toggle('na', !b.checked);
          } catch (e) {
            toast(e.message);
            b.checked = !b.checked;
          }
        }),
    );
    main.querySelectorAll('[data-so]').forEach(
      b =>
        (b.onchange = async () => {
          try {
            await api('/canteen/items/' + b.dataset.so, { method: 'PATCH', body: { sold_out: b.checked } });
            toast(
              b.checked
                ? 'Marked sold out'
                : m.left?.[b.dataset.so] === 0
                  ? 'Back on the menu, but the store is out of its recipe stock: stock in or count it, or it goes sold out again with the next stock change'
                  : 'Back in stock',
              6000,
            );
          } catch (e) {
            toast(e.message);
            b.checked = !b.checked;
          }
        }),
    );
    const fq = n => (Math.round(n * 1000) / 1000).toLocaleString('en-IN'),
      SUB = { kg: ['g', 1000], litre: ['ml', 1000] };
    main.querySelectorAll('[data-rec]').forEach(
      b =>
        (b.onclick = () => {
          const it = all_.find(x => x.id === b.dataset.rec),
            inv = id => m.stock_items.find(s => s.id === id),
            had = m.recipes.filter(r => r.item_id === it.id),
            mine = had.filter(r => inv(r.inv_id)),
            gone = had.length - mine.length;
          const line = (r = {}) => {
            const s = inv(r.inv_id),
              sub = s && SUB[s.unit] && r.qty < 1;
            return `<div class="cn-recl"><select data-ri aria-label="Stock item"><option value="">Stock item…</option>${m.stock_items.map(x => `<option value="${x.id}" ${x.id === r.inv_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
        <input data-rq inputmode="decimal" aria-label="Quantity per plate" placeholder="per plate" value="${r.qty ? fq(sub ? r.qty * SUB[s.unit][1] : r.qty) : ''}"><select data-ru aria-label="Unit">${s ? [s.unit, ...(SUB[s.unit] ? [SUB[s.unit][0]] : [])].map(u => `<option ${u === (sub ? SUB[s.unit][0] : s.unit) ? 'selected' : ''}>${u}</option>`).join('') : '<option>unit</option>'}</select><button type="button" class="iconbtn" data-rx aria-label="Remove this line">${I('x', 15)}</button></div>`;
          };
          const dd = dlg(
            `<h3>Recipe · ${esc(it.name)}</h3><p class="muted small">The stock one plate takes. When an order goes to the kitchen, its plates take this out of the inventory; a rejected order that was not cooked puts it back. When the store can't make one plate, the item goes sold out by itself and comes back when the stock does.</p>
        ${gone ? `<div class="cn-warn" style="display:block">${I('alert', 14)} ${gone} stock item${gone === 1 ? ' was' : 's were'} removed from the inventory, so ${gone === 1 ? 'it is' : 'they are'} left out of this recipe. Save to keep it that way.</div>` : ''}<div id="reclines">${(mine.length ? mine : [{}]).map(line).join('')}</div><p class="row"><button type="button" class="btn soft" id="recadd">${I('plus', 15)} Add a stock item</button></p>`,
            async () => {
              const lines = [...dd.querySelectorAll('.cn-recl')]
                .map(l => ({
                  inv_id: l.querySelector('[data-ri]').value,
                  q: String(l.querySelector('[data-rq]').value).trim(),
                  u: l.querySelector('[data-ru]').value,
                }))
                .filter(l => l.inv_id || l.q)
                .map(l => {
                  const s = inv(l.inv_id);
                  if (!s) throw new Error('Pick the stock item on each line (or remove the line)');
                  const q = Number(l.q.replace(/,/g, ''));
                  if (!(q > 0)) throw new Error(`Enter how much ${s.name} one plate takes`);
                  return { inv_id: s.id, qty: SUB[s.unit] && l.u === SUB[s.unit][0] ? q / SUB[s.unit][1] : q };
                });
              const r = await api(`/canteen/items/${it.id}/recipe`, { method: 'PUT', body: { lines } });
              toast(
                !lines.length
                  ? 'Recipe removed: orders no longer take stock for this item'
                  : r.left === 0
                    ? 'Recipe saved. The store is short of it, so the item is sold out until stock comes in'
                    : `Recipe saved · the store has enough for ${r.left} plate${r.left === 1 ? '' : 's'}`,
                6000,
              );
              draw();
            },
            'Save recipe',
          );
          const wireL = () =>
            dd.querySelectorAll('.cn-recl').forEach(l => {
              l.querySelector('[data-rx]').onclick = () => l.remove();
              l.querySelector('[data-ri]').onchange = e => {
                const s = inv(e.target.value);
                l.querySelector('[data-ru]').innerHTML = s
                  ? [s.unit, ...(SUB[s.unit] ? [SUB[s.unit][0]] : [])].map(u => `<option>${u}</option>`).join('')
                  : '<option>unit</option>';
              };
            });
          dd.querySelector('#recadd').onclick = () => {
            dd.querySelector('#reclines').insertAdjacentHTML('beforeend', line());
            wireL();
          };
          wireL();
        }),
    );
    main.querySelectorAll('[data-del]').forEach(
      b =>
        (b.onclick = async () => {
          if (!confirm('Remove this item from the menu?')) return;
          try {
            await api('/canteen/items/' + b.dataset.del, { method: 'DELETE' });
          } catch (e) {
            toast(e.message);
          }
          draw();
        }),
    );
    main.querySelectorAll('[data-back]').forEach(
      b =>
        (b.onclick = async () => {
          try {
            await api('/canteen/items/' + b.dataset.back, { method: 'PATCH', body: { active: true } });
          } catch (e) {
            toast(e.message);
          }
          draw();
        }),
    );
    main.querySelectorAll('[data-price]').forEach(inp => {
      const was = inp.value;
      inp.onchange = async () => {
        try {
          await api('/canteen/items/' + inp.dataset.price, { method: 'PATCH', body: { price: inp.value } });
          toast('Price saved');
        } catch (e) {
          toast(e.message);
          inp.value = was;
        }
      };
      inp.onkeydown = e => {
        if (e.key === 'Enter') inp.blur();
      };
    });
    main.querySelectorAll('[data-up]').forEach(
      b =>
        (b.onclick = async () => {
          const i = cats.findIndex(c => c.id === b.dataset.up);
          if (i < 1) return;
          const order = cats.map(c => c.id);
          [order[i - 1], order[i]] = [order[i], order[i - 1]];
          try {
            for (const [k, id] of order.entries()) await api('/canteen/categories/' + id, { method: 'PATCH', body: { sort_order: k } });
          } catch (e) {
            toast(e.message);
          }
          draw();
        }),
    );
    main.querySelectorAll('[data-ren]').forEach(
      b =>
        (b.onclick = () =>
          dlg(catForm(cats.find(c => c.id === b.dataset.ren).name), async f => {
            await api('/canteen/categories/' + b.dataset.ren, { method: 'PATCH', body: { name: f.name.value } });
            draw();
          })),
    );
    main.querySelectorAll('[data-cdel]').forEach(
      b =>
        (b.onclick = async () => {
          if (!confirm('Remove this category?')) return;
          try {
            await api('/canteen/categories/' + b.dataset.cdel, { method: 'DELETE' });
            draw();
          } catch (e) {
            toast(e.message);
          }
        }),
    );
  }

  async function report() {
    const rr = ls.get('canteen-range', 'week');
    const r = await api(`/canteen/report?range=${rr === 'day' ? 'day' : rr === 'month' ? 'month' : 'week'}`),
      from = r.from,
      to_ = r.to;
    const invR = await api(`/canteen/inventory/report?range=${rr === 'day' ? 'day' : rr === 'month' ? 'month' : 'week'}`).catch(() => null); // owners and managers see the inventory too
    const max = Math.max(1, ...r.days.map(x => x.paise));
    main.innerHTML = `${head()}<div class="tabs">${[
      ['day', 'Today'],
      ['week', '7 days'],
      ['month', '30 days'],
    ]
      .map(([k, l]) => `<button class="tab ${rr === k ? 'on' : ''}" data-rr="${k}">${l}</button>`)
      .join('')}</div>
      <div class="cn-kpis">${[
        ['Collected orders', r.collected],
        ['Sales', rupees(r.revenue_paise)],
        ['Avg. order', rupees(r.aov_paise)],
        ['Discounts given', rupees(r.discount_paise)],
        ['Customers', r.customers],
        ['Repeat customers', r.repeat_customers],
        ['Pickups', r.pickups],
        ['Counter sales', rupees(r.channels.find(c => c.channel === 'counter').paise)],
        ['Online sales', rupees(r.channels.find(c => c.channel === 'online').paise)],
        ['Bill reprints', r.reprints],
        ['Cash taken', rupees(r.cash_paise)],
        ['UPI taken', rupees(r.upi_paise)],
        ['Deliveries', r.deliveries],
        ['Not paid in time', r.not_paid],
        [
          'Kitchen on time',
          r.sla.prep_total ? `${Math.round((r.sla.prep_on_time / r.sla.prep_total) * 100)}% <small class="muted">≤ ${r.sla.prep_target} min</small>` : '—',
        ],
        [
          'Delivery on time',
          r.sla.delivery_total
            ? `${Math.round((r.sla.delivery_on_time / r.sla.delivery_total) * 100)}% <small class="muted">≤ ${r.sla.delivery_target} min</small>`
            : '—',
        ],
        ['Avg. delivery time', r.sla.avg_delivery_min == null ? '—' : r.sla.avg_delivery_min + ' min'],
        ['Avg. prep time', r.avg_prep_min == null ? '—' : r.avg_prep_min + ' min'],
        ['Rejected', r.rejected],
        ['Cancelled', r.cancelled],
      ]
        .map(([l, v]) => `<div class="card"><span class="muted small">${l}</span><b>${v}</b></div>`)
        .join('')}</div>
      ${can.reports_csv ? `<p class="row"><button class="btn soft" id="cncsv">${I('download', 16)} Download orders (CSV)</button></p>` : ''}
      <div class="card"><b>Sales by day</b> <span class="muted small">collected orders</span><div class="cn-bars">${r.days.map(x => `<div title="${x.day}: ${x.orders} orders, ${rupees(x.paise)}">${x.paise && r.days.length <= 14 ? `<em>${rupees(x.paise)}</em>` : ''}<i style="height:${Math.round((x.paise / max) * 100)}%"></i><span>${x.day.slice(8)}</span></div>`).join('')}</div></div>
      ${
        r.hours.length
          ? `<div class="card"><b>Busy hours</b> <span class="muted small">orders by time placed</span><div class="cn-bars">${(() => {
              const hm = Math.max(1, ...r.hours.map(h => h.orders));
              return r.hours
                .map(
                  h =>
                    `<div title="${h.hour}:00 – ${h.orders} orders, ${rupees(h.paise)}"><em>${h.orders}</em><i style="height:${Math.round((h.orders / hm) * 100)}%;background:#F59E0B"></i><span>${h.hour}:00</span></div>`,
                )
                .join('');
            })()}</div></div>`
          : ''
      }
      <div class="cn-three">${donut('Payment mix', [
        ['Cash', r.cash_paise, rupees(r.cash_paise)],
        ['UPI', r.upi_paise, rupees(r.upi_paise)],
      ])}
        ${donut('Pickup vs delivery', [
          ['Pickup', r.pickups, r.pickups],
          ['Delivery', r.deliveries, r.deliveries],
        ])}
        ${donut(
          'Online vs counter',
          r.channels.map(c => [c.channel === 'counter' ? 'Counter (walk-in)' : 'Online', c.paise, rupees(c.paise)]),
        )}
        ${donut('Order outcomes', [
          ['Collected', r.collected, r.collected],
          ['Rejected', r.rejected, r.rejected],
          ['Cancelled / not paid', r.cancelled, r.cancelled],
        ])}</div>
      <div class="cn-two">${hbars(
        'Sales by category',
        r.categories.map(t => [esc(t.category), t.paise, rupees(t.paise)]),
        'No collected orders yet.',
      )}
        ${hbars(
          'Top items by quantity',
          r.top.slice(0, 8).map(t => [esc(t.name), t.qty, t.qty]),
          'No collected orders yet.',
        )}</div>
      ${invR && invR.rows.length ? `<div class="card"><b>Inventory · bought, used and wasted</b><div class="muted small">${rupees(invR.bought_paise)} bought · ${rupees(invR.waste_paise)} wasted</div><table class="cn-itab"><thead><tr><th>Item</th><th>In</th><th>Used</th><th>Wasted</th><th>Bought</th></tr></thead><tbody>${invR.rows.map(x => `<tr><td>${esc(x.item)}</td><td>${x.in} ${esc(x.unit)}</td><td>${x.use}</td><td>${x.waste}</td><td>${rupees(x.bought_paise)}</td></tr>`).join('')}</tbody></table></div>` : ''}
      <div class="card"><b>Cash drawer by staff</b><div class="muted small">Payments each person confirmed (counter sales and online orders), without refunded orders: match against the cash drawer and the UPI app.</div>
        <table class="cn-itab"><thead><tr><th>Staff</th><th>Orders</th><th>Counter</th><th>Cash</th><th>UPI</th></tr></thead><tbody>${r.staff.map(x => `<tr><td>${esc(x.name)}</td><td>${x.orders}</td><td>${x.counter}</td><td>${rupees(x.cash_paise)}</td><td>${rupees(x.upi_paise)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No payments yet.</td></tr>'}</tbody></table></div>
      <div class="cn-two"><div class="card"><b>Deals</b>${r.deals.map(t => `<div class="cn-item"><span>${esc(t.name)}</span><span><b>${t.qty}</b> sold <span class="muted small">· ${rupees(t.paise)} · −${rupees(t.discount_paise)}</span></span></div>`).join('') || '<p class="muted small">No deals sold in this period.</p>'}</div></div>
      ${(() => {
        const fb = r.feedback;
        if (!fb) return '';
        const st = n => `<span class="cn-stars ro" aria-label="${n} of 5">${'★'.repeat(Math.round(n))}<i>${'★'.repeat(5 - Math.round(n))}</i></span>`;
        return `<div class="card"><b>Student feedback</b> <span class="muted small">${fb.count ? `${fb.count} rating${fb.count === 1 ? '' : 's'} on ${fb.orders} order${fb.orders === 1 ? '' : 's'} · average <b>${fb.avg}</b> / 5` : 'Students rate each item after they collect their order (the email has a link).'}</span>
          ${fb.items.length ? `<table class="cn-itab"><thead><tr><th>Item</th><th>Average</th><th>Ratings</th><th>1–2 stars</th></tr></thead><tbody>${fb.items.map(t => `<tr><td>${esc(t.name)}</td><td>${st(t.avg)} ${t.avg}</td><td>${t.ratings}</td><td>${t.low ? `<b class="err">${t.low}</b>` : '0'}</td></tr>`).join('')}</tbody></table>` : '<p class="muted small">No ratings in this period yet.</p>'}
          ${fb.comments.length || fb.notes.length ? `<details><summary class="muted small">Comments (${fb.comments.length + fb.notes.length})</summary>${fb.comments.map(c => `<div class="cn-fb-c">${st(c.stars)} <b>${esc(c.item)}</b> “${esc(c.comment)}” <span class="muted small">· ${esc(c.name)} ${c.token} · ${c.day}</span></div>`).join('')}${fb.notes.map(c => `<div class="cn-fb-c"><b>Note</b> “${esc(c.note)}” <span class="muted small">· ${esc(c.name)} ${c.token} · ${c.day}</span></div>`).join('')}</details>` : ''}</div>`;
      })()}
      <div class="card"><b>Every item</b><table class="cn-itab"><thead><tr><th>Item</th><th>Category</th><th>Qty</th><th>Sales</th><th>Discount</th></tr></thead><tbody>${r.items_all.map(t => `<tr><td>${esc(t.name)}</td><td>${esc(t.category)}</td><td>${t.qty}</td><td>${rupees(t.paise)}</td><td>${t.discount_paise ? '−' + rupees(t.discount_paise) : '—'}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No collected orders yet.</td></tr>'}</tbody></table></div>
      <div class="cn-two">        ${r.refunds.length ? `<div class="card" style="grid-column:1/-1"><b>Refunds to give</b><div class="muted small">Paid orders that were then rejected: hand the money back at the counter.</div>${r.refunds.map(x => `<div class="cn-item"><span><span class="cn-tk sm">${x.token}</span> ${esc(x.name)} · ${esc(x.day)} · ${x.mode === 'upi' ? 'UPI ' + esc(x.ref || '') : 'Cash'}</span><b>${rupees(x.paise)}</b></div>`).join('')}</div>` : ''}
        <div class="card"><b>Why orders were rejected</b>${r.reasons.map(t => `<div class="cn-item"><span>${esc(t.reason)}</span><b>${t.count}</b></div>`).join('') || '<p class="muted small">None.</p>'}</div></div>`;
    wire();
    main.querySelectorAll('[data-rr]').forEach(
      b =>
        (b.onclick = () => {
          ls.set('canteen-range', b.dataset.rr);
          draw();
        }),
    );
    const csvb = document.getElementById('cncsv');
    if (csvb)
      csvb.onclick = async () => {
        try {
          const res = await api(`/canteen/orders.csv?from=${from}&to=${to_}`, { raw: true });
          if (!res.ok) throw new Error('Could not download');
          const a = document.createElement('a');
          a.href = URL.createObjectURL(await res.blob());
          a.download = `canteen-orders-${from}-to-${to_}.csv`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        } catch (e) {
          toast(e.message);
        }
      };
  }

  // Printers: kitchen sections, each with its network printer; a paid order's KOT prints as one slip per section (the counter keeps the full bill)
  async function printers() {
    const d = await api('/canteen/printers'),
      secs = d.sections,
      deskUrl = location.origin;
    const secRow =
      x => `<tr><td><b>${esc(x.name)}</b>${x.is_default ? ' <span class="pill p-low">Default</span>' : ''}${x.active ? '' : ' <span class="pill s-closed">Off</span>'}</td>
      <td class="mono">${x.printer_ip ? `${esc(x.printer_ip)}:${x.printer_port || 9100}` : `<span class="muted">${x.is_default ? 'no printer yet' : 'prints on the default'}</span>`}</td><td>${esc(x.paper || '80')} mm</td>
      <td>${x.last_status === 'ok' ? `<span class="cn-slip printed">${I('check', 12)} printed</span>` : x.last_status === 'error' ? `<span class="cn-slip failed" title="${esc(x.last_error || '')}">${I('alert', 12)} ${esc(x.last_error || 'failed')}</span>` : '<span class="muted small">—</span>'}${x.failed ? ` <span class="cn-slip failed">${x.failed} failed</span>` : ''}${x.waiting ? ` <span class="muted small">${x.waiting} waiting</span>` : ''}</td>
      <td style="white-space:nowrap"><button class="btn soft" data-ptest="${x.id}">Test print</button> <button class="btn" data-pedit="${x.id}">Edit</button> <button class="iconbtn" data-pdel="${x.id}" aria-label="Delete ${esc(x.name)}">✕</button></td></tr>`;
    main.innerHTML = `${head()}
      <div class="card cn-prt"><div class="cn-prth"><div><b>Kitchen printers</b><div class="muted small">Each section (Tea, Biryani, Pizza & Burger…) has its own printer. A paid order's KOT prints as one slip per section with only that section's items; the counter still prints the full bill.</div></div>
        <label class="cfrow" style="margin:0"><span><b>Section printers</b><small>${d.on ? 'On: KOTs print on the section printers' : 'Off: KOTs print as before'}</small></span><input type="checkbox" class="tgl" id="pon" role="switch" ${d.on ? 'checked' : ''}></label></div>
        <div class="cn-helper ${d.helper.online ? 'on' : ''}">${I(d.helper.online ? 'ccheck' : 'alert', 16)} <span><b>Print helper ${d.helper.online ? 'online' : 'not running'}</b> <span class="muted small">${d.helper.seen_at ? `last seen ${new Date(d.helper.seen_at).toLocaleString('en-IN', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}` : 'never seen'}</span>
          <span class="muted small" style="display:block">The desk is on the internet and cannot reach the kitchen printers by itself: one computer in the kitchen (on the printers' network) runs the print helper and sends every slip to its printer.</span></span>
          <button class="btn soft" id="pkey">${d.has_key ? 'Replace key' : 'Set up the print helper'}</button></div></div>
      <div class="card"><div class="cn-prth"><b>Sections</b><button class="btn primary" id="padd">${I('plus', 16)} Add section</button></div>
        ${secs.length ? `<div class="tblbox keep"><table class="cn-itab"><thead><tr><th>Section</th><th>Printer (IP:port)</th><th>Paper</th><th>Last print</th><th></th></tr></thead><tbody>${secs.map(secRow).join('')}</tbody></table></div>` : '<p class="muted small">No sections yet. Add one per kitchen counter that has its own printer (Tea, Biryani, Pizza & Burger…). The first one is the default: it prints the items of any section without a printer.</p>'}</div>
      ${
        secs.length
          ? `<div class="card"><b>Which section makes what</b><div class="muted small">Each menu category goes to one section. A category with no section goes to the default section.</div>
        <div class="cn-catsec">${d.categories.map(c => `<label><span>${esc(c.name)}</span><select data-csec="${c.id}"><option value="">Default (${esc(secs.find(x => x.is_default)?.name || '')})</option>${secs.map(x => `<option value="${x.id}" ${c.section_id === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>`).join('') || '<p class="muted small">Add menu categories on the Menu tab.</p>'}</div></div>`
          : ''
      }`;
    wire();
    const secForm = (
      x = {},
    ) => `<h3>${x.id ? 'Edit section' : 'New section'}</h3><label>Name</label><input name="name" required maxlength="40" value="${esc(x.name || '')}" placeholder="e.g. Biryani">
      <label>Printer IP address <span class="muted small">(on the kitchen network, e.g. 192.168.1.50; empty: prints on the default section's printer)</span></label><input name="printer_ip" maxlength="120" value="${esc(x.printer_ip || '')}" placeholder="192.168.1.50" autocomplete="off" inputmode="decimal">
      <div class="cn-hgrid2"><div><label>Port</label><input name="printer_port" inputmode="numeric" value="${x.printer_port || 9100}"></div><div><label>Paper</label><select name="paper"><option value="80" ${x.paper !== '58' ? 'selected' : ''}>80 mm</option><option value="58" ${x.paper === '58' ? 'selected' : ''}>58 mm</option></select></div></div>
      ${x.id ? `<label class="chk"><input type="checkbox" name="active" ${x.active !== false ? 'checked' : ''}> On</label>${x.is_default ? '' : '<label class="chk"><input type="checkbox" name="is_default"> Make this the default section</label>'}` : ''}
      <p class="muted small">Most kitchen thermal printers with a network port take prints on port 9100. The printer's IP is on its self-test page (hold the feed button while switching it on).</p>`;
    const secBody = f => ({
      name: f.name.value,
      printer_ip: f.printer_ip.value.trim(),
      printer_port: f.printer_port.value,
      paper: f.paper.value,
      ...(f.active ? { active: f.active.checked } : {}),
      ...(f.is_default?.checked ? { is_default: true } : {}),
    });
    document.getElementById('padd').onclick = () =>
      dlg(
        secForm(),
        async f => {
          await api('/canteen/sections', { method: 'POST', body: secBody(f) });
          toast('Section added');
          draw();
        },
        'Add section',
      );
    main.querySelectorAll('[data-pedit]').forEach(
      b =>
        (b.onclick = () => {
          const x = secs.find(y => y.id === b.dataset.pedit);
          dlg(secForm(x), async f => {
            await api('/canteen/sections/' + x.id, { method: 'PATCH', body: secBody(f) });
            toast('Saved');
            draw();
          });
        }),
    );
    main.querySelectorAll('[data-pdel]').forEach(
      b =>
        (b.onclick = async () => {
          const x = secs.find(y => y.id === b.dataset.pdel);
          if (!confirm(`Delete the ${x.name} section? Its categories go to the default section.`)) return;
          try {
            await api('/canteen/sections/' + x.id, { method: 'DELETE' });
            toast('Section deleted');
          } catch (e) {
            toast(e.message);
          }
          draw();
        }),
    );
    main.querySelectorAll('[data-ptest]').forEach(
      b =>
        (b.onclick = async () => {
          b.disabled = true;
          try {
            await api(`/canteen/sections/${b.dataset.ptest}/test`, { method: 'POST' });
            toast(d.helper.online ? 'Test print sent' : 'Test print waiting: start the print helper on the kitchen computer');
          } catch (e) {
            toast(e.message);
          }
          setTimeout(draw, 2500);
        }),
    );
    main.querySelectorAll('[data-csec]').forEach(
      sel =>
        (sel.onchange = async () => {
          try {
            await api(`/canteen/categories/${sel.dataset.csec}/section`, { method: 'PUT', body: { section_id: sel.value || null } });
            toast('Saved');
          } catch (e) {
            toast(e.message);
            draw();
          }
        }),
    );
    document.getElementById('pon').onchange = async e => {
      try {
        await api('/canteen/printers', { method: 'PUT', body: { on: e.target.checked } });
        toast(e.target.checked ? 'Section printers on' : 'Section printers off');
      } catch (er) {
        toast(er.message);
      }
      draw();
    };
    // the print key: shown once, with the command for the kitchen computer
    document.getElementById('pkey').onclick = () =>
      dlg(
        `<h3>Print helper</h3><p class="muted small" style="margin-top:0">${d.has_key ? 'A new key stops the old one: update the kitchen computer with it.' : "Makes the key the kitchen computer uses to take this campus's prints."} The key is shown only once.</p>`,
        async () => {
          const { key } = await api('/canteen/printers/key', { method: 'POST' }),
            cmd = `DESK_URL=${deskUrl} PRINT_KEY=${key} node tools/print-agent.mjs`;
          const k = dlg(
            `<h3>Print helper key</h3><p>On the kitchen computer (it needs <b>Node.js</b> and the <span class="mono">tools/print-agent.mjs</span> file from ONE Desk), run:</p>
        <pre class="cn-cmd">${esc(cmd)}</pre><p class="muted small">Windows (Command Prompt): <span class="mono">set DESK_URL=${esc(deskUrl)} &amp;&amp; set PRINT_KEY=${esc(key)} &amp;&amp; node tools\\print-agent.mjs</span></p>
        <p class="muted small">Keep it running during service. This key is not shown again: copy it now.</p><p><button type="button" class="btn soft" id="kcopy">${I('copy', 16)} Copy the command</button></p>`,
            async () => {
              draw();
            },
            'Done',
          );
          k.querySelector('#kcopy').onclick = async () => {
            try {
              await navigator.clipboard.writeText(cmd);
              toast('Copied');
            } catch {
              toast('Select the command and copy it');
            }
          };
        },
        d.has_key ? 'Replace key' : 'Make the key',
      );
    every(15000, () => !document.querySelector('dialog') && draw(), hash);
  }

  async function setup() {
    const s0 = await api('/canteen/setup'),
      arr = v => (Array.isArray(v) ? v : []);
    const s = {
      ...s0,
      managers: arr(s0.managers),
      kitchen: arr(s0.kitchen),
      counter: arr(s0.counter),
      owner: arr(s0.owner),
      inventory: arr(s0.inventory),
      providers: arr(s0.providers),
      custom: arr(s0.custom),
      max: s0.max || 2,
      features: arr(s0.features),
      jobs: s0.jobs || {},
      perms: s0.perms || {},
      also: s0.also || {},
    };
    const JOBN = [
      ['', 'No canteen job'],
      ['manager', 'Manager'],
      ['counter', 'Counter'],
      ['kitchen', 'Kitchen'],
      ['inventory', 'Inventory'],
      ['owner', 'Owner (reports)'],
    ];
    const ROLEN = [
        ['manager', 'Manager'],
        ['counter', 'Counter'],
        ['kitchen', 'Kitchen'],
        ['inventory', 'Inventory'],
        ['owner', 'Owner'],
      ],
      roleName = j => (ROLEN.find(r => r[0] === j) || [j, j])[1];
    // a person's default features: everything their main job and the jobs they also work give
    const combined = jobs => s.features.map(f => f[0]).filter(k => jobs.some(j => (s.jobs[j] || []).includes(k)));
    const jobOf = id =>
      s.managers.includes(id)
        ? 'manager'
        : s.kitchen.includes(id)
          ? 'kitchen'
          : s.counter.includes(id)
            ? 'counter'
            : s.owner.includes(id)
              ? 'owner'
              : s.inventory.includes(id)
                ? 'inventory'
                : '';
    // each person: their job, and (open "Features") the features they get: the job's defaults, or their own set
    const groups = [...new Set(s.features.map(f => f[2] || 'Other'))];
    const person = p => {
      const job = jobOf(p.id),
        also = job ? arr(s.also[p.id]).filter(j => j !== job) : [],
        mine = s.perms[p.id] || combined([job, ...also]),
        cust = s.custom.includes(p.id);
      return `<div class="cn-srow2" data-row="${p.id}" data-q="${esc((p.name + ' ' + p.email).toLowerCase())}"><div class="cn-srow"><span><b>${esc(p.name)}</b><span class="muted small">${esc(p.email)}</span><span class="small cn-rsum" data-rsum></span></span>
        <select name="job" data-u="${p.id}" aria-label="Canteen job for ${esc(p.name)}">${JOBN.map(([v, l]) => `<option value="${v}" ${job === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <fieldset class="cn-also" ${job ? '' : 'hidden'}><legend class="muted small">Also works as</legend>${ROLEN.map(([v, l]) => `<label class="chk" ${v === job ? 'hidden' : ''}><input type="checkbox" data-also="${v}" ${also.includes(v) ? 'checked' : ''} aria-label="${esc(p.name)} also works as ${l}"> ${l}</label>`).join('')}</fieldset>
        <details class="cn-feat" ${job ? '' : 'hidden'}><summary>Features <span class="muted small" data-fsum>${cust ? `custom · ${mine.length} of ${s.features.length}` : "the job's defaults"}</span></summary>
          ${groups
            .map(
              g => `<div class="cn-fgroup" data-grp="${esc(g)}"><div class="cn-fgh"><b>${esc(g)}</b><label class="chk small"><input type="checkbox" data-fall="${esc(g)}"> All</label></div>
            <div class="cn-fgrid">${s.features
              .filter(f => (f[2] || 'Other') === g)
              .map(([k, l]) => `<label class="chk"><input type="checkbox" data-f="${k}" ${mine.includes(k) ? 'checked' : ''}> ${esc(l)}</label>`)
              .join('')}</div></div>`,
            )
            .join('')}
          <button type="button" class="btn" data-reset>Back to the job's defaults</button></details></div>`;
    };
    main.innerHTML = `${head()}<form id="cnset" class="card" style="max-width:760px"><b>Canteen for this campus</b>
      <label>Canteen name</label><input name="name" maxlength="60" value="${esc(s.name)}" placeholder="${esc(s.default_name)}">
      <label class="chk" style="margin:12px 0"><input type="checkbox" name="on" ${s.on ? 'checked' : ''}> Canteen ordering is on</label>
      <b>Canteen staff</b><div class="muted small">Give desk providers a main canteen job each, and tick <b>Also works as</b> for anyone who does more (e.g. Kitchen and Inventory); open <b>Features</b> to change what one person can do.
        <b>Manager</b> (1 or 2): everything. <b>Counter</b>: sell, take payments, orders, stock, open the day. <b>Kitchen</b>: KOT screen and stock. <b>Inventory</b>: stock of ingredients. <b>Owner</b>: every report, nothing to change. Campus admins can do everything.</div>
      <div class="cn-search" style="margin-top:10px">${I('search', 18)}<input id="stq" type="search" placeholder="Search people by name or email" aria-label="Search people" autocomplete="off"></div>
      <div class="cn-stf"><button type="button" class="tab on" data-sf="">Everyone</button><button type="button" class="tab" data-sf="job">With a canteen job</button>${JOBN.slice(
        1,
      )
        .map(([v, l]) => `<button type="button" class="tab" data-sf="${v}">${l}</button>`)
        .join('')}</div>
      <div class="cn-staff">${s.providers.map(person).join('') || '<p class="muted small">No active service providers on this campus yet. Add them under People.</p>'}</div><p class="muted small" id="stnone" hidden>Nobody matches.</p>
      <div class="err" id="cnserr"></div><p><button class="btn primary">Save</button></p>
      ${s.on ? `<p class="muted small">Student link: <code>${esc(location.origin + '/' + s.slug + '/cafeteria')}</code> · the QR code is on the Menu tab.</p>` : ''}</form>`;
    wire();
    const f = document.getElementById('cnset'),
      jobs = [...f.querySelectorAll('[name=job]')],
      pick = j => jobs.filter(x => x.value === j).map(x => x.dataset.u);
    // the main job, then the jobs ticked under "Also works as" (none without a main job)
    const alsoIn = row => {
      const j = row.querySelector('[name=job]').value;
      return j ? [...row.querySelectorAll('[data-also]:checked')].map(c => c.dataset.also).filter(x => x !== j) : [];
    };
    const jobsIn = row => {
      const j = row.querySelector('[name=job]').value;
      return j ? [j, ...alsoIn(row)] : [];
    };
    let sf = '';
    const filt = () => {
      const v = document.getElementById('stq').value.trim().toLowerCase();
      let n = 0;
      f.querySelectorAll('[data-row]').forEach(r => {
        const js2 = jobsIn(r),
          hit = (!v || r.dataset.q.includes(v)) && (!sf || (sf === 'job' ? !!js2.length : js2.includes(sf)));
        r.hidden = !hit;
        n += hit;
      });
      document.getElementById('stnone').hidden = !!n || !s.providers.length;
    };
    document.getElementById('stq').oninput = filt;
    f.querySelectorAll('[data-sf]').forEach(
      b =>
        (b.onclick = () => {
          sf = b.dataset.sf;
          f.querySelectorAll('[data-sf]').forEach(x => x.classList.toggle('on', x === b));
          filt();
        }),
    );
    // each group's "All" tick is on when every box in it is; the short line says whether this is the job's defaults or a custom set
    const sync = row => {
      row.querySelectorAll('[data-grp]').forEach(g => {
        const bx = [...g.querySelectorAll('[data-f]')],
          n = bx.filter(c => c.checked).length,
          all = g.querySelector('[data-fall]');
        all.checked = n === bx.length;
        all.indeterminate = n > 0 && n < bx.length;
      });
      const l = [...row.querySelectorAll('[data-f]:checked')].map(c => c.dataset.f),
        jl = jobsIn(row);
      row.querySelector('[data-fsum]').textContent =
        l.slice().sort().join() === combined(jl).sort().join() ? "the job's defaults" : `custom · ${l.length} of ${s.features.length}`;
      row.querySelector('[data-rsum]').textContent = jl.length > 1 ? jl.map(roleName).join(' + ') : '';
    };
    const touched = new Set(),
      defaults = row => {
        const d = combined(jobsIn(row));
        row.querySelectorAll('[data-f]').forEach(c => {
          c.checked = d.includes(c.dataset.f);
        });
        sync(row);
      };
    jobs.forEach(
      b =>
        (b.onchange = () => {
          if (pick('manager').length > s.max) {
            b.value = '';
            toast(`At most ${s.max} canteen managers`);
          }
          const row = b.closest('[data-row]'),
            d = row.querySelector('.cn-feat'),
            al = row.querySelector('.cn-also');
          d.hidden = al.hidden = !b.value;
          al.querySelectorAll('[data-also]').forEach(c => {
            const me = c.dataset.also === b.value;
            c.closest('label').hidden = me;
            if (me) c.checked = false;
          });
          defaults(row);
          touched.add(b.dataset.u);
        }),
    );
    f.querySelectorAll('[data-row]').forEach(row => {
      const u = row.dataset.row;
      sync(row);
      row.querySelectorAll('[data-f]').forEach(
        c =>
          (c.onchange = () => {
            touched.add(u);
            sync(row);
          }),
      );
      row.querySelectorAll('[data-fall]').forEach(
        a =>
          (a.onchange = () => {
            a.closest('[data-grp]')
              .querySelectorAll('[data-f]')
              .forEach(c => {
                c.checked = a.checked;
              });
            touched.add(u);
            sync(row);
          }),
      );
      row.querySelectorAll('[data-also]').forEach(
        c =>
          (c.onchange = () => {
            defaults(row);
            touched.add(u);
            filt();
          }),
      );
      row.querySelector('[data-reset]').onclick = () => {
        defaults(row);
        touched.add(u);
      };
    });
    f.onsubmit = async e => {
      e.preventDefault();
      const perms = {},
        also = {};
      for (const u of touched) {
        const row = f.querySelector(`[data-row="${u}"]`),
          job = row.querySelector('[name=job]').value;
        if (!job) continue;
        const l = [...row.querySelectorAll('[data-f]:checked')].map(c => c.dataset.f);
        perms[u] = l.slice().sort().join() === combined(jobsIn(row)).sort().join() ? null : l;
        also[u] = alsoIn(row);
      }
      try {
        await api('/canteen/setup', {
          method: 'PUT',
          body: {
            name: f.name.value,
            on: f.on.checked,
            managers: pick('manager'),
            kitchen: pick('kitchen'),
            counter: pick('counter'),
            owner: pick('owner'),
            inventory: pick('inventory'),
            perms,
            also,
          },
        });
        toast('Canteen settings saved');
        location.reload();
      } catch (er) {
        document.getElementById('cnserr').textContent = er.message;
      }
    };
  }

  // Inventory: raw stock (rice, oil, milk, gas …). Stock in with its cost, use, waste with a reason, and counts that set the level.
  async function inventory() {
    const v = await api('/canteen/inventory'),
      rr = ls.get('canteen-inv-range', 'week'),
      rep = can.reports || can.inv_reports ? await api(`/canteen/inventory/report?range=${rr}`).catch(() => null) : null;
    const qty = n => (Math.round(n * 1000) / 1000).toLocaleString('en-IN'),
      K = { in: 'Stock in', use: 'Used', waste: 'Wasted', count: 'Count', return: 'Put back' };
    const row =
      i => `<div class="cn-inv ${i.out ? 'out' : i.low ? 'low' : ''}" data-iq="${esc((i.name + ' ' + (i.category || '')).toLowerCase())}" data-icat="${esc(i.category_id || '')}" data-ilow="${i.low ? 1 : 0}">
      <div class="cn-invn"><b>${esc(i.name)}</b><span class="muted small">${esc(i.category || 'No category')} · ${rupees(i.cost_paise)} / ${esc(i.unit)} · min ${qty(i.min_qty)}</span>${i.used_in?.length ? `<span class="muted small">Orders take it: ${i.used_in.map(u => `${esc(u.name)} ${qty(u.qty)} ${esc(i.unit)}`).join(', ')}</span>` : ''}</div>
      <div class="cn-invq"><b>${qty(i.qty)}</b> <span>${esc(i.unit)}</span>${i.out ? '<span class="cn-b unpaid">Out</span>' : i.low ? '<span class="cn-b unpaid">Low</span>' : ''}</div>
      <div class="cn-inva">${can.inv_in ? `<button type="button" class="btn soft" data-mv="in" data-id="${i.id}">+ In</button>` : ''}${can.inv_use ? `<button type="button" class="btn" data-mv="use" data-id="${i.id}">− Use</button><button type="button" class="btn" data-mv="waste" data-id="${i.id}">Waste</button>` : ''}${can.inv_count ? `<button type="button" class="btn" data-mv="count" data-id="${i.id}">Count</button>` : ''}${can.inv_items ? `<button type="button" class="iconbtn" data-ied="${i.id}" aria-label="Edit ${esc(i.name)}">${I('pencil', 15)}</button>` : ''}</div></div>`;
    const live = v.items.filter(i => i.active);
    main.innerHTML = `${head()}<div class="cn-kpis">${[
      ['Stock items', live.length],
      ['Low stock', v.low],
      ['Out of stock', v.out],
      ['Stock value', rupees(v.value_paise)],
      ...(rep
        ? [
            ['Bought (' + { day: 'today', week: '7 days', month: '30 days' }[rr] + ')', rupees(rep.bought_paise)],
            ['Wasted', rupees(rep.waste_paise)],
          ]
        : []),
    ]
      .map(([l, x]) => `<div class="card"><span class="muted small">${l}</span><b>${x}</b></div>`)
      .join('')}</div>
      ${
        v.low
          ? `<div class="card cn-warn" style="display:block;margin-top:10px">${I('alert', 16)} <b>${v.low} item${v.low === 1 ? ' is' : 's are'} at or below the minimum:</b> ${live
              .filter(i => i.low)
              .map(i => `${esc(i.name)} (${qty(i.qty)} ${esc(i.unit)})`)
              .join(', ')}</div>`
          : ''
      }
      <p class="row cn-invbtns">${can.inv_items ? `<button class="btn primary" id="invadd">${I('plus', 16)} Add stock item</button>` : ''}${can.inv_categories ? `<button class="btn soft" id="invcats">${I('grid', 16)} Categories (${(v.cats || []).length})</button>` : ''}${can.inv_items ? `<button class="btn soft" id="invup">${I('file', 16)} Upload stock</button>` : ''}${can.inv_view || can.inv_items || can.inv_reports || can.reports_csv ? `<button class="btn soft" id="invdl" aria-haspopup="dialog">${I('download', 16)} Download ▾</button>` : ''}</p>
      <div class="cn-search">${I('search', 18)}<input id="invq" type="search" placeholder="Search stock, e.g. rice" aria-label="Search stock" value="${esc(invQ)}" autocomplete="off"></div>
      <div class="cn-filters"><button type="button" class="tab ${invLow ? 'on' : ''}" id="invlow">Low / out only</button><button type="button" class="tab ${invCat ? '' : 'on'}" data-icf="">All</button>${(v.cats || []).map(c => `<button type="button" class="tab ${invCat === c.id ? 'on' : ''}" data-icf="${esc(c.id)}">${esc(c.name)} <span class="muted small">${c.items}</span></button>`).join('')}</div>
      ${
        live.length
          ? [
              ...(v.cats || []).map(c => ({ ...c, list: live.filter(i => i.category_id === c.id) })),
              { id: '', name: 'No category', list: live.filter(i => !i.category_id || !(v.cats || []).some(c => c.id === i.category_id)) },
            ]
              .filter(g => g.list.length)
              .map(
                g =>
                  `<details class="card cn-invg" open data-gid="${esc(g.id)}"><summary><b>${esc(g.name)}</b><span class="muted small">${g.list.length} item${g.list.length === 1 ? '' : 's'}${g.list.some(i => i.low) ? ` · <span class="cn-lowt">${g.list.filter(i => i.low).length} low</span>` : ''} · ${rupees(g.list.reduce((x, i) => x + i.value_paise, 0))}</span></summary><div class="cn-invl">${g.list.map(row).join('')}</div></details>`,
              )
              .join('')
          : '<div class="card empty"><span class="et">No stock items yet</span><span>Make categories (Grains, Dairy, Vegetables…), then add what the kitchen keeps: rice, oil, milk, gas cylinders…</span></div>'
      }
      <p class="muted small" id="invnone" hidden>Nothing matches.</p>
      ${
        rep
          ? `<div class="card"><div class="cn-ch"><b>Bought, used and wasted</b><div class="tabs" style="padding:0">${[
              ['day', 'Today'],
              ['week', '7 days'],
              ['month', '30 days'],
            ]
              .map(([k, l]) => `<button class="tab ${rr === k ? 'on' : ''}" data-ir="${k}">${l}</button>`)
              .join('')}</div></div>
        <table class="cn-itab"><thead><tr><th>Item</th><th>In</th><th>Used</th><th>Wasted</th><th>Bought</th></tr></thead><tbody>${rep.rows.map(r => `<tr><td>${esc(r.item)}</td><td>${qty(r.in)} ${esc(r.unit)}</td><td>${qty(r.use)}</td><td>${qty(r.waste)}</td><td>${rupees(r.bought_paise)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No stock changes in this period.</td></tr>'}</tbody></table></div>`
          : ''
      }
      <details class="card"><summary><b>Recent changes</b> · ${v.moves.length}</summary>${v.moves.map(m => `<div class="cn-item"><span><b>${K[m.kind]}</b> ${esc(m.item)}: ${m.kind === 'count' ? (m.qty >= 0 ? '+' : '') : m.kind === 'in' || m.kind === 'return' ? '+' : '−'}${qty(Math.abs(m.qty))} ${esc(m.unit)} <span class="muted small">(${qty(m.before_qty)} → ${qty(m.after_qty)})${m.note ? ' · ' + esc(m.note) : ''}</span></span><span class="muted small">${esc(m.user_name || '')} · ${new Date(m.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></div>`).join('') || '<p class="muted small">No changes yet.</p>'}</details>
      ${
        v.items.some(i => !i.active)
          ? `<details class="card"><summary><b>Removed items</b></summary>${v.items
              .filter(i => !i.active)
              .map(
                i =>
                  `<div class="cn-item"><span>${esc(i.name)}</span>${can.inv_items ? `<button class="btn soft" data-iback="${i.id}">Put back</button>` : ''}</div>`,
              )
              .join('')}</details>`
          : ''
      }`;
    wire();
    const filt = () => {
      invQ = document.getElementById('invq').value.trim().toLowerCase();
      let n = 0;
      main.querySelectorAll('.cn-inv').forEach(r => {
        const hit = (!invQ || r.dataset.iq.includes(invQ)) && (!invCat || r.dataset.icat === invCat) && (!invLow || r.dataset.ilow === '1');
        r.hidden = !hit;
        n += hit;
      });
      main.querySelectorAll('.cn-invg').forEach(g => {
        g.hidden = ![...g.querySelectorAll('.cn-inv')].some(r => !r.hidden);
      });
      const nn = document.getElementById('invnone');
      if (nn) nn.hidden = !!n || !live.length;
    };
    document.getElementById('invq').oninput = filt;
    filt();
    document.getElementById('invlow').onclick = () => {
      invLow = !invLow;
      draw();
    };
    main.querySelectorAll('[data-icf]').forEach(
      b =>
        (b.onclick = () => {
          invCat = b.dataset.icf;
          draw();
        }),
    );
    main.querySelectorAll('[data-ir]').forEach(
      b =>
        (b.onclick = () => {
          ls.set('canteen-inv-range', b.dataset.ir);
          draw();
        }),
    );
    const form = (
      it = {},
    ) => `<h3>${it.id ? 'Edit stock item' : 'New stock item'}</h3><label>Name</label><input name="name" required maxlength="80" value="${esc(it.name || '')}" placeholder="e.g. Rice (sona masoori)">
      <div class="cn-hgrid2"><div><label>Unit</label><select name="unit">${v.units.map(u => `<option ${u === (it.unit || 'kg') ? 'selected' : ''}>${u}</option>`).join('')}</select></div><div><label>Category</label><select name="category_id"><option value="">No category</option>${(v.cats || []).map(c => `<option value="${esc(c.id)}" ${c.id === (it.category_id ?? (invCat || '')) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}<option value="__new">＋ New category…</option></select>
        <input name="newcat" maxlength="40" placeholder="New category name" hidden style="margin-top:6px"></div></div>
      <div class="cn-hgrid2">${it.id ? '' : '<div><label>Stock now</label><input name="qty" inputmode="decimal" value="0"></div>'}<div><label>Minimum level (alert)</label><input name="min_qty" inputmode="decimal" value="${it.min_qty ?? 0}"></div><div><label>Cost per unit (₹)</label><input name="cost" inputmode="decimal" value="${it.cost_paise != null ? it.cost_paise / 100 : ''}"></div></div>
      ${it.id ? '<p><button type="button" class="btn danger" id="invdel">Remove from the inventory</button></p>' : ''}`;
    // the category picked, or a new one typed
    const catBody = f =>
      f.category_id.value === '__new'
        ? {
            category:
              f.newcat.value.trim() ||
              (() => {
                throw new Error('Type the new category name');
              })(),
          }
        : { category_id: f.category_id.value };
    const wireCat = d => {
      const sel = d.querySelector('[name=category_id]'),
        nc = d.querySelector('[name=newcat]');
      sel.onchange = () => {
        nc.hidden = sel.value !== '__new';
        if (!nc.hidden) nc.focus();
      };
      return d;
    };
    const on = (id, fn) => {
      const el = document.getElementById(id);
      if (el) el.onclick = fn;
    };
    on('invadd', () =>
      wireCat(
        dlg(form(), async f => {
          await api('/canteen/inventory', {
            method: 'POST',
            body: { name: f.name.value, unit: f.unit.value, ...catBody(f), qty: f.qty.value, min_qty: f.min_qty.value, cost: f.cost.value },
          });
          toast('Stock item added');
          draw();
        }),
      ),
    );
    main.querySelectorAll('[data-ied]').forEach(
      b =>
        (b.onclick = () => {
          const it = v.items.find(x => x.id === b.dataset.ied);
          const d = wireCat(
            dlg(form(it), async f => {
              await api('/canteen/inventory/' + it.id, {
                method: 'PATCH',
                body: { name: f.name.value, unit: f.unit.value, ...catBody(f), min_qty: f.min_qty.value, cost: f.cost.value },
              });
              toast('Saved');
              draw();
            }),
          );
          d.querySelector('#invdel').onclick = async () => {
            if (!confirm(`Remove ${it.name} from the inventory? Its history stays.`)) return;
            try {
              await api('/canteen/inventory/' + it.id, { method: 'DELETE' });
              d.close();
              draw();
            } catch (e) {
              toast(e.message);
            }
          };
        }),
    );
    main.querySelectorAll('[data-iback]').forEach(
      b =>
        (b.onclick = async () => {
          try {
            await api('/canteen/inventory/' + b.dataset.iback, { method: 'PATCH', body: { active: true } });
          } catch (e) {
            toast(e.message);
          }
          draw();
        }),
    );
    const T = {
      in: ['Stock in', 'How much came in?', true],
      use: ['Used', 'How much went to the kitchen?', false],
      waste: ['Wasted', 'How much was wasted?', false],
      count: ['Count', 'How much is actually there now? (sets the stock level)', false],
    };
    main.querySelectorAll('[data-mv]').forEach(
      b =>
        (b.onclick = () => {
          const it = v.items.find(x => x.id === b.dataset.id),
            [t, q, money] = T[b.dataset.mv];
          dlg(
            `<h3>${t} · ${esc(it.name)}</h3><p class="muted small">In stock: <b>${qty(it.qty)} ${esc(it.unit)}</b></p><label>${q} (${esc(it.unit)})</label><input name="qty" inputmode="decimal" required autofocus>
        ${money ? '<label>Total cost (₹) <span class="muted small">(optional: sets the cost per unit)</span></label><input name="cost" inputmode="decimal">' : ''}
        <label>Note ${b.dataset.mv === 'waste' ? '(why)' : '<span class="muted small">(optional)</span>'}</label><input name="note" maxlength="200" ${b.dataset.mv === 'waste' ? 'required' : ''} placeholder="${b.dataset.mv === 'in' ? 'e.g. supplier, bill no.' : b.dataset.mv === 'waste' ? 'e.g. spoiled, spilt' : ''}">`,
            async f => {
              const r = await api(`/canteen/inventory/${it.id}/move`, {
                method: 'POST',
                body: { kind: b.dataset.mv, qty: f.qty.value, cost: f.cost?.value, note: f.note.value },
              });
              toast(`${it.name}: ${qty(r.qty)} ${r.unit} in stock${r.low ? ' · low' : ''}`);
              draw();
            },
          );
        }),
    );
    // categories: add, rename, move up / down, delete (items move to another category or to none)
    on('invcats', () => {
      const cats = v.cats || [];
      const d = dlg(
        `<h3>Inventory categories</h3><p class="muted small">Group the stock the way the store is kept. Renaming changes it on every item.</p>
        <div class="cn-icl">${
          cats
            .map(
              (c, k) => `<div class="cn-icr" data-cid="${esc(c.id)}"><input value="${esc(c.name)}" maxlength="40" aria-label="Category name" data-cname>
          <span class="muted small">${c.items} item${c.items === 1 ? '' : 's'}</span><button type="button" class="iconbtn" data-cup ${k ? '' : 'disabled'} aria-label="Move up">▲</button><button type="button" class="iconbtn" data-cdown ${k === cats.length - 1 ? 'disabled' : ''} aria-label="Move down">▼</button>
          <button type="button" class="iconbtn" data-cdel aria-label="Delete ${esc(c.name)}">${I('x', 15)}</button></div>`,
            )
            .join('') || '<p class="muted small">No categories yet.</p>'
        }</div>
        <div class="tagadd"><input id="cnew" maxlength="40" placeholder="New category, e.g. Vegetables" aria-label="New category"><button type="button" class="btn soft" id="caddb">${I('plus', 16)} Add</button></div>`,
        async () => {
          // Save: apply every rename typed above, then show the new names
          for (const r of d.querySelectorAll('[data-cid]')) {
            const c = cats.find(x => x.id === r.dataset.cid),
              n = r.querySelector('[data-cname]').value.trim();
            if (n && n !== c.name) await api('/canteen/inventory/categories/' + c.id, { method: 'PATCH', body: { name: n } });
          }
          toast('Categories saved');
          draw();
        },
      );
      const again = async () => {
        d.close();
        await draw();
        document.getElementById('invcats')?.click();
      };
      const go = async (fn, okMsg) => {
        try {
          await fn();
          if (okMsg) toast(okMsg);
          await again();
        } catch (e) {
          toast(e.message);
        }
      };
      d.querySelector('#caddb').onclick = () => {
        const n = d.querySelector('#cnew').value.trim();
        if (!n) return toast('Type a name');
        go(() => api('/canteen/inventory/categories', { method: 'POST', body: { name: n } }), `${n} added`);
      };
      d.querySelector('#cnew').onkeydown = e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          d.querySelector('#caddb').click();
        }
      };
      d.querySelectorAll('[data-cid]').forEach(r => {
        const id = r.dataset.cid,
          c = cats.find(x => x.id === id);
        r.querySelector('[data-cup]').onclick = () => go(() => api('/canteen/inventory/categories/' + id, { method: 'PATCH', body: { move: 'up' } }));
        r.querySelector('[data-cdown]').onclick = () => go(() => api('/canteen/inventory/categories/' + id, { method: 'PATCH', body: { move: 'down' } }));
        r.querySelector('[data-cdel]').onclick = () => {
          if (!c.items) {
            if (confirm(`Delete the category ${c.name}?`))
              go(() => api('/canteen/inventory/categories/' + id, { method: 'DELETE', body: {} }), 'Category deleted');
            return;
          }
          const others = cats.filter(x => x.id !== id);
          dlg(
            `<h3>Delete ${esc(c.name)}</h3><p>${c.items} stock item${c.items === 1 ? ' is' : 's are'} in it. Move ${c.items === 1 ? 'it' : 'them'} to:</p>
            <select name="to"><option value="">No category</option>${others.map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select>`,
            async f => {
              const r2 = await api('/canteen/inventory/categories/' + id, { method: 'DELETE', body: { move_to: f.to.value } });
              toast(`${c.name} deleted · ${r2.moved} moved to ${r2.to || 'No category'}`);
              await again();
            },
          );
        };
      });
    });
    // ---- downloads: the stock list and the history (CSV), the template with dropdowns (Excel) and the sample (CSV) ----
    const dl = async (path, name, err) => {
      try {
        const res = await api(path, { raw: true });
        if (!res.ok) {
          let m = 'Could not download';
          try {
            m = (await res.json()).error?.message || m;
          } catch {
            /* not JSON */
          }
          throw new Error(m);
        }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(await res.blob());
        a.download = (/filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '') || [])[1] || name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        return true;
      } catch (e) {
        err ? (err.textContent = e.message) : toast(e.message);
        return false;
      }
    };
    on('invdl', () => {
      const hist = can.inv_reports || can.reports_csv,
        stock = can.inv_view || can.inv_reports || can.reports_csv,
        ref = can.inv_items || can.inv_view;
      const d = dlg(
        `<h3>Download</h3><div class="iv-dl">
        ${stock ? `<button type="button" class="btn soft" data-ivdl="stock">${I('download', 15)} Stock list (CSV)</button><p class="muted small">Every item now: stock, minimum, cost, value and status (OK, Low, Out). Edit it and upload it back.</p>` : ''}
        ${hist ? `<button type="button" class="btn soft" data-ivdl="history">${I('download', 15)} History (CSV)</button><div class="cn-hgrid2 iv-dates"><div><label>From</label><input type="date" name="from"></div><div><label>To</label><input type="date" name="to"></div></div><p class="muted small">Every stock change, oldest first, in campus time. Leave the dates empty for all time.</p>` : ''}
        ${
          ref
            ? `<button type="button" class="btn soft" data-ivdl="template">${I('download', 15)} Template with dropdowns (Excel)</button><p class="muted small">The upload's columns with dummy rows, and lists to pick the unit and category from.</p>
          <button type="button" class="btn soft" data-ivdl="sample">${I('download', 15)} Sample (CSV)</button><p class="muted small">The same columns and dummy rows. A CSV can't hold dropdowns: type a unit from the list (${esc(v.units.join(', '))}).</p>`
            : ''
        }</div>`,
        async () => {},
        'Done',
      );
      const err = d.querySelector('#derr'),
        f = d.querySelector('form');
      d.querySelectorAll('[data-ivdl]').forEach(
        b =>
          (b.onclick = async () => {
            err.textContent = '';
            const k = b.dataset.ivdl;
            const qs = new URLSearchParams(Object.entries({ from: f.from?.value || '', to: f.to?.value || '' }).filter(([, x]) => x)).toString();
            b.disabled = true;
            await {
              stock: () => dl('/canteen/inventory-stock.csv', 'canteen-inventory-stock.csv', err),
              history: () => dl('/canteen/inventory.csv' + (qs ? '?' + qs : ''), 'canteen-inventory-history.csv', err),
              template: () => dl('/canteen/inventory-template.xlsx', 'canteen-inventory-template.xlsx', err),
              sample: () => dl('/canteen/inventory-sample.csv', 'canteen-inventory-sample.csv', err),
            }[k]();
            b.disabled = false;
          }),
      );
    });
    // ---- Upload stock: choose a .csv or .xlsx → preview (row, item, what happens, why) → Import (all in one go, checked again) ----
    on('invup', () => {
      const d = dlg('<h3>Upload stock</h3><div id="iu"></div>', async () => {}),
        f = d.querySelector('form'),
        box = d.querySelector('#iu'),
        go = d.querySelector('button[value=ok]'),
        err = d.querySelector('#derr');
      d.classList.add('mu');
      go.parentElement.prepend(err);
      let file = null,
        prev = null,
        step = 1;
      const show = (html, label, ready = true) => {
        box.innerHTML = html;
        go.textContent = label;
        go.disabled = !ready;
        err.textContent = '';
      };
      const AL = { add: 'Add', update: 'Update', unchanged: 'No change', refused: 'Refused' };
      const pick = () => {
        step = 1;
        file = null;
        show(
          `<p class="muted small">A .csv or .xlsx with the columns <b>Category, Item, Unit, Stock now, Minimum level, Cost per unit (₹)</b> in the first row, one item per row. You see what will change before anything is saved.</p>
        <label class="mu-file">${I('file', 22)}<b>Choose a .csv or .xlsx file</b><span class="muted small">Up to 500 rows, 5 MB</span><input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label>
        <div class="mu-dl"><span class="muted small"><b>Start from a file:</b> the Excel template has dropdowns for the unit and category; a CSV can't hold dropdowns.</span>
          <button type="button" class="btn soft" data-iudl="template">${I('download', 15)} Template with dropdowns (Excel)</button><button type="button" class="btn soft" data-iudl="sample">${I('download', 15)} Sample (CSV)</button></div>`,
          'Preview',
          false,
        );
        const inp = box.querySelector('input[type=file]');
        inp.onchange = () => {
          go.disabled = !inp.files.length;
          if (inp.files.length) act(preview);
        };
        box.querySelector('[data-iudl=template]').onclick = () => dl('/canteen/inventory-template.xlsx', 'canteen-inventory-template.xlsx', err);
        box.querySelector('[data-iudl=sample]').onclick = () => dl('/canteen/inventory-sample.csv', 'canteen-inventory-sample.csv', err);
      };
      const preview = async () => {
        const fl = file?.fl || box.querySelector('input[type=file]')?.files[0];
        if (!fl) throw new Error('Choose a file first');
        if (/\.xls$/i.test(fl.name)) throw new Error('This is an old Excel file (.xls). Save it as .xlsx or .csv and upload that');
        if (fl.size > 5 * 1024 * 1024) throw new Error('The file is bigger than 5 MB: a stock list file is usually a few KB');
        go.textContent = 'Checking…';
        const data =
          file?.data ||
          (await new Promise((ok, no) => {
            const r = new FileReader();
            r.onload = () => ok(r.result);
            r.onerror = () => no(new Error('Could not open the file'));
            r.readAsDataURL(fl);
          }));
        file = { fl, data };
        prev = await api('/canteen/inventory/upload/preview', { method: 'POST', body: { name: fl.name, data } });
        step = 2;
        const p = prev;
        show(
          `<p class="muted small"><b>${esc(fl.name)}</b> · ${p.total} row${p.total === 1 ? '' : 's'}</p>
          <div class="mu-sum">${[
            [p.added, 'to add'],
            [p.updated, 'to update'],
            [p.unchanged, 'no change'],
            [p.refused, 'refused'],
          ]
            .map(([n, l], i) => `<div class="${i === 3 && n ? 'bad' : ''}"><b>${n}</b> ${l}</div>`)
            .join('')}</div>
          ${p.categories_created.length ? `<p class="mu-note small"><b>New categor${p.categories_created.length === 1 ? 'y' : 'ies'}:</b> ${p.categories_created.map(esc).join(', ')}</p>` : ''}
          <div class="iu-wrap"><table class="iu-tab"><thead><tr><th>Row</th><th>Item</th><th>Action</th><th>Reason</th></tr></thead><tbody>${p.rows.map(r => `<tr class="iu-${r.action}"><td>${r.row}</td><td>${esc(r.item || '—')}</td><td><span class="iu-a">${AL[r.action]}</span></td><td>${esc(r.reason)}</td></tr>`).join('')}</tbody></table></div>
          <p class="muted small">A name already in the inventory (any capitals or spacing) updates that item; a different Stock now is saved as a count noted “Upload”. New names are added with their stock as the opening count. Refused rows are not saved. Nothing is saved until you press Import.</p>
          <p><button type="button" class="btn soft" id="iuother">Choose another file</button></p>`,
          p.added + p.updated ? `Import ${p.added + p.updated}` : 'Nothing to import',
          p.added + p.updated > 0,
        );
        box.querySelector('#iuother').onclick = pick;
      };
      const importNow = async () => {
        go.textContent = 'Importing…';
        try {
          const r = await api('/canteen/inventory/upload/import', {
            method: 'POST',
            body: {
              name: file.fl.name,
              data: file.data,
              expect: { added: prev.added, updated: prev.updated, unchanged: prev.unchanged, refused: prev.refused },
            },
          });
          d.close();
          toast(`Added ${r.added}, updated ${r.updated}${r.refused ? `, refused ${r.refused}` : ''}`);
          draw();
        } catch (e) {
          if (/changed since the preview|just changed/.test(e.message)) {
            await preview();
            err.textContent = e.message;
            return;
          }
          throw e;
        }
      };
      const act = async fn => {
        const label = go.textContent;
        go.disabled = true;
        err.textContent = '';
        try {
          await fn();
        } catch (e) {
          err.textContent = e.message;
          go.textContent = label;
          go.disabled = false;
        }
      };
      f.onsubmit = e => {
        if (e.submitter?.value !== 'ok') return;
        e.preventDefault();
        if (!go.disabled) act(step === 1 ? preview : importNow);
      };
      pick();
    });
  }
}

// ---- time menus (Morning, Night …): each runs at its own times and puts only its items on sale; items on no time menu sell all day ----
const tmText = ms => ms.map(x => `${x.name} ${x.from}–${x.to}`).join(' · ');
function timeMenusCard(m, items) {
  const { esc, I } = H,
    ms = m.time_menus || [],
    now = (m.menus_now || []).map(x => x.name);
  return `<details class="card cn-tms" id="cntm" ${sessionStorage.getItem('cntm') ? 'open' : ''}><summary><b>${I('clock', 16)} Time menus</b> <span class="muted small">${
    ms.length
      ? esc(tmText(ms)) + (now.length ? ` · <b>on now: ${esc(now.join(', '))}</b>` : ' · none running now')
      : 'none: every item sells whenever the canteen is open'
  }</span></summary>
    <div class="muted small">After you open the canteen for the day, each time menu switches on and off by itself at its times. Its items are on sale only while it runs; items on no time menu sell all day. A sold-out item stops; it is back in stock when its menu starts again.</div>
    <div id="cntml"></div>
    <p class="row"><button type="button" class="btn soft" id="cntmadd">${I('plus', 15)} Add time menu</button><button type="button" class="btn primary" id="cntmsave">Save time menus</button></p>
    <datalist id="cntmitems">${items
      .filter(i => i.active)
      .map(i => `<option value="${esc(i.name)}">`)
      .join('')}</datalist></details>`;
}
function wireTimeMenus(m, items, redraw) {
  const { api, esc, toast } = H,
    box = document.getElementById('cntm');
  if (!box) return;
  box.ontoggle = () => {
    try {
      box.open ? sessionStorage.setItem('cntm', '1') : sessionStorage.removeItem('cntm');
    } catch {
      /* private mode */
    }
  };
  const live = items.filter(i => i.active),
    list = (m.time_menus || []).map(x => ({ ...x, items: [...x.items] }));
  const draw = () => {
    document.getElementById('cntml').innerHTML =
      list
        .map(
          (
            x,
            k,
          ) => `<div class="cn-tmrow" data-k="${k}"><div class="cn-hgrid"><label>Name<input data-f="name" maxlength="30" value="${esc(x.name)}" placeholder="${k ? 'Night' : 'Morning'}"></label>
        <label>From<input type="time" data-f="from" value="${esc(x.from)}"></label><label>To<input type="time" data-f="to" value="${esc(x.to)}"></label></div>
        <div class="muted small">${x.items.length} item${x.items.length === 1 ? '' : 's'} on it · <button type="button" class="linkbtn" data-all="${k}">Tick all</button> · <button type="button" class="linkbtn" data-none="${k}">Clear</button> · <button type="button" class="linkbtn err" data-del="${k}">Remove this menu</button></div>
        <div class="cn-tmitems">${live.map(i => `<label class="chk"><input type="checkbox" data-it="${i.id}" ${x.items.includes(i.id) ? 'checked' : ''}> ${esc(i.name)}</label>`).join('') || '<span class="muted small">Add items to the menu first.</span>'}</div></div>`,
        )
        .join('') || '<p class="muted small">No time menus yet. Add one, like Morning 07:00–11:00, and tick its items.</p>';
  };
  draw();
  const rowOf = el => list[+el.closest('[data-k]').dataset.k];
  box.addEventListener('input', e => {
    const f = e.target.dataset.f;
    if (f) rowOf(e.target)[f] = e.target.value;
  });
  box.addEventListener('change', e => {
    const id = e.target.dataset.it;
    if (!id) return;
    const x = rowOf(e.target);
    x.items = e.target.checked ? [...new Set([...x.items, id])] : x.items.filter(v => v !== id);
    draw();
  });
  box.addEventListener('click', e => {
    const b = e.target.closest('[data-all],[data-none],[data-del]');
    if (!b) return;
    const k = +(b.dataset.all ?? b.dataset.none ?? b.dataset.del);
    if (b.dataset.all !== undefined) list[k].items = live.map(i => i.id);
    else if (b.dataset.none !== undefined) list[k].items = [];
    else list.splice(k, 1);
    draw();
  });
  document.getElementById('cntmadd').onclick = () => {
    list.push(list.length ? { name: '', from: '18:00', to: '22:00', items: [] } : { name: 'Morning', from: '07:00', to: '11:00', items: [] });
    draw();
  };
  document.getElementById('cntmsave').onclick = async () => {
    try {
      const r = await api('/canteen/time-menus', { method: 'PUT', body: { menus: list } });
      toast(
        r.menus.length
          ? `Time menus saved${r.now.length ? ` · on now: ${r.now.map(x => x.name).join(', ')}` : ''}`
          : 'Time menus removed: every item sells all day',
      );
      redraw();
    } catch (er) {
      toast(er.message);
    }
  };
}
// students and the counter: which time menu is on now, and which comes next
const timeMenuLine = (t, { esc, I } = H) =>
  t && (t.now?.length || t.next)
    ? `<div class="cn-tmnow small">${I('clock', 13)} ${t.now?.length ? `<b>${esc(t.now.map(x => `${x.name} menu`).join(' & '))}</b> till ${esc(t.now.map(x => x.to).join(' / '))}` : 'Some items are on a time menu'}${t.next ? ` · <span class="muted">${esc(t.next.name)} menu from ${esc(t.next.from)}</span>` : ''}</div>`
    : '';
