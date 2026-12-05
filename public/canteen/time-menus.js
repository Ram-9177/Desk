import { H } from './core.js';

// ---- time menus (Morning, Night …): each runs at its own times and puts only its items on sale. Staff set them up on the
// desk's Menu tab (web/canteen/TimeMenus.tsx); students see this line. ----
// students and the counter: which time menu is on now, and which comes next
export const timeMenuLine = (t, { esc, I } = H) =>
  t && (t.now?.length || t.next)
    ? `<div class="cn-tmnow small">${I('clock', 13)} ${t.now?.length ? `<b>${esc(t.now.map(x => `${x.name} menu`).join(' & '))}</b> till ${esc(t.now.map(x => x.to).join(' / '))}` : 'Some items are on a time menu'}${t.next ? ` · <span class="muted">${esc(t.next.name)} menu from ${esc(t.next.from)}</span>` : ''}</div>`
    : '';
