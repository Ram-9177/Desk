import { itemEmoji } from '../shared.js';
import { H, chime, comboLine, dealBadge, every, hoursText, left, ls, na, pic, priceHtml, rupees, stateLine, timer } from './core.js';
import { timeMenuLine } from './time-menus.js';
import { pesc } from './print.js';

export const thumb = (src, cls = '') => (src ? `<img class="cn-th ${cls}" src="${src}" alt="" loading="lazy" data-gone>` : '');
// a photo picked on the phone or PC, made small (JPEG, longest side 900 px) before upload
export const shrinkImg = f =>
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
export const vegDot = v => `<i class="cn-veg ${v ? 'v' : 'nv'}" title="${v ? 'Veg' : 'Non-veg'}" aria-label="${v ? 'Veg' : 'Non-veg'}"></i>`;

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
  document.body.className = 'cn-stu'; // canteen-only sizing for kiosks, desktops and phones (styles/25-canteen-devices.css)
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
