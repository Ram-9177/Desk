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
