import { EMOJI_GROUPS, emojiFor, itemEmoji } from '../../shared.js';
import { DAYS, comboLine, dealBadge, hoursText, ls, na, pic, rupees } from '../core.js';
import { billHtml, kotHtml, printHtml } from '../print.js';
import { shrinkImg, thumb, vegDot } from '../student.js';
import { filterBar, wireFilters } from '../filters.js';
import { timeMenusCard, wireTimeMenus } from '../time-menus.js';

export async function menu(pg) {
  const { I, acc, api, can, dlg, draw, esc, head, main, toast, wire } = pg;
  const m = await api('/canteen/menu'),
    cats = m.categories;
  const itemRow =
    it => `<div class="cn-item ${it.active ? '' : 'gone'} ${it.active && na(it) ? 'na' : ''}" data-name="${esc((it.name + ' ' + (it.description || '')).toLowerCase())}" data-cat="${esc(it.category_id || 'none')}" data-veg="${it.is_veg ? 1 : 0}" data-price="${it.price_now ?? it.price_paise}" data-deal="${it.deal ? 1 : 0}" data-avail="${!it.active ? 'gone' : na(it) ? 'na' : it.sold_out ? 'so' : 'ok'}"><div class="cn-in">${it.active && can.menu_photos ? `<button type="button" class="cn-phb" data-photo="${it.id}" title="${it.img ? 'Change photo' : 'Add photo'}" aria-label="Photo of ${esc(it.name)}">${it.img ? thumb(it.img) : I('camera', 18)}</button>` : it.active && it.img ? thumb(it.img) : ''}${pic(it) ? '' : `<span class="cn-emo menu" title="Emoji (Edit to change)" aria-hidden="true">${itemEmoji(it, cats.find(c => c.id === it.category_id)?.name || '')}</span>`}${vegDot(it.is_veg)}<div><b>${esc(it.name)}</b>${it.menus?.length ? ` <span class="cn-tm ${it.off_now ? 'off' : ''}" title="${it.off_now ? 'Not on sale now: its time menu is not running' : 'On sale now'}">${I('clock', 11)} ${esc(it.menus.join(' · '))}${it.off_now ? ' · off now' : ''}</span>` : ''}${it.is_combo ? ` <span class="cn-combo">Combo</span> <span class="muted small">${comboLine(it, rupees)}</span>` : ''} ${it.active && can.menu_items ? `<label class="cn-qp">₹<input inputmode="decimal" data-price="${it.id}" value="${it.price_paise / 100}" aria-label="Price of ${esc(it.name)} in rupees"></label>` : `<span class="cn-price">${rupees(it.price_paise)}</span>`}${it.deal ? ' ' + dealBadge(it.deal) + ` <b class="cn-price">${rupees(it.price_now)}</b>` : ''}${it.description ? `<div class="muted small">${esc(it.description)}</div>` : ''}${it.active && m.left?.[it.id] != null ? `<div class="small ${m.left[it.id] ? 'muted' : 'err'}">${it.sold_out_by === 'stock' || !m.left[it.id] ? 'Out in the store: sold out until stock comes in' : `Store has enough for ${m.left[it.id]} plate${m.left[it.id] === 1 ? '' : 's'}`}</div>` : ''}</div></div>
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
    ${all_.length > 3 ? filterBar({ id: 'cnmf', cats: groups.map(g => ({ id: g.id || 'none', name: g.name })), offers: all_.some(i => i.deal), staff: true }) : ''}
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
  wireFilters(main, { id: 'cnmf', key: 'canteen-menu-filters' });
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
