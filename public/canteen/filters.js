import { H, ls } from './core.js';

// ---- menu filters: search + dropdowns (category, veg / non-veg, availability, price range, sort) that all work together ----
// Used on the student menu and on the staff Master Menu. Each item row carries what the filters read:
//   data-name (lower-case name and description), data-cat (category id), data-veg (1/0), data-price (paise),
//   data-avail (ok | na = switched unavailable | so = sold out | gone = removed), data-deal (1/0)
// Sorting by price or name lists the matches in one list across categories (as shops do); "Menu order" puts them back.
export const PRICES = [
  ['', 'Any price'],
  ['u50', 'Under ₹50', 0, 4999],
  ['50-100', '₹50 – ₹100', 5000, 10000],
  ['100-200', '₹100 – ₹200', 10000, 20000],
  ['o200', 'Over ₹200', 20001, Infinity],
  ['custom', 'Custom range…'],
];
const SORTS = [
  ['', 'Menu order'],
  ['lh', 'Price: low to high'],
  ['hl', 'Price: high to low'],
  ['az', 'Name: A to Z'],
];
const blank = () => ({ q: '', cat: '', type: '', avail: '', price: '', min: '', max: '', sort: '', deal: false });

export function filterBar({ id, cats, offers = false, staff = false }) {
  const { esc, I } = H,
    opt = (list, cur = '') => list.map(([v, l]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join(''),
    avail = staff
      ? [
          ['', 'All items'],
          ['ok', 'Available'],
          ['na', 'Unavailable'],
          ['so', 'Sold out'],
          ['gone', 'Removed'],
        ]
      : [
          ['', 'All items'],
          ['ok', 'Available now'],
        ];
  return `<div class="cn-fbar" id="${id}" role="search">
    <div class="cn-search">${I('search', 18)}<input data-k="q" type="search" placeholder="Search ${staff ? 'items' : 'the menu'}" aria-label="Search by item name" autocomplete="off"></div>
    <div class="cn-fsel">
      ${cats.length > 1 ? `<label><span>Category</span><select data-k="cat"><option value="">All categories</option>${cats.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select></label>` : ''}
      <label><span>Type</span><select data-k="type"><option value="">Veg &amp; non-veg</option><option value="veg">Veg only</option><option value="nonveg">Non-veg only</option></select></label>
      <label><span>Availability</span><select data-k="avail">${opt(avail)}</select></label>
      <label><span>Price</span><select data-k="price">${opt(PRICES)}</select></label>
      <span class="cn-frange" hidden><label><span>Min ₹</span><input data-k="min" type="number" inputmode="numeric" min="0" step="1" placeholder="0"></label><label><span>Max ₹</span><input data-k="max" type="number" inputmode="numeric" min="0" step="1" placeholder="Any"></label></span>
      <label><span>Sort by</span><select data-k="sort">${opt(SORTS)}</select></label>
      ${offers ? '<label class="chk cn-foff"><input type="checkbox" data-k="deal"> 🏷️ Offers only</label>' : ''}
    </div>
    <div class="cn-fchips" aria-live="polite"></div>
  </div>`;
}

// root: the element holding the bar and the category sections (.cn-cat > .cn-list > .cn-item)
export function wireFilters(root, { id, key, onApply } = {}) {
  const { esc } = H,
    bar = root.querySelector('#' + id);
  if (!bar) return null;
  const st = { ...blank(), ...ls.get(key, {}) },
    sections = [...root.querySelectorAll('.cn-cat')],
    rows = sections.flatMap(sec => [...sec.querySelectorAll('.cn-list > .cn-item')].map(r => ({ r, home: r.parentElement }))),
    flat = document.createElement('div');
  rows.forEach((x, i) => (x.i = i));
  flat.className = 'card cn-list cn-flat';
  flat.hidden = true;
  sections[0]?.before(flat);
  const field = k => bar.querySelector(`[data-k="${k}"]`);
  // a stored category that no longer exists is dropped
  if (st.cat && !bar.querySelector(`[data-k="cat"] option[value="${CSS.escape(st.cat)}"]`)) st.cat = '';
  const put = () => {
    for (const k of Object.keys(st)) {
      const f = field(k);
      if (!f) continue;
      if (f.type === 'checkbox') f.checked = !!st[k];
      else if (f.value !== String(st[k])) f.value = st[k];
    }
    bar.querySelector('.cn-frange').hidden = st.price !== 'custom';
  };
  const range = () => {
    if (st.price === 'custom') {
      const lo = st.min === '' ? 0 : Math.round(+st.min * 100),
        hi = st.max === '' ? Infinity : Math.round(+st.max * 100);
      return [Math.min(lo, hi), Math.max(lo, hi)];
    }
    const p = PRICES.find(x => x[0] === st.price);
    return p && p.length > 2 ? [p[2], p[3]] : [0, Infinity];
  };
  const hit = r => {
    const d = r.dataset,
      [lo, hi] = range(),
      q = st.q.trim().toLowerCase();
    return (
      (!q || d.name.includes(q)) &&
      (!st.cat || d.cat === st.cat) &&
      (!st.type || (st.type === 'veg' ? d.veg === '1' : d.veg === '0')) &&
      (!st.avail || d.avail === st.avail) &&
      +d.price >= lo &&
      +d.price <= hi &&
      (!st.deal || d.deal === '1')
    );
  };
  const chips = () => {
    const sel = k => field(k)?.selectedOptions?.[0]?.textContent || '',
      list = [];
    if (st.q.trim()) list.push(['q', `“${st.q.trim()}”`]);
    if (st.cat) list.push(['cat', sel('cat')]);
    if (st.type) list.push(['type', sel('type')]);
    if (st.avail) list.push(['avail', sel('avail')]);
    if (st.price === 'custom') list.push(['price', `₹${st.min || 0} – ${st.max ? '₹' + st.max : 'any'}`]);
    else if (st.price) list.push(['price', sel('price')]);
    if (st.sort) list.push(['sort', sel('sort')]);
    if (st.deal) list.push(['deal', 'Offers only']);
    return list;
  };
  function apply() {
    put();
    const sorting = !!st.sort,
      cmp =
        st.sort === 'lh'
          ? (a, b) => a.r.dataset.price - b.r.dataset.price || a.i - b.i
          : st.sort === 'hl'
            ? (a, b) => b.r.dataset.price - a.r.dataset.price || a.i - b.i
            : st.sort === 'az'
              ? (a, b) => a.r.dataset.name.localeCompare(b.r.dataset.name)
              : (a, b) => a.i - b.i;
    let n = 0;
    for (const x of [...rows].sort(cmp)) {
      const ok = hit(x.r);
      x.r.hidden = !ok;
      n += ok;
      (sorting ? flat : x.home).append(x.r);
    }
    flat.hidden = !sorting || !n;
    for (const sec of sections) sec.hidden = sorting || ![...sec.querySelectorAll('.cn-list > .cn-item')].some(r => !r.hidden);
    const c = chips();
    bar.querySelector('.cn-fchips').innerHTML = c.length
      ? `<span class="muted small">${n} item${n === 1 ? '' : 's'}</span>${c.map(([k, l]) => `<button type="button" class="cn-chip" data-x="${k}" aria-label="Remove filter ${esc(l)}">${esc(l)} ✕</button>`).join('')}<button type="button" class="linkbtn" data-x="*">Clear all</button>`
      : '';
    onApply?.({ n, active: c.length > 0 });
  }
  const save = () => ls.set(key, { ...st, q: '' }); // the search box starts empty next time; the choices stay
  bar.addEventListener('input', e => {
    const k = e.target.dataset.k;
    if (!k) return;
    st[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    save();
    apply();
  });
  bar.addEventListener('click', e => {
    const x = e.target.closest('[data-x]')?.dataset.x;
    if (!x) return;
    if (x === '*') Object.assign(st, blank());
    else if (x === 'price') Object.assign(st, { price: '', min: '', max: '' });
    else st[x] = blank()[x];
    save();
    apply();
  });
  apply();
  return {
    apply,
    set(k, v) {
      st[k] = v;
      save();
      apply();
    },
    clear() {
      Object.assign(st, blank());
      save();
      apply();
    },
    get active() {
      return chips().length > 0;
    },
  };
}
