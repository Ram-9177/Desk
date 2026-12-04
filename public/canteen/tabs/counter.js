import { itemEmoji } from '../../shared.js';
import { comboLine, na, pic, priceHtml, rupees, stockDialog } from '../core.js';
import { sendPrint } from '../print.js';
import { vegDot } from '../student.js';
import { timeMenuLine } from '../time-menus.js';
import { kept } from '../staff.js';

// Counter (POS): a customer at the counter (takeaway / dine in, no address) or a delivery (name, phone and address). Tap items, take cash (change shown) or UPI, charge: the order is paid,
// goes straight to the kitchen as a KOT, and the bill prints.
export async function counter(pg) {
  const { I, acc, api, can, draw, esc, head, main, toast, upiCheck, wire } = pg;
  const p = await api('/canteen/pos'),
    sh = await api('/canteen/shift'),
    tbl = (await api('/canteen/tables').catch(() => ({ tables: [] }))).tables.filter(t => t.active),
    list = [...p.categories.flatMap(c => c.items.map(i => ({ ...i, cat: c.id, catName: c.name }))), ...p.uncategorised.map(i => ({ ...i, cat: 'none' }))];
  const cats = [
    ...p.categories.map(c => ({ id: c.id, name: c.name, n: c.items.length })),
    ...(p.uncategorised.length ? [{ id: 'none', name: 'Other', n: p.uncategorised.length }] : []),
  ];
  if (kept.posCat !== 'all' && !cats.some(c => c.id === kept.posCat)) kept.posCat = 'all';
  const by = new Map(list.map(i => [i.id, i]));
  for (const k of Object.keys(kept.posCart)) if (!by.has(k) || by.get(k).sold_out || na(by.get(k))) delete kept.posCart[k];
  const fee = () => (document.getElementById('posf')?.svc.value === 'delivery' ? p.delivery_fee_paise || 0 : 0);
  const tot = () => Object.entries(kept.posCart).reduce((s, [k, n]) => s + by.get(k).price_now * n, 0) + (n() ? fee() : 0),
    n = () => Object.values(kept.posCart).reduce((s, x) => s + x, 0);
  main.innerHTML = `${head()}
    ${p.menus_now?.length ? timeMenuLine({ now: p.menus_now }) : ''}
    ${p.open ? '' : `<div class="card cn-warn" style="margin:8px 0">${I('alert', 16)} The canteen is closed.${can.openclose ? ' <button class="btn soft" id="posopen" style="margin-left:auto">Open for the day</button>' : ' Ask the manager to open it.'}</div>`}
    <div class="cn-pos3"><nav class="cn-poscats" aria-label="Categories">${[{ id: 'all', name: 'All items', n: list.length }, ...cats].map(c => `<button type="button" class="${kept.posCat === c.id ? 'on' : ''}" data-cat="${esc(c.id)}"><span>${esc(c.name)}</span><b>${c.n}</b></button>`).join('')}</nav>
    <div class="cn-posm"><div class="cn-search">${I('search', 18)}<input id="posq" type="search" placeholder="Find an item" aria-label="Find an item" autocomplete="off"></div>
      <div id="posgrid"></div></div>
    <form class="card cn-posb" id="posf"><b>Bill</b><div class="cn-opts">${[
      ['takeaway', 'Takeaway'],
      ['dine_in', 'Dine in'],
      ['delivery', 'Delivery'],
    ]
      .map(([v, l], k) => `<label class="cn-opt"><input type="radio" name="svc" value="${v}" ${k ? '' : 'checked'}><span><b>${l}</b></span></label>`)
      .join('')}</div>
      <div id="postab" hidden>${
        tbl.length
          ? `<label>Table</label><div class="cn-tpick" role="radiogroup" aria-label="Table">${tbl.map(t => `<label class="cn-tchip ${t.status}"><input type="radio" name="table_id" value="${esc(t.id)}" data-busy="${t.status === 'occupied' ? 1 : ''}"><span><b>${esc(t.name)}</b><small>${t.status === 'occupied' ? 'Occupied' : t.seats + ' seats'}</small></span></label>`).join('')}</div><input type="hidden" name="table_no" value="">`
          : '<label>Table no. <span class="muted small">(optional)</span></label><input name="table_no" maxlength="10" inputmode="numeric" autocomplete="off">'
      }</div>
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
      <button type="button" class="btn" id="posclear">Clear</button>${can.stock ? '<button type="button" class="btn" id="posstock">Stock &amp; availability</button>' : ''}${kept.posLast && can.print_bill ? `<button type="button" class="btn" id="posreb">${I('file', 15)} Reprint last bill ${kept.posLast.token}</button>` : ''}</form></div>
    <a href="#posf" class="cn-posbar" id="posbar" hidden></a>
    <div class="card cn-shift"><b>My shift today</b><span>${sh.orders} paid order${sh.orders === 1 ? '' : 's'}</span><span>Cash <b>${rupees(sh.cash_paise)}</b></span><span>UPI <b>${rupees(sh.upi_paise)}</b></span>${sh.refunds_paise ? `<span>Refunds <b>${rupees(sh.refunds_paise)}</b></span>` : ''}</div>`;
  wire();
  const f = document.getElementById('posf'),
    render = () => {
      const t = tot();
      document.getElementById('posl').innerHTML =
        Object.entries(kept.posCart)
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
      const q = kept.posCart[b.dataset.add] || 0,
        m = b.querySelector('.cn-pbq');
      b.classList.toggle('in', !!q);
      if (m) m.textContent = q ? '×' + q : '';
    });
  const add = (k, d) => {
    kept.posCart[k] = Math.max(0, Math.min(99, (kept.posCart[k] || 0) + d));
    if (!kept.posCart[k]) delete kept.posCart[k];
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
      v ? i.name.toLowerCase().includes(v) || (i.description || '').toLowerCase().includes(v) : kept.posCat === 'all' || i.cat === kept.posCat,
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
        kept.posCat = b.dataset.cat;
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
    kept.posCart = {};
    f.reset();
    render();
  };
  pg.prNow = p.print;
  pg.nameNow = p.name;
  const rb = document.getElementById('posreb');
  if (rb) rb.onclick = () => sendPrint('bill', kept.posLast, p.name, p.print, true);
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
    delete f.dataset.join;
    if (tbl.length && f.svc.value === 'dine_in') {
      const pick = f.querySelector('[name=table_id]:checked');
      if (!pick) {
        document.getElementById('poserr').textContent = 'Pick a table for this dine-in order';
        return;
      }
      if (pick.dataset.busy) {
        if (!confirm(`Table ${pick.closest('label').querySelector('b').textContent} is occupied. Add this order to the same party's bill?`)) return;
        f.dataset.join = '1';
      }
    }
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
          items: Object.entries(kept.posCart).map(([id, qty]) => ({ id, qty })),
          pay_mode: f.pm.value,
          tendered: f.tendered.value,
          upi_ref: f.pm.value === 'upi' ? f.dataset.ref || '' : '',
          expect_paise: tot(),
          name: f.svc.value === 'delivery' ? f.d_name.value : f.name.value,
          phone: f.svc.value === 'delivery' ? f.d_phone.value : '',
          note: f.note.value,
          service: f.svc.value,
          table_no: f.table_no.value,
          ...(tbl.length && f.svc.value === 'dine_in' ? { table_id: f.table_id?.value || '', join_table: !!f.dataset.join } : {}),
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
          const keep = kept.posCart;
          await draw();
          kept.posCart = keep;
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
      kept.posCart = {};
      kept.posLast = o;
      toast(`Paid · token ${o.token} sent to the kitchen${o.change_paise ? ` · give change ${rupees(o.change_paise)}` : ''}`, 6000);
      if (p.print.auto_bill && can.print_bill) await sendPrint('bill', o, p.name, p.print);
      if (p.print.kot_to !== 'none' && (can.print_bill || can.kitchen)) await sendPrint('kot', o, p.name, p.print);
      draw();
    } catch (er) {
      posBusy = false;
      err.textContent = er.message;
      btn.disabled = false;
      if (er.code === 'PRICE_CHANGED') {
        const keep = kept.posCart;
        await draw();
        kept.posCart = keep;
      }
    }
  };
  render();
}
