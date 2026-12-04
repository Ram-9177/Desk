import { every, rupees } from '../core.js';

// Tables: the floor at a glance (free / occupied, each occupied table's bill), Free when the guests leave; managers set the tables up.
export async function tables(pg) {
  const { I, api, can, draw, esc, hash, head, main, toast, wire } = pg;
  const { tables: list } = await api('/canteen/tables'),
    on = list.filter(t => t.active),
    busy = on.filter(t => t.status === 'occupied'),
    mins = s => Math.max(0, Math.round((Date.now() - new Date(s)) / 60e3));
  main.innerHTML = `${head()}
    <div class="cn-tsum"><span><b>${on.length - busy.length}</b> free</span><span><b>${busy.length}</b> occupied</span><span><b>${on.length}</b> tables</span></div>
    ${
      on.length
        ? `<div class="cn-floor">${on
            .map(
              t => `<div class="card cn-table ${t.status}"><div class="cn-thead"><b>Table ${esc(t.name)}</b><span class="cn-tst">${t.status === 'occupied' ? `Occupied · ${mins(t.since)} min` : 'Free'}</span></div>
          <div class="muted small">${t.seats} seats${t.area ? ' · ' + esc(t.area) : ''}</div>
          ${
            t.status === 'occupied'
              ? `<div class="cn-tbill">${t.orders.map(o => `<div><span>${esc(o.token)} · ${esc(o.status)}</span><b>${rupees(o.total_paise)}</b></div>`).join('') || '<span class="muted small">Order being placed…</span>'}</div>
          <div class="cn-item cn-tot"><b>Bill</b><b>${rupees(t.total_paise)}</b></div>
          <button type="button" class="btn soft" data-free="${esc(t.id)}" data-n="${esc(t.name)}">${I('check', 15)} Guests left · free table</button>`
              : ''
          }</div>`,
            )
            .join('')}</div>`
        : `<div class="card empty"><span class="et">No tables yet</span><span>${can.settings_tables ? 'Add your tables below.' : 'Ask the manager to add the tables.'}</span></div>`
    }
    ${
      can.settings_tables
        ? `<details class="card cn-tset" ${on.length ? '' : 'open'}><summary><b>Set up tables</b></summary>
      <form id="tadd" class="cn-hgrid2"><div><label>Add how many tables?</label><input name="count" type="number" min="1" max="100" value="10"></div><div><label>Seats each</label><input name="seats" type="number" min="1" max="50" value="4"></div><div><label>Area <span class="muted small">(optional)</span></label><input name="area" maxlength="30" placeholder="e.g. Ground floor"></div><div><label>&nbsp;</label><button class="btn primary">${I('plus', 15)} Add tables</button></div></form>
      <div class="cn-tlist">${list
        .map(
          t => `<form class="cn-trow" data-id="${esc(t.id)}"><input name="name" value="${esc(t.name)}" maxlength="20" aria-label="Name"><input name="seats" type="number" min="1" max="50" value="${t.seats}" aria-label="Seats"><input name="area" value="${esc(t.area)}" maxlength="30" placeholder="Area" aria-label="Area">
          <label class="cn-sw"><input type="checkbox" name="active" ${t.active ? 'checked' : ''}> In use</label><button class="btn soft">Save</button><button type="button" class="btn" data-del="${esc(t.id)}" aria-label="Remove table ${esc(t.name)}">${I('x', 15)}</button></form>`,
        )
        .join('')}</div></details>`
        : ''
    }`;
  wire();
  const act = async (fn, msg) => {
    try {
      await fn();
      if (msg) toast(msg);
      draw();
    } catch (e) {
      toast(e.message);
    }
  };
  main
    .querySelectorAll('[data-free]')
    .forEach(
      b =>
        (b.onclick = () =>
          confirm(`Free table ${b.dataset.n}? Its orders stay as they are.`) &&
          act(() => api(`/canteen/tables/${b.dataset.free}/free`, { method: 'POST' }), `Table ${b.dataset.n} is free`)),
    );
  const add = main.querySelector('#tadd');
  if (add)
    add.onsubmit = e => {
      e.preventDefault();
      act(() => api('/canteen/tables', { method: 'POST', body: { count: add.count.value, seats: add.seats.value, area: add.area.value } }), 'Tables added');
    };
  main.querySelectorAll('.cn-trow').forEach(
    f =>
      (f.onsubmit = e => {
        e.preventDefault();
        act(
          () =>
            api(`/canteen/tables/${f.dataset.id}`, {
              method: 'PATCH',
              body: { name: f.name.value, seats: f.seats.value, area: f.area.value, active: f.active.checked },
            }),
          'Saved',
        );
      }),
  );
  main
    .querySelectorAll('[data-del]')
    .forEach(b => (b.onclick = () => confirm('Remove this table?') && act(() => api(`/canteen/tables/${b.dataset.del}`, { method: 'DELETE' }), 'Removed')));
  // the floor changes as orders come in: refresh every 20 s, but never while someone is editing the set-up
  every(20e3, () => !main.querySelector('.cn-tset')?.contains(document.activeElement) && main.querySelector('.cn-tsum') && draw(), hash);
}
