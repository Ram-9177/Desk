// Menu filters: search and dropdowns (category, veg / non-veg, availability, price range, sort) that all work
// together. Used on the staff Master Menu (and the student menu). Sorting by price or name lists the matches in one list
// across categories (as shops do); "Menu order" puts them back. The choices are kept for next time; the search is not.
import { useState } from 'react';
import { flushSync } from 'react-dom';
import { Icon } from '../shared/desk.tsx';
import { ls } from './lib/core.ts';

export const PRICES: [string, string, number?, number?][] = [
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
export interface FState {
  q: string;
  cat: string;
  type: string;
  avail: string;
  price: string;
  min: string;
  max: string;
  sort: string;
  deal: boolean;
}
const blank = (): FState => ({ q: '', cat: '', type: '', avail: '', price: '', min: '', max: '', sort: '', deal: false });
// what each row gives the filters
export interface FRow {
  name: string; // lower-case name and description
  cat: string;
  veg: boolean;
  price: number; // paise
  avail: 'ok' | 'na' | 'so' | 'gone';
  deal: boolean;
}
export function useFilters(key: string, cats: { id: string }[]) {
  const [st, setSt] = useState<FState>(() => {
    const s = { ...blank(), ...ls.get<Partial<FState>>(key, {}) };
    if (s.cat && !cats.some(c => c.id === s.cat)) s.cat = ''; // a stored category that no longer exists is dropped
    return s;
  });
  // at once: a script (or a test) that sets a box reads the list straight after
  const set = (x: Partial<FState>) =>
    flushSync(() =>
      setSt(o => {
        const n = { ...o, ...x };
        ls.set(key, { ...n, q: '' });
        return n;
      }),
    );
  const [lo, hi] = (() => {
    if (st.price === 'custom') {
      const a = st.min === '' ? 0 : Math.round(+st.min * 100),
        b = st.max === '' ? Infinity : Math.round(+st.max * 100);
      return [Math.min(a, b), Math.max(a, b)];
    }
    const p = PRICES.find(x => x[0] === st.price);
    return p && p.length > 2 ? [p[2]!, p[3]!] : [0, Infinity];
  })();
  const q = st.q.trim().toLowerCase();
  const hit = (d: FRow) =>
    (!q || d.name.includes(q)) &&
    (!st.cat || d.cat === st.cat) &&
    (!st.type || (st.type === 'veg' ? d.veg : !d.veg)) &&
    (!st.avail || d.avail === st.avail) &&
    d.price >= lo &&
    d.price <= hi &&
    (!st.deal || d.deal);
  const cmp =
    st.sort === 'lh'
      ? (a: FRow, b: FRow) => a.price - b.price
      : st.sort === 'hl'
        ? (a: FRow, b: FRow) => b.price - a.price
        : st.sort === 'az'
          ? (a: FRow, b: FRow) => a.name.localeCompare(b.name)
          : null;
  const active = !!(q || st.cat || st.type || st.avail || st.price || st.sort || st.deal);
  return { st, set, hit, cmp, active, clear: () => set(blank()) };
}
export function FilterBar({
  id,
  f,
  cats,
  offers = false,
  staff = false,
  n,
}: {
  id: string;
  f: ReturnType<typeof useFilters>;
  cats: { id: string; name: string }[];
  offers?: boolean;
  staff?: boolean;
  n: number;
}) {
  const { st, set } = f;
  const avail = staff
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
  const name = (list: string[][], v: string) => list.find(x => x[0] === v)?.[1] || '';
  const chips: [keyof FState, string][] = [];
  if (q(st)) chips.push(['q', `“${q(st)}”`]);
  if (st.cat) chips.push(['cat', cats.find(c => c.id === st.cat)?.name || '']);
  if (st.type) chips.push(['type', st.type === 'veg' ? 'Veg only' : 'Non-veg only']);
  if (st.avail) chips.push(['avail', name(avail, st.avail)]);
  if (st.price === 'custom') chips.push(['price', `₹${st.min || 0} – ${st.max ? '₹' + st.max : 'any'}`]);
  else if (st.price) chips.push(['price', name(PRICES as unknown as string[][], st.price)]);
  if (st.sort) chips.push(['sort', name(SORTS, st.sort)]);
  if (st.deal) chips.push(['deal', 'Offers only']);
  const sel = (k: keyof FState, list: string[][]) => (
    <select data-k={k} value={st[k] as string} onChange={e => set({ [k]: e.target.value })} onInput={e => set({ [k]: e.currentTarget.value })}>
      {list.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
  return (
    <div className="cn-fbar" id={id} role="search">
      <div className="cn-search">
        <Icon name="search" size={18} />
        <input
          data-k="q"
          type="search"
          placeholder={`Search ${staff ? 'items' : 'the menu'}`}
          aria-label="Search by item name"
          autoComplete="off"
          value={st.q}
          onChange={e => set({ q: e.target.value })}
          onInput={e => set({ q: e.currentTarget.value })} // also a value set by a script, which onChange misses
        />
      </div>
      <div className="cn-fsel">
        {cats.length > 1 && (
          <label>
            <span>Category</span>
            {sel('cat', [['', 'All categories'], ...cats.map(c => [c.id, c.name])])}
          </label>
        )}
        <label>
          <span>Type</span>
          {sel('type', [
            ['', 'Veg & non-veg'],
            ['veg', 'Veg only'],
            ['nonveg', 'Non-veg only'],
          ])}
        </label>
        <label>
          <span>Availability</span>
          {sel('avail', avail)}
        </label>
        <label>
          <span>Price</span>
          {sel(
            'price',
            PRICES.map(p => [p[0], p[1]]),
          )}
        </label>
        <span className="cn-frange" hidden={st.price !== 'custom'}>
          <label>
            <span>Min ₹</span>
            <input
              data-k="min"
              type="number"
              inputMode="numeric"
              min="0"
              step="1"
              placeholder="0"
              value={st.min}
              onChange={e => set({ min: e.target.value })}
              onInput={e => set({ min: e.currentTarget.value })} // also a value set by a script, which onChange misses
            />
          </label>
          <label>
            <span>Max ₹</span>
            <input
              data-k="max"
              type="number"
              inputMode="numeric"
              min="0"
              step="1"
              placeholder="Any"
              value={st.max}
              onChange={e => set({ max: e.target.value })}
              onInput={e => set({ max: e.currentTarget.value })} // also a value set by a script, which onChange misses
            />
          </label>
        </span>
        <label>
          <span>Sort by</span>
          {sel('sort', SORTS)}
        </label>
        {offers && (
          <label className="chk cn-foff">
            <input type="checkbox" data-k="deal" checked={st.deal} onChange={e => set({ deal: e.target.checked })} /> 🏷️ Offers only
          </label>
        )}
      </div>
      <div className="cn-fchips" aria-live="polite">
        {!!chips.length && (
          <>
            <span className="muted small">
              {n} item{n === 1 ? '' : 's'}
            </span>
            {chips.map(([k, l]) => (
              <button
                key={k}
                type="button"
                className="cn-chip"
                data-x={k}
                aria-label={`Remove filter ${l}`}
                onClick={() => set(k === 'price' ? { price: '', min: '', max: '' } : { [k]: blank()[k] })}
              >
                {l} ✕
              </button>
            ))}
            <button type="button" className="linkbtn" data-x="*" onClick={f.clear}>
              Clear all
            </button>
          </>
        )}
      </div>
    </div>
  );
}
const q = (st: FState) => st.q.trim();
