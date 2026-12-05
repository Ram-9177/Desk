// The Menu tab's windows: a category, an item, a combo, its photo and emoji, a deal, a recipe, and the menu upload.
import { useRef, useState, type ReactNode } from 'react';
import { EMOJI_GROUPS, emojiFor } from '../../../public/shared.js';
import { Dialog } from '../../shared/dialog.tsx';
import { Icon } from '../../shared/desk.tsx';
import { useAct } from '../data.ts';
import { ls, rupees } from '../lib/core.ts';
import { VegDot, shrinkImg } from '../ui.tsx';
import { fq } from './Kitchen.tsx';

export interface MItem {
  id: string;
  name: string;
  description?: string;
  price_paise: number;
  price_now: number;
  category_id?: string | null;
  is_veg: number | boolean;
  is_combo?: number | boolean;
  active: number | boolean;
  available?: number;
  unavailable_by?: string;
  sold_out?: number | boolean;
  sold_out_by?: string;
  img?: string | null;
  show_photo?: number;
  emoji?: string;
  menus?: string[];
  off_now?: boolean;
  parts?: { id: string; qty: number; name: string }[];
  saves_paise?: number;
  deal?: { kind: string; pct: number; until?: string | null } | null;
}
export interface MCat {
  id: string;
  name: string;
  items: MItem[];
}
// the form's fields by name (f.name is the form's own name, so fields are read from f.elements)
type F = Record<string, HTMLInputElement>;
const closeOf = (f: HTMLFormElement) => (f.closest('dialog') as HTMLDialogElement).close();

