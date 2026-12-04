import {
  DEVICE_DAYS,
  FWITH,
  STATUS,
  addDays,
  canteenName,
  dayOf,
  dealOf,
  esc,
  nextNo,
  payOf,
  priceNow,
  rupees,
  sha,
  str,
  timedOf,
  toMin,
  tokenLabel,
} from './core.js';
import { all, now, one, run } from '../../db.js';
import { HttpErr, bad, base, sendMail } from './ctx.js';
import { needCan } from './access.js';
import { imgUrl } from './receipts.js';

export let INV, MENU_ANY; // set in register() below, in the original order

// a menu item change: deal fields need Deals, a sold-out mark alone needs Stock (or Items), anything else needs Items
const DEAL_KEYS = ['deal_pct', 'deal_kind', 'deal_minutes', 'deal_until'];
export const needItem = async (req, create) => {
  const b = req.body || {},
    keys = Object.keys(b).filter(k => b[k] !== undefined),
    deal = keys.some(k => DEAL_KEYS.includes(k) && (!create || b[k])),
    rest = keys.filter(k => !DEAL_KEYS.includes(k));
  if (deal) await needCan(req, 'menu_deals');
  if (!create && rest.length && rest.every(k => ['sold_out', 'available'].includes(k))) return needCan(req, 'stock', 'menu_items');
  if (!create && rest.length && rest.every(k => ['emoji', 'show_photo'].includes(k))) return needCan(req, 'menu_photos', 'menu_items'); // how the item looks: photo or emoji
  return create || rest.length || !deal ? needCan(req, 'menu_items') : needCan(req, 'menu_deals');
};

