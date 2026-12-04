// Role-aware "at a glance": quick-action tiles for only the modules this person can use (S.nav, built per role in
// screens/staff.js), and today's canteen numbers for only what their canteen job lets them see (GET /canteen/today).
import { S, api, tile } from './components.js';
import { esc } from './base.js';

const rupees = p => '₹' + Math.round((p || 0) / 100).toLocaleString('en-IN');
const SKIP = ['c', 'c/me', 'c/new'];
const HINT = {
  'c/canteen': 'Orders, counter, kitchen',
  'c/mail': 'Shared inboxes',
  'c/leads': 'Calls and follow-ups',
  'c/food': 'Feedback and scores',
  'c/appointments': 'Executive diary',
  'c/attention': 'Needs a decision',
  'c/reports': 'Numbers and trends',
  'c/notices': 'Publish to students',
  'c/services': 'Teams and categories',
  'c/sla': 'Targets and points',
  'c/email': 'Messages sent',
  'c/users': 'Staff and roles',
  'c/audit': 'Who did what',
  'c/tenants': 'All campuses',
};
// Home: a tile per module, the canteen tile with its live number
export const quickStrip = () => {
  const mods = (S.nav || []).filter(n => !SKIP.includes(n[0]));
  if (!mods.length) return '';
  return `<nav class="qk" aria-label="Quick access">${mods
    .map(
      ([h, l, ic]) => `<a class="card qk-t" href="#/${h}">${tile(ic, 18)}<span><b>${esc(l)}</b><small data-qk="${h}">${esc(HINT[h] || '')}</small></span></a>`,
    )
    .join('')}</nav>`;
};
export async function fillStrip(root) {
  const el = root.querySelector('[data-qk="c/canteen"]');
  if (!el) return;
  const d = await api('/canteen/today').catch(() => null);
  if (!d?.on) return;
  const bits = [
    d.queue && d.queue.waiting + d.queue.cooking + d.queue.ready ? `${d.queue.waiting + d.queue.cooking + d.queue.ready} live orders` : '',
    d.sales ? `${rupees(d.sales.paise)} today` : '',
    d.low_stock ? `${d.low_stock} low stock` : '',
  ].filter(Boolean);
  el.textContent = bits.join(' · ') || (d.open ? 'Open today' : 'Closed today');
  if (d.low_stock || d.queue?.waiting) el.classList.add('hot');
}
// the canteen screen: today's numbers, each one a shortcut to the tab where it is dealt with
export async function canteenToday(box, go) {
  const d = await api('/canteen/today').catch(() => null);
  if (!box.isConnected || !d?.on) return;
  const chip = (tab, label, val, hot) =>
    val === undefined ? '' : `<button type="button" class="tdy-c ${hot ? 'hot' : ''}" data-go="${tab}"><b>${val}</b><span>${label}</span></button>`;
  box.innerHTML = [
    chip('orders', 'Waiting', d.queue?.waiting, d.queue?.waiting > 0),
    chip('kitchen', 'Cooking', d.queue?.cooking),
    chip('orders', 'Ready', d.queue?.ready),
    d.queue?.out ? chip('orders', 'Out for delivery', d.queue.out) : '',
    chip('report', `Sales · ${d.sales?.orders ?? 0} orders`, d.sales && rupees(d.sales.paise)),
    chip('tables', 'Tables busy', d.tables && `${d.tables.busy}/${d.tables.total}`),
    chip('inventory', 'Low stock', d.low_stock, d.low_stock > 0),
  ].join('');
  box.hidden = !box.innerHTML;
  box.querySelectorAll('[data-go]').forEach(b => (b.onclick = () => go(b.dataset.go)));
}