// one window that saves: the error stays inside it, the window closes when the save worked
function Save({
  onClose,
  ok = 'Save',
  save,
  children,
  className,
}: {
  onClose: () => void;
  ok?: string;
  save: (f: F, form: HTMLFormElement) => Promise<void>;
  children: ReactNode;
  className?: string;
}) {
  const [err, setErr] = useState('');
  return (
    <Dialog
      onClose={onClose}
      ok={ok}
      error={err}
      className={className}
      onSubmit={async f => {
        try {
          await save(f.elements as unknown as F, f);
          closeOf(f);
        } catch (e) {
          setErr((e as Error).message);
        }
      }}
    >
      {children}
    </Dialog>
  );
}
export function CatDialog({ id, name = '', onClose }: { id?: string; name?: string; onClose: () => void }) {
  const { api } = useAct();
  return (
    <Save
      onClose={onClose}
      save={f =>
        id
          ? api('/canteen/categories/' + id, { method: 'PATCH', body: { name: f.name.value } })
          : api('/canteen/categories', { method: 'POST', body: { name: f.name.value } })
      }
    >
      <h3>{id ? 'Rename category' : 'New category'}</h3>
      <label>Name</label>
      <input name="name" required maxLength={60} defaultValue={name} placeholder="e.g. Snacks" />
    </Save>
  );
}
// the emoji (Automatic = from the name) and, for an item with a photo, whether the menu shows the photo or the emoji
function EmojiPick({ it, auto }: { it: Partial<MItem>; auto: string }) {
  return (
    <>
      <label>
        Emoji <span className="muted small">({it.img ? 'shown if you choose the emoji below' : 'shown when the item has no photo'})</span>
      </label>
      <div className="cn-emopick" role="radiogroup" aria-label="Emoji">
        <label className="cn-emoauto">
          <input type="radio" name="emoji" value="" defaultChecked={!it.emoji} />
          <span>
            <b className="cn-emoa" aria-hidden="true">
              {auto}
            </b>
            Automatic<small>from the name</small>
          </span>
        </label>
        {(EMOJI_GROUPS as unknown as [string, string[]][]).map(([g, list]) => (
          <div className="cn-emog" key={g}>
            <span className="muted small">{g}</span>
            <div>
              {list.map(e => (
                <label title={e} key={e}>
                  <input type="radio" name="emoji" value={e} defaultChecked={it.emoji === e} aria-label={e} />
                  <span>{e}</span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
const ShowPick = ({ it }: { it: Partial<MItem> }) => (
  <>
    <label>On the menu, show</label>
    <div className="cn-opts">
      <label className="cn-opt">
        <input type="radio" name="show_photo" value="1" defaultChecked={it.show_photo !== 0} />
        <span>
          <b>The photo</b>
        </span>
      </label>
      <label className="cn-opt">
        <input type="radio" name="show_photo" value="0" defaultChecked={it.show_photo === 0} />
        <span>
          <b>The emoji</b>
        </span>
      </label>
    </div>
  </>
);
const look = (f: HTMLFormElement) => ({
  emoji: f.querySelector<HTMLInputElement>('[name=emoji]:checked')?.value || '',
  ...(f.querySelector('[name=show_photo]') ? { show_photo: f.querySelector<HTMLInputElement>('[name=show_photo]:checked')?.value === '1' } : {}),
});
// the "Automatic" choice shows what the name would give, as it is typed
function useAuto(it: Partial<MItem>, cats: MCat[]) {
  const [nm, setNm] = useState(it.name || ''),
    [cat, setCat] = useState(it.category_id || '');
  return { auto: String(emojiFor(nm, cats.find(c => c.id === cat)?.name || '')), setNm, setCat };
}
export function ItemDialog({ it, cats, onClose }: { it: Partial<MItem>; cats: MCat[]; onClose: () => void }) {
  const { api, toast } = useAct();
  const a = useAuto(it, cats);
  return (
    <Save
      onClose={onClose}
      save={async (f, form) => {
        const body = {
          name: f.name.value,
          price: f.price.value,
          category_id: f.category_id.value,
          description: f.description.value,
          is_veg: f.is_veg.checked,
          ...look(form),
        };
        if (it.id) await api('/canteen/items/' + it.id, { method: 'PATCH', body });
        else {
          await api('/canteen/items', { method: 'POST', body });
          toast('Item added');
        }
      }}
    >
      <h3>{it.id ? 'Edit item' : 'New item'}</h3>
      <label>Name</label>
      <input name="name" required maxLength={80} defaultValue={it.name || ''} placeholder="e.g. Masala dosa" onInput={e => a.setNm(e.currentTarget.value)} />
      <label>Price (₹)</label>
      <input name="price" required inputMode="decimal" defaultValue={it.price_paise != null ? it.price_paise / 100 : ''} placeholder="e.g. 40" />
      <label>Category</label>
      <select name="category_id" defaultValue={it.category_id || ''} onChange={e => a.setCat(e.target.value)}>
        <option value="">No category</option>
        {cats.map(c => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <label>
        Description <span className="muted small">(optional)</span>
      </label>
      <input name="description" maxLength={200} defaultValue={it.description || ''} />
      <label className="chk">
        <input type="checkbox" name="is_veg" defaultChecked={it.is_veg !== 0} /> Vegetarian
      </label>
      <EmojiPick it={it} auto={a.auto} />
      {it.img && <ShowPick it={it} />}
    </Save>
  );
}
// a combo: its parts (menu items, not other combos) with how many of each; the price is the combo's own, the saving is shown as you go
export function ComboDialog({ c, cats, all, onClose }: { c: Partial<MItem>; cats: MCat[]; all: MItem[]; onClose: () => void }) {
  const { api, toast } = useAct();
  const a = useAuto(c, cats);
  const have = Object.fromEntries((c.parts || []).map(p => [p.id, p.qty])),
    items = all.filter(x => x.active && !x.is_combo);
  const [qty, setQty] = useState<Record<string, number>>(have),
    [price, setPrice] = useState(c.price_paise != null ? String(c.price_paise / 100) : '');
  const worth = items.reduce((s, x) => s + (qty[x.id] || 0) * x.price_now, 0),
    p = Math.round(Number(price) * 100) || 0;
  return (
    <Save
      onClose={onClose}
      ok={c.id ? 'Save' : 'Add combo'}
      save={async (f, form) => {
        const body = {
          name: f.name.value,
          price: f.price.value,
          category_id: f.category_id.value,
          emoji: form.querySelector<HTMLInputElement>('[name=emoji]:checked')?.value || '',
          parts: Object.entries(qty)
            .filter(([, n]) => n > 0)
            .map(([item_id, n]) => ({ item_id, qty: n })),
        };
        if (c.id) await api('/canteen/combos/' + c.id, { method: 'PATCH', body });
        else await api('/canteen/combos', { method: 'POST', body });
        toast(c.id ? 'Combo saved' : 'Combo added');
      }}
    >
      <h3>{c.id ? 'Edit combo' : 'New combo'}</h3>
      <label>Name</label>
      <input name="name" required maxLength={80} defaultValue={c.name || ''} placeholder="e.g. Lunch combo" onInput={e => a.setNm(e.currentTarget.value)} />
      <label>Combo price (₹)</label>
      <input name="price" required inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} placeholder="e.g. 99" />
      <label>Category</label>
      <select name="category_id" defaultValue={c.category_id || ''} onChange={e => a.setCat(e.target.value)}>
        <option value="">No category</option>
        {cats.map(x => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
      </select>
      <label>
        What is in it <span className="muted small">(set how many of each)</span>
      </label>
      <div className="cn-cparts">
        {items.length ? (
          items.map(x => (
            <label className="cn-cpart" key={x.id}>
              <span>
                <VegDot v={x.is_veg} /> {x.name} <span className="muted small">{rupees(x.price_now)}</span>
              </span>
              <input
                type="number"
                min="0"
                max="20"
                name="part"
                data-id={x.id}
                value={qty[x.id] || 0}
                onChange={e => setQty(q => ({ ...q, [x.id]: +e.target.value || 0 }))}
                aria-label={`How many ${x.name}`}
              />
            </label>
          ))
        ) : (
          <p className="muted small">Add items to the menu first.</p>
        )}
      </div>
      <div className="cn-csum muted small" id="csum">
        {worth ? (
          <>
            Items worth {rupees(worth)}
            {p ? (
              p < worth ? (
                <>
                  {' · '}
                  <b className="cn-save">saves {rupees(worth - p)}</b>
                </>
              ) : (
                ' · no saving at this price'
              )
            ) : null}
          </>
        ) : (
          'Pick at least one item'
        )}
      </div>
      <EmojiPick it={c} auto={a.auto} />
    </Save>
  );
}
export function PhotoDialog({ it, cats, onClose }: { it: MItem; cats: MCat[]; onClose: () => void }) {
  const { api, toast } = useAct();
  const [shown, setShown] = useState(it.img || ''),
    file = useRef<HTMLInputElement>(null);
  return (
    <Save
      onClose={onClose}
      save={async (_f, form) => {
        const fl = file.current!.files?.[0];
        if (fl) await api(`/canteen/items/${it.id}/photo`, { method: 'PUT', body: { data: await shrinkImg(fl) } });
        await api('/canteen/items/' + it.id, { method: 'PATCH', body: look(form) });
        toast(fl ? 'Photo saved' : 'Saved');
      }}
    >
      <h3>Photo &amp; emoji · {it.name}</h3>
      <p className="muted small">Shown to students, at the counter and in the kitchen. Not printed on bills or KOTs.</p>
      <div className="cn-phprev">{shown ? <img src={shown} alt="" /> : <span className="muted">No photo yet</span>}</div>
      <input
        type="file"
        accept="image/*"
        name="file"
        ref={file}
        aria-label="Choose a photo"
        onChange={async e => {
          const fl = e.target.files?.[0];
          if (fl) setShown(await shrinkImg(fl));
        }}
      />
      {it.img && (
        <p>
          <button
            type="button"
            className="btn danger"
            id="phdel"
            onClick={async e => {
              const d = e.currentTarget.closest('dialog') as HTMLDialogElement;
              try {
                await api(`/canteen/items/${it.id}/photo`, { method: 'DELETE' });
                d.close();
                toast('Photo removed');
              } catch (er) {
                toast((er as Error).message);
              }
            }}
          >
            Remove photo
          </button>
        </p>
      )}
      {it.img && <ShowPick it={it} />}
      <EmojiPick it={it} auto={String(emojiFor(it.name, cats.find(c => c.id === it.category_id)?.name || ''))} />
    </Save>
  );
}
const DealForm = ({ title, kinds }: { title: string; kinds: [string, string][] }) => (
  <>
    <h3>{title}</h3>
    <label>Type</label>
    <select name="kind">
      {kinds.map(([k, l]) => (
        <option key={k} value={k}>
          {l}
        </option>
      ))}
    </select>
    <label>Discount (%)</label>
    <input name="pct" type="number" min="1" max="90" required defaultValue="20" />
    <label>For how long</label>
    <select name="mins" defaultValue="30">
      <option value="15">15 minutes</option>
      <option value="30">30 minutes</option>
      <option value="60">1 hour</option>
      <option value="120">2 hours</option>
      <option value="240">4 hours</option>
      <option value="0">Until I end it (discount only)</option>
    </select>
    <p className="muted small">Students see the badge and the new price straight away; a flash or end-of-day sale also pops up on their menu.</p>
  </>
);
export function DealDialog({ it, onClose }: { it?: MItem; onClose: () => void }) {
  const { api, toast } = useAct();
  return (
    <Save
      onClose={onClose}
      save={async f => {
        if (it) {
          await api('/canteen/items/' + it.id, { method: 'PATCH', body: { deal_pct: +f.pct.value, deal_kind: f.kind.value, deal_minutes: +f.mins.value } });
          toast('Deal is live');
        } else {
          if (!+f.mins.value) throw new Error('Pick how long the sale runs');
          const r = await api<{ items: number }>('/canteen/deals/all', {
            method: 'POST',
            body: { pct: +f.pct.value, minutes: +f.mins.value, kind: f.kind.value },
          });
          toast(`Sale on ${r.items} items`);
        }
      }}
    >
      {it ? (
        <DealForm
          title={`Deal on ${it.name} (${rupees(it.price_paise)})`}
          kinds={[
            ['flash', '⚡ Flash sale'],
            ['eod', '🌙 End-of-day sale'],
            ['discount', 'Discount'],
          ]}
        />
      ) : (
        <DealForm
          title="Sale on everything in stock"
          kinds={[
            ['eod', '🌙 End-of-day sale'],
            ['flash', '⚡ Flash sale'],
          ]}
        />
      )}
      {it?.deal && (
        <p>
          <button
            type="button"
            className="btn danger"
            id="nodeal"
            onClick={async e => {
              const d = e.currentTarget.closest('dialog') as HTMLDialogElement;
              await api('/canteen/items/' + it.id, { method: 'PATCH', body: { deal_pct: 0 } });
              d.close();
              toast('Deal ended');
            }}
          >
            End this deal
          </button>
        </p>
      )}
    </Save>
  );
}
// the stock one plate takes; kg and litre can be typed in g and ml
const SUB: Record<string, [string, number]> = { kg: ['g', 1000], litre: ['ml', 1000] };
interface Stock {
  id: string;
  name: string;
  unit: string;
}
interface Line {
  k: number;
  inv_id: string;
  q: string;
  u: string;
}
export function RecipeDialog({
  it,
  stock,
  recipes,
  onClose,
}: {
  it: MItem;
  stock: Stock[];
  recipes: { item_id: string; inv_id: string; qty: number }[];
  onClose: () => void;
}) {
  const { api, toast } = useAct();
  const inv = (id: string) => stock.find(s => s.id === id);
  const had = recipes.filter(r => r.item_id === it.id),
    mine = had.filter(r => inv(r.inv_id)),
    gone = had.length - mine.length;
  const key = useRef(0);
  const [lines, setLines] = useState<Line[]>(() =>
    (mine.length ? mine : [{ inv_id: '', qty: 0 }]).map(r => {
      const s = inv(r.inv_id),
        sub = !!(s && SUB[s.unit] && r.qty < 1);
      return { k: key.current++, inv_id: r.inv_id, q: r.qty ? fq(sub ? r.qty * SUB[s!.unit][1] : r.qty) : '', u: s ? (sub ? SUB[s.unit][0] : s.unit) : 'unit' };
    }),
  );
  const set = (k: number, x: Partial<Line>) => setLines(l => l.map(y => (y.k === k ? { ...y, ...x } : y)));
  return (
    <Save
      onClose={onClose}
      ok="Save recipe"
      save={async () => {
        const out = lines
          .filter(l => l.inv_id || l.q.trim())
          .map(l => {
            const s = inv(l.inv_id);
            if (!s) throw new Error('Pick the stock item on each line (or remove the line)');
            const q = Number(l.q.trim().replace(/,/g, ''));
            if (!(q > 0)) throw new Error(`Enter how much ${s.name} one plate takes`);
            return { inv_id: s.id, qty: SUB[s.unit] && l.u === SUB[s.unit][0] ? q / SUB[s.unit][1] : q };
          });
        const r = await api<{ left: number | null }>(`/canteen/items/${it.id}/recipe`, { method: 'PUT', body: { lines: out } });
        toast(
          !out.length
            ? 'Recipe removed: orders no longer take stock for this item'
            : r.left === 0
              ? 'Recipe saved. The store is short of it, so the item is sold out until stock comes in'
              : `Recipe saved · the store has enough for ${r.left} plate${r.left === 1 ? '' : 's'}`,
          6000,
        );
      }}
    >
      <h3>Recipe · {it.name}</h3>
      <p className="muted small">
        The stock one plate takes. When an order goes to the kitchen, its plates take this out of the inventory; a rejected order that was not cooked puts it
        back. When the store can't make one plate, the item goes sold out by itself and comes back when the stock does.
      </p>
      {!!gone && (
        <div className="cn-warn" style={{ display: 'block' }}>
          <Icon name="alert" size={14} /> {gone} stock item{gone === 1 ? ' was' : 's were'} removed from the inventory, so {gone === 1 ? 'it is' : 'they are'}{' '}
          left out of this recipe. Save to keep it that way.
        </div>
      )}
      <div id="reclines">
        {lines.map(l => {
          const s = inv(l.inv_id);
          return (
            <div className="cn-recl" key={l.k}>
              <select
                data-ri
                aria-label="Stock item"
                value={l.inv_id}
                onChange={e => {
                  const n = inv(e.target.value);
                  set(l.k, { inv_id: e.target.value, u: n ? n.unit : 'unit' });
                }}
              >
                <option value="">Stock item…</option>
                {stock.map(x => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
              <input
                data-rq
                inputMode="decimal"
                aria-label="Quantity per plate"
                placeholder="per plate"
                value={l.q}
                onChange={e => set(l.k, { q: e.target.value })}
              />
              <select data-ru aria-label="Unit" value={l.u} onChange={e => set(l.k, { u: e.target.value })}>
                {s ? [s.unit, ...(SUB[s.unit] ? [SUB[s.unit][0]] : [])].map(u => <option key={u}>{u}</option>) : <option>unit</option>}
              </select>
              <button type="button" className="iconbtn" data-rx aria-label="Remove this line" onClick={() => setLines(x => x.filter(y => y.k !== l.k))}>
                <Icon name="x" size={15} />
              </button>
            </div>
          );
        })}
      </div>
      <p className="row">
        <button type="button" className="btn soft" id="recadd" onClick={() => setLines(x => [...x, { k: key.current++, inv_id: '', q: '', u: 'unit' }])}>
          <Icon name="plus" size={15} /> Add a stock item
        </button>
      </p>
    </Save>
  );
}
// ---- Upload menu (CSV or Excel): choose a file → match its columns → preview (nothing saved) → Import. The server reads and checks; this only maps. ----
const MU_F: [string, string, boolean?][] = [
  ['name', 'Item name', true],
  ['price', 'Price (₹)', true],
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
const MU_SYN: Record<string, string[]> = {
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
const norm = (v: unknown) =>
  String(v)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
const guess = (cols: string[], saved: Record<string, string>) => {
  const used = new Set<number>(),
    map: Record<string, number> = {},
    take = (f: string, i: number) => {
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
interface Read {
  columns: string[];
  rows: string[][];
  lines: number[];
  total: number;
}
interface Plan {
  added: number;
  updated: number;
  moved?: number;
  categories_created: number;
  rejected: { row: number; reason: string }[];
  duplicates?: { count: number; names: string[] };
}
export function UploadMenuDialog({ slug, onClose }: { slug: string; onClose: () => void }) {
  const { api, toast } = useAct();
  const muKey = 'canteen-map-' + slug;
  const [rd, setRd] = useState<Read | null>(null),
    [file, setFile] = useState(''),
    [map, setMap] = useState<Record<string, number>>({}),
    [plan, setPlan] = useState<{ p: Plan; rows: Record<string, unknown>[] } | null>(null),
    [step, setStep] = useState(1),
    [chosen, setChosen] = useState(false),
    [busy, setBusy] = useState(''),
    [err, setErr] = useState('');
  const fileIn = useRef<HTMLInputElement>(null);
  const get = async (path: string, name: string) => {
    try {
      const res = await api<Response>(path, { raw: true });
      if (!res.ok) throw new Error('Could not download');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await res.blob());
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const read = async () => {
    const fl = fileIn.current?.files?.[0];
    if (!fl) throw new Error('Choose a file first');
    if (/\.xls$/i.test(fl.name)) throw new Error('This is an old Excel file (.xls). Save it as .xlsx or .csv and upload that');
    if (fl.size > 5 * 1024 * 1024) throw new Error('The file is bigger than 5 MB: a menu file is usually a few KB');
    const data = await new Promise<string>((ok, no) => {
      const r = new FileReader();
      r.onload = () => ok(r.result as string);
      r.onerror = () => no(new Error('Could not open the file'));
      r.readAsDataURL(fl);
    });
    const r = await api<Read>('/canteen/menu/read', { method: 'POST', body: { name: fl.name, data } });
    setRd(r);
    setFile(fl.name);
    setMap(guess(r.columns, ls.get(muKey, {})));
    setStep(2);
  };
  const preview = async () => {
    ls.set(muKey, Object.fromEntries(Object.entries(map).map(([k, i]) => [k, rd!.columns[i]]))); // remembered by column name for the next upload
    const rows = rd!.rows.map((r, i) => ({ ...Object.fromEntries(Object.entries(map).map(([k, c]) => [k, r[c]])), row: rd!.lines[i] }));
    const p = await api<Plan>('/canteen/menu/import', { method: 'POST', body: { rows, dry_run: true } });
    setPlan({ p, rows });
    setStep(3);
  };
  const importNow = async (f: HTMLFormElement) => {
    const r = await api<Plan>('/canteen/menu/import', { method: 'POST', body: { rows: plan!.rows, dry_run: false } });
    closeOf(f);
    toast(`Added ${r.added}, updated ${r.updated}${r.moved ? ` (${r.moved} moved)` : ''}, skipped ${r.rejected.length}`);
  };
  // one button walks the steps (Next → Preview → Import); a failed step stays put with its message
  const act = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setErr('');
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy('');
  };
  const label = busy || (step === 1 ? 'Next' : step === 2 ? 'Preview' : 'Import'),
    ready = step === 1 ? chosen : step === 2 ? map.name != null && map.price != null : !!plan && plan.p.added + plan.p.updated > 0;
  const p = plan?.p;
  return (
    <Dialog
      onClose={onClose}
      className="mu"
      ok={label}
      okId="mugo"
      okDisabled={!!busy || !ready}
      error={err}
      onSubmit={f =>
        act(step === 1 ? 'Reading…' : step === 2 ? 'Checking…' : 'Importing…', () => (step === 1 ? read() : step === 2 ? preview() : importNow(f)))
      }
    >
      <h3>Upload menu</h3>
      <div id="mu">
        {step === 1 && (
          <>
            <p className="muted small">
              A .csv or .xlsx file with one item per row and the column names in the first row. Next you match its columns, then see what will change before
              anything is saved.
            </p>
            <label className="mu-file">
              <Icon name="file" size={22} />
              <b>Choose a .csv or .xlsx file</b>
              <span className="muted small">Up to 500 items, 5 MB</span>
              <input
                type="file"
                ref={fileIn}
                accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                onChange={e => {
                  const has = !!e.target.files?.length;
                  setChosen(has);
                  if (has) void act('Reading…', read);
                }}
              />
            </label>
            <div className="mu-dl">
              <span className="muted small">
                <b>Download a file to fill in:</b> your current menu, the Excel template with dropdowns (category, Veg / Non-veg, Yes / No, deal type) and
                sample dishes, the same sample as a CSV, or an empty CSV. A CSV can't hold dropdowns. Edit it and upload it here; a name already on the menu
                updates that item.
              </span>
              <button type="button" className="btn soft" data-dl="current" onClick={() => void get('/canteen/menu-export.csv', `canteen-menu-${slug}.csv`)}>
                <Icon name="download" size={15} /> Download my current menu
              </button>
              <button type="button" className="btn soft" data-dl="xlsx" onClick={() => void get('/canteen/menu-template.xlsx', 'canteen-menu-template.xlsx')}>
                <Icon name="download" size={15} /> Template with dropdowns (Excel)
              </button>
              <button type="button" className="btn soft" data-dl="sample" onClick={() => void get('/canteen/menu-sample.csv', 'canteen-menu-sample.csv')}>
                <Icon name="download" size={15} /> Sample (CSV)
              </button>
              <button type="button" className="btn soft" data-dl="template" onClick={() => void get('/canteen/menu-template.csv', 'canteen-menu-template.csv')}>
                <Icon name="download" size={15} /> Empty template (CSV)
              </button>
            </div>
          </>
        )}
        {step === 2 && rd && (
          <>
            <p className="muted small">
              <b>{file}</b> · {rd.total} row{rd.total === 1 ? '' : 's'}. Pick the column that holds each field; <b>Item name</b> and <b>Price</b> are needed.
            </p>
            <div className="mu-map">
              {MU_F.map(([k, l, req]) => (
                <label key={k}>
                  <span>
                    {l}
                    {req && (
                      <>
                        {' '}
                        <b className="mu-req" aria-label="needed">
                          *
                        </b>
                      </>
                    )}
                  </span>
                  <select
                    data-map={k}
                    value={map[k] ?? ''}
                    onChange={e =>
                      setMap(m => {
                        const n = { ...m };
                        if (e.target.value === '') delete n[k];
                        else n[k] = +e.target.value;
                        return n;
                      })
                    }
                  >
                    <option value="">Not in my file</option>
                    {rd.columns.map((c, i) => (
                      <option key={i} value={i}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <small className="muted" data-eg={k}>
                    {map[k] == null ? '' : rd.rows[0]?.[map[k]] ? 'e.g. ' + rd.rows[0][map[k]].slice(0, 40) : 'first row: empty'}
                  </small>
                </label>
              ))}
            </div>
            <p>
              <button
                type="button"
                className="btn soft"
                id="muother"
                onClick={() => {
                  setStep(1);
                  setChosen(false);
                  setRd(null);
                }}
              >
                Choose another file
              </button>
            </p>
          </>
        )}
        {step === 3 && p && (
          <>
            <div className="mu-sum">
              {(
                [
                  [p.added, 'to add'],
                  [p.updated, 'to update', p.moved ? `${p.moved} of them move${p.moved === 1 ? 's' : ''} category` : ''],
                  [p.categories_created, p.categories_created === 1 ? 'new category' : 'new categories'],
                  [p.rejected.length, 'skipped'],
                ] as [number, string, string?][]
              ).map(([n, l, sub], i) => (
                <div key={l} className={i === 3 && n ? 'bad' : ''}>
                  <b>{n}</b> {l}
                  {sub && <small>{sub}</small>}
                </div>
              ))}
            </div>
            <p className="muted small">
              A name already on the menu, in any category and whatever the capitals or spaces, updates that item (price, description, veg, sold out, order,
              deal); the file's spelling replaces the stored one; a different category in the file moves it there, an empty one leaves it where it is. A deal
              with the item's own % and type keeps its end time (change the % or type, or use the deal buttons, to restart it). Other names are added. Each name
              once per file. Nothing is removed, and nothing is saved until you press Import.
            </p>
            {!!p.duplicates?.count && (
              <p className="mu-note small">
                <b>
                  {p.duplicates.count} name{p.duplicates.count === 1 ? ' appears' : 's appear'} more than once on your menu already:
                </b>{' '}
                {p.duplicates.names.join(', ')}
                {p.duplicates.count > 5 ? '…' : ''}. A row with that name updates the oldest one; remove the extra copies from the menu when you can.
              </p>
            )}
            {!!p.rejected.length && (
              <>
                <b className="small">Rows that will be skipped</b>
                <ul className="mu-rej">
                  {p.rejected.map((r, k) => (
                    <li key={k}>
                      <b>Row {r.row}</b> {r.reason}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p>
              <button type="button" className="btn soft" id="muback" onClick={() => setStep(2)}>
                Back to the columns
              </button>
            </p>
          </>
        )}
      </div>
    </Dialog>
  );
}