// combos of a campus: their parts (in order) and whether they can be made: a part missing, off the menu or sold out makes the combo sold out,
// a part switched to unavailable makes it unavailable
export const combosOf = async (tid, ids) => {
  const out = {};
  if (!ids.length) return out;
  const parts = await all(
    `SELECT p.combo_id, p.item_id, p.qty, i.name, i.active, i.sold_out, i.available, i.price_paise, i.deal_pct, i.deal_kind, i.deal_until FROM canteen_combo_parts p LEFT JOIN canteen_items i ON i.id=p.item_id AND i.tenant_id=?
      WHERE p.combo_id = ANY(?::text[]) ORDER BY p.sort_order, i.name`,
    tid,
    ids,
  );
  for (const id of ids) {
    const ps = parts.filter(p => p.combo_id === id);
    out[id] = {
      parts: ps.filter(p => p.name).map(p => ({ id: p.item_id, name: p.name, qty: p.qty })),
      sold_out: !ps.length || ps.some(p => !p.name || !p.active || p.sold_out),
      unavailable: ps.some(p => p.name && p.available === 0),
      worth: ps.reduce((a, p) => a + (p.name ? priceNow(p) * p.qty : 0), 0),
    };
  }
  return out;
};
// a time menu that has just started puts its items back in stock (marked sold out by hand earlier; the store's own marks stay), once per run
export const menuTick = async tn => {
  const t = timedOf(tn);
  if (!t.now.length) return;
  const today = dayOf(tn.timezone),
    keys = t.now.map(m => `${toMin(m.from) > t.min ? addDays(today, -1) : today}:${m.id}`), // after midnight, a menu that began last night
    prevRaw = (await one('SELECT canteen_menu_marks m FROM tenants WHERE id=?', tn.id))?.m || '', // fresh, not the cached campus
    prev = (() => {
      try {
        return JSON.parse(prevRaw || '[]');
      } catch {
        return [];
      }
    })(),
    fresh = t.now.filter((m, i) => !prev.includes(keys[i]));
  if (!fresh.length) return;
  // claim the start: only the request that moves the marks puts the items back, so two at once cannot undo a mark made just after
  const claimed = await one(
    "UPDATE tenants SET canteen_menu_marks=? WHERE id=? AND coalesce(canteen_menu_marks, '')=? RETURNING id",
    JSON.stringify([...prev, ...keys.filter(k => !prev.includes(k))].slice(-30)),
    tn.id,
    prevRaw,
  );
  if (!claimed) return;
  const ids = [...new Set(t.menus.filter(m => fresh.some(f => f.id === m.id)).flatMap(m => m.items))];
  if (ids.length)
    await run(
      "UPDATE canteen_items SET sold_out=0, sold_out_by=NULL WHERE tenant_id=? AND id = ANY(?::text[]) AND sold_out=1 AND coalesce(sold_out_by, '')<>'stock'",
      tn.id,
      ids,
    );
};
// why an item cannot be ordered now: its time menus are not running
export const offNow = (it, t) => {
  const ms = t.menus.filter(m => m.items.includes(it.id));
  return `${it.name} is on the ${ms.map(m => `${m.name} menu (${m.from}–${m.to})`).join(' / ')}, not on sale right now. Please remove it.`;
};
// students and the counter see only what is on sale now (all_ = the managers' full list, each item with its time menus)
export const menuOf = async (tid, all_ = false, tn = null) => {
  const cats = await all('SELECT id, name, sort_order FROM canteen_categories WHERE tenant_id=? ORDER BY sort_order, name', tid);
  const items = (
    await all(
      `SELECT id, category_id, name, description, emoji, show_photo, price_paise, is_veg, sold_out, sold_out_by, coalesce(available, 1) available, active, sort_order, image_key, is_combo, deal_pct, deal_kind, deal_until FROM canteen_items WHERE tenant_id=? ${all_ ? '' : 'AND active=1'} ORDER BY sort_order, name`,
      tid,
    )
  ).map(({ deal_pct, deal_kind, deal_until, image_key, ...i }) => {
    const deal = dealOf({ deal_pct, deal_kind, deal_until });
    return { ...i, img: imgUrl(image_key), deal, price_now: deal ? priceNow({ ...i, deal_pct, deal_kind, deal_until }) : i.price_paise };
  });
  if (tn) {
    const t = timedOf(tn);
    for (let k = items.length - 1; k >= 0; k--) {
      const i = items[k];
      i.menus = t.of(i.id);
      if (t.off(i.id)) {
        if (all_) i.off_now = true;
        else items.splice(k, 1);
      }
    }
  }
  const cmb = await combosOf(
    tid,
    items.filter(i => i.is_combo).map(i => i.id),
  );
  for (const i of items) {
    i.is_combo = !!i.is_combo;
    if (!i.is_combo) continue;
    const c = cmb[i.id];
    Object.assign(i, {
      parts: c.parts,
      saves_paise: Math.max(0, c.worth - i.price_now),
      sold_out: i.sold_out || (c.sold_out ? 1 : 0),
      ...(c.sold_out && !i.sold_out ? { sold_out_by: 'part' } : {}),
      ...(c.unavailable && i.available ? { available: 0, unavailable_by: 'part' } : {}),
    });
  }
  return {
    categories: cats.map(c => ({ ...c, items: items.filter(i => i.category_id === c.id) })).filter(c => all_ || c.items.length),
    uncategorised: items.filter(i => !i.category_id || !cats.some(c => c.id === i.category_id)),
  };
};
export const pub = o => ({
  id: o.id,
  token: tokenLabel(o.token_no),
  token_no: o.token_no,
  day: o.day,
  status: o.status,
  status_text: STATUS[o.status],
  reject_reason: o.reject_reason,
  rated: !!o.rated_at,
  items: JSON.parse(o.items),
  total_paise: o.total_paise,
  total: rupees(o.total_paise),
  name: o.name,
  note: o.note,
  created_at: o.created_at,
  accepted_at: o.accepted_at,
  ready_at: o.ready_at,
  collected_at: o.collected_at,
  out_at: o.out_at,
  kot_started_at: o.kot_started_at,
  has_booked: !!o.has_booked,
  channel: o.channel || 'online',
  cash_tendered_paise: o.cash_tendered_paise,
  bill_prints: o.bill_prints || 0,
  kot_prints: o.kot_prints || 0,
  bill_no: o.bill_no,
  service: o.service || (o.fulfil === 'delivery' ? 'delivery' : o.channel === 'counter' ? 'takeaway' : 'pickup'),
  table_no: o.table_no,
  cashier: o.cashier_name || null,
  pay_mode: o.pay_mode || 'cash',
  pay_status: o.pay_status || 'unpaid',
  upi_ref: o.upi_ref,
  paid_at: o.paid_at,
  fulfil: o.fulfil || 'pickup',
  deliver_to: o.deliver_to,
  deliver_addr: (() => {
    try {
      return JSON.parse(o.deliver_addr || 'null');
    } catch {
      return null;
    }
  })(),
  delivery_fee_paise: o.delivery_fee_paise || 0,
  status_text:
    o.status === 'placed'
      ? o.pay_mode === 'upi'
        ? o.pay_status === 'claimed'
          ? 'Payment being checked'
          : 'Waiting for UPI payment'
        : 'Pay at the counter'
      : o.status === 'accepted'
        ? o.kot_started_at
          ? 'Being cooked'
          : 'Sent to the kitchen'
        : o.status === 'collected' && o.fulfil === 'delivery'
          ? 'Delivered'
          : STATUS[o.status],
});
export const deviceOf = async (tid, token) => {
  if (!token || typeof token !== 'string' || token.length > 100) return null;
  const r = await one('SELECT * FROM canteen_devices WHERE token_hash=? AND tenant_id=?', sha(token), tid);
  if (!r || Date.parse(r.created_at) < Date.now() - DEVICE_DAYS * 864e5) return null;
  return r;
};
export const mail = async (tn, to, key, subject, lines, link, label = 'Open my order') => {
  if (!to) return; // a walk-in at the counter left no email
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#1f2937;max-width:520px">${lines.map(l => `<p>${l}</p>`).join('')}${link ? `<p><a href="${esc(link)}" style="display:inline-block;background:#1E4B8F;color:#fff;padding:10px 18px;border-radius:10px;text-decoration:none">${esc(label)}</a></p>` : ''}<p style="color:#6b7280;font-size:13px">${esc(canteenName(tn))} · ONE Desk</p></div>`;
  const text = lines.map(l => l.replace(/<[^>]+>/g, '')).join('\n\n') + (link ? `\n\n${link}` : '');
  try {
    await sendMail(tn.id, [to], key, subject, html, text);
  } catch (e) {
    console.error('canteen mail', e.message);
  }
};
// typical minutes from accepted to ready over the last week (for "about N min")
// where the canteen delivers: the manager's own list, else every Block the campus's ticket forms already use
export const blocksOf = async tn => {
  const own = payOf(tn).delivery_blocks;
  if (own?.length) return own;
  const set = new Set();
  for (const r of await all('SELECT form_schema FROM services WHERE tenant_id=? AND is_active=1', tn.id)) {
    try {
      (JSON.parse(r.form_schema || '{}').lists?.block || []).forEach(b => b && set.add(String(b).trim()));
    } catch {
      /* skip */
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b));
};
// a delivery address: Block (from the campus list, or typed when the campus has none / "Other"), floor, room, landmark → { addr, deliverTo }
export const addrOf = async (tn, a) => {
  const blocks = await blocksOf(tn);
  const addr = { block: str(a.block, 60), floor: str(a.floor, 30), room: str(a.room, 40), landmark: str(a.landmark, 80) };
  if (!addr.block) throw bad('Please pick the block / building');
  if (blocks.length && !blocks.includes(addr.block) && !a.other) throw bad('We do not deliver to that block. Please pick one from the list.');
  if (!addr.room) throw bad('Please enter the room or class number');
  return { addr, deliverTo: [addr.block, addr.floor, 'Room ' + addr.room, addr.landmark && `near ${addr.landmark}`].filter(Boolean).join(', ') };
};
// unpaid orders past the payment window are cancelled (an order with a UPI reference waits for staff to check it)
export const expire = async tn => {
  const p = payOf(tn),
    cut = new Date(Date.now() - p.pay_window_min * 6e4).toISOString();
  await run(
    `UPDATE canteen_orders SET status='cancelled', closed_at=?, reject_reason='Not paid in time' WHERE tenant_id=? AND status='placed' AND coalesce(pay_status,'unpaid')='unpaid' AND created_at < ?`,
    now(),
    tn.id,
    cut,
  );
};
// the next bill number for the canteen (a race on the unique index just takes the next one)
export const giveBill = async (tid, id) => {
  const has = (await one('SELECT bill_no FROM canteen_orders WHERE id=?', id))?.bill_no;
  if (has != null) return has;
  for (let i = 0; i < 6; i++) {
    try {
      const n = await nextNo(tid, 'bill', 'SELECT coalesce(max(bill_no),0) FROM canteen_orders WHERE tenant_id=?', tid);
      const r = await one('UPDATE canteen_orders SET bill_no=? WHERE id=? AND bill_no IS NULL RETURNING bill_no', n, id);
      return r?.bill_no ?? (await one('SELECT bill_no FROM canteen_orders WHERE id=?', id)).bill_no;
    } catch (e) {
      if (e.code !== '23505') throw e;
    }
  }
  throw new HttpErr(503, 'BUSY', 'Busy, please try again');
};
export const withCashier = async rows => {
  const ids = [...new Set(rows.map(o => o.paid_by).filter(Boolean))],
    n = ids.length ? Object.fromEntries((await all('SELECT id, name FROM users WHERE id = ANY(?::text[])', ids)).map(u => [u.id, u.name])) : {};
  return rows.map(o => ({ ...o, cashier_name: n[o.paid_by] || null }));
};
export const prepMin = async tid => {
  const r = await one(
    `SELECT avg(EXTRACT(EPOCH FROM (ready_at::timestamptz - accepted_at::timestamptz)) / 60) m FROM canteen_orders WHERE tenant_id=? AND ready_at IS NOT NULL AND accepted_at IS NOT NULL AND created_at > ?`,
    tid,
    new Date(Date.now() - 7 * 864e5).toISOString(),
  );
  return r?.m == null ? null : Math.max(1, Math.round(r.m));
};
export const shortLink = tn => `${base()}/${tn.slug}/cafeteria`;
export const orderLink = (tn, o, rate) => `${base()}/#/d/${tn.slug}/canteen/o/${o.id}?k=${o.view_key}${rate ? '&rate=1' : ''}`;
export const RATE_DAYS = 7; // feedback is taken for a week after the food was collected
export const canRate = o => o.status === 'collected' && !!o.collected_at && Date.parse(o.collected_at) > Date.now() - RATE_DAYS * 864e5;

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
  INV = FWITH('inv_');
  MENU_ANY = [...FWITH('menu_'), ...FWITH('settings_')];
}
