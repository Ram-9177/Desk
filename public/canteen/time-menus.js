import { H } from './core.js';

// ---- time menus (Morning, Night …): each runs at its own times and puts only its items on sale; items on no time menu sell all day ----
const tmText = ms => ms.map(x => `${x.name} ${x.from}–${x.to}${x.mode === 'on' ? ' (on by hand)' : x.mode === 'off' ? ' (off)' : ''}`).join(' · ');
// the usual slots of a day, to add in one tap (times can be changed after)
export const SLOTS = [
  ['Morning', '07:00', '11:00'],
  ['Afternoon', '11:00', '16:00'],
  ['Evening', '16:00', '19:00'],
  ['Night', '19:00', '23:00'],
  ['Midnight', '23:00', '03:00'],
];
const MODES = [
  ['auto', 'Auto', 'Runs by its times'],
  ['on', 'On', 'On now, whatever the time'],
  ['off', 'Off', 'Off: its items wait'],
];
export function timeMenusCard(m, items) {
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
    <p class="row cn-tmslots"><span class="muted small">Add a slot:</span>${SLOTS.map(([n, f, t]) => `<button type="button" class="tab" data-slot="${n}" title="${n} ${f}–${t}">${n}</button>`).join('')}</p>
    <p class="row"><button type="button" class="btn soft" id="cntmadd">${I('plus', 15)} Add time menu</button><button type="button" class="btn primary" id="cntmsave">Save time menus</button></p>
    <datalist id="cntmitems">${items
      .filter(i => i.active)
      .map(i => `<option value="${esc(i.name)}">`)
      .join('')}</datalist></details>`;
}
export function wireTimeMenus(m, items, redraw) {
  const { api, esc, toast } = H,
    box = document.getElementById('cntm'),
    now = (m.menus_now || []).map(x => x.name);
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
        <div class="cn-tmmode" role="radiogroup" aria-label="${esc(x.name || 'This menu')}: on or off">${MODES.map(([v, l, t]) => `<button type="button" role="radio" aria-checked="${(x.mode || 'auto') === v}" class="tab ${(x.mode || 'auto') === v ? 'on' : ''}" data-mode="${v}" title="${t}">${l}</button>`).join('')}${now.includes(x.name) ? ' <span class="cn-live small">● Running now</span>' : ''}</div>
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
  box.addEventListener('click', async e => {
    const sl = e.target.closest('[data-slot]');
    if (sl) {
      const [n, f, t] = SLOTS.find(x => x[0] === sl.dataset.slot);
      if (list.some(x => x.name.toLowerCase() === n.toLowerCase())) return toast(`There is a ${n} menu already`);
      list.push({ name: n, from: f, to: t, items: [] });
      return draw();
    }
    const md = e.target.closest('[data-mode]');
    if (md) {
      const x = rowOf(md),
        mode = md.dataset.mode;
      // a saved menu switches at once; a new one keeps the choice until Save
      if (!x.id) {
        x.mode = mode;
        return draw();
      }
      try {
        const r = await api(`/canteen/time-menus/${encodeURIComponent(x.id)}`, { method: 'PATCH', body: { mode } });
        x.mode = mode;
        toast(
          `${x.name}: ${mode === 'auto' ? `runs by its times (${x.from}–${x.to})` : mode === 'on' ? 'switched on' : 'switched off'}${r.now.length ? ` · on now: ${r.now.map(m => m.name).join(', ')}` : ' · no menu on now'}`,
        );
        redraw();
      } catch (er) {
        toast(er.message);
      }
      return;
    }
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
export const timeMenuLine = (t, { esc, I } = H) =>
  t && (t.now?.length || t.next)
    ? `<div class="cn-tmnow small">${I('clock', 13)} ${t.now?.length ? `<b>${esc(t.now.map(x => `${x.name} menu`).join(' & '))}</b> till ${esc(t.now.map(x => x.to).join(' / '))}` : 'Some items are on a time menu'}${t.next ? ` · <span class="muted">${esc(t.next.name)} menu from ${esc(t.next.from)}</span>` : ''}</div>`
    : '';
