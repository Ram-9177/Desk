import { ls, rupees } from '../core.js';
import { kept } from '../staff.js';

// Inventory: raw stock (rice, oil, milk, gas …). Stock in with its cost, use, waste with a reason, and counts that set the level.
export async function inventory(pg) {
  const { I, api, can, dlg, draw, esc, head, main, toast, wire } = pg;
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
    <div class="cn-search">${I('search', 18)}<input id="invq" type="search" placeholder="Search stock, e.g. rice" aria-label="Search stock" value="${esc(kept.invQ)}" autocomplete="off"></div>
    <div class="cn-filters"><button type="button" class="tab ${kept.invLow ? 'on' : ''}" id="invlow">Low / out only</button><button type="button" class="tab ${kept.invCat ? '' : 'on'}" data-icf="">All</button>${(v.cats || []).map(c => `<button type="button" class="tab ${kept.invCat === c.id ? 'on' : ''}" data-icf="${esc(c.id)}">${esc(c.name)} <span class="muted small">${c.items}</span></button>`).join('')}</div>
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
    kept.invQ = document.getElementById('invq').value.trim().toLowerCase();
    let n = 0;
    main.querySelectorAll('.cn-inv').forEach(r => {
      const hit =
        (!kept.invQ || r.dataset.iq.includes(kept.invQ)) && (!kept.invCat || r.dataset.icat === kept.invCat) && (!kept.invLow || r.dataset.ilow === '1');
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
    kept.invLow = !kept.invLow;
    draw();
  };
  main.querySelectorAll('[data-icf]').forEach(
    b =>
      (b.onclick = () => {
        kept.invCat = b.dataset.icf;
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
    <div class="cn-hgrid2"><div><label>Unit</label><select name="unit">${v.units.map(u => `<option ${u === (it.unit || 'kg') ? 'selected' : ''}>${u}</option>`).join('')}</select></div><div><label>Category</label><select name="category_id"><option value="">No category</option>${(v.cats || []).map(c => `<option value="${esc(c.id)}" ${c.id === (it.category_id ?? (kept.invCat || '')) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}<option value="__new">＋ New category…</option></select>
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
