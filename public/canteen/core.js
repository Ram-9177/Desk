// an item shows its photo unless the canteen chose its emoji for it (show_photo 0)
export const pic = it => !!it?.img && it.show_photo !== 0;
// switched to unavailable by the canteen: shown, but nobody can order it (online or at the counter) until it is switched back
export const na = it => it?.available === 0;
// a combo's parts and saving, under its name (student menu, counter)
export const comboLine = (it, rupees) =>
  it?.is_combo
    ? `<span class="cn-parts">${(it.parts || []).map(p => `${p.qty > 1 ? p.qty + '× ' : ''}${H.esc(p.name)}`).join(' + ')}${it.saves_paise > 0 ? ` <b class="cn-save">saves ${rupees(it.saves_paise)}</b>` : ''}</span>`
    : '';
export let H; // { api, esc, toast, I, dlg, app }
export const initCanteen = h => {
  H = h;
};
// ₹1,23,456 or ₹72.50: Indian digit grouping, paise only when there are any
export const rupees = p => '₹' + (p / 100).toLocaleString('en-IN', { minimumFractionDigits: p % 100 ? 2 : 0, maximumFractionDigits: 2 });
// a wait in minutes, as people say it: 12 min, 1 h 5 min, 1 day 18 h (an order left from yesterday read "2525 min")
export const minsText = m =>
  m < 60
    ? `${m} min`
    : m < 1440
      ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
      : `${Math.floor(m / 1440)} day${m >= 2880 ? 's' : ''}${Math.floor((m % 1440) / 60) ? ` ${Math.floor((m % 1440) / 60)} h` : ''}`;
export const ls = {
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
export let timer = null;
export const every = (ms, fn, hash) => {
  clearInterval(timer);
  timer = setInterval(() => {
    if (location.hash.split('?')[0] !== hash) return clearInterval(timer);
    if (!document.hidden) fn();
  }, ms);
};
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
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
export const stateLine = st =>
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
export const chime = () => {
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
export const left = iso => {
  const m = minsLeft(iso);
  return m == null ? '' : m >= 60 ? ` · ${Math.floor(m / 60)}h ${m % 60 ? (m % 60) + 'm ' : ''}left` : ` · ${m} min left`;
};
export const dealBadge = d =>
  !d
    ? ''
    : d.kind === 'flash'
      ? `<span class="cn-deal flash">⚡ Flash sale −${d.pct}%${left(d.until)}</span>`
      : d.kind === 'eod'
        ? `<span class="cn-deal eod">🌙 End-of-day −${d.pct}%${left(d.until)}</span>`
        : `<span class="cn-deal">−${d.pct}% off${left(d.until)}</span>`;
export const priceHtml = it => (it.deal ? `<s class="muted">${rupees(it.price_paise)}</s> ${rupees(it.price_now)}` : rupees(it.price_paise));
// ---- small charts for the reports (inline SVG, no library) ----
const CH = ['#1E4B8F', '#16A34A', '#F59E0B', '#7C3AED', '#DC2626', '#0891B2'];
// ring chart with a legend: parts = [[label, value, shown]]
export const donut = (title, parts) => {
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
export const hbars = (title, rows, empty) => {
  const m = Math.max(1, ...rows.map(r => r[1]));
  return `<div class="card cn-chart"><b>${title}</b>${rows.length ? `<div class="cn-hb">${rows.map((r, i) => `<div class="cn-hbr"><span class="l" title="${r[0]}">${r[0]}</span><span class="t"><i style="width:${Math.max(2, Math.round((r[1] / m) * 100))}%;background:${CH[i % CH.length]}"></i></span><b>${r[2]}</b></div>`).join('')}</div>` : `<p class="muted small">${empty}</p>`}</div>`;
};
// sold out / back in stock during the shift (counter, kitchen and managers)
export const stockDialog = async redraw => {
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
