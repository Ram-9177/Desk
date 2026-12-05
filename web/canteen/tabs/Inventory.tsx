// Inventory: raw stock (rice, oil, milk, gas …). Stock in with its cost, use, waste with a reason, and counts that set
// the level; categories; the stock list and history to download; a stock upload with a preview.
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Dialog } from '../../shared/dialog.tsx';
import { Icon, Loading, cx } from '../../shared/desk.tsx';
import { useCanteen, kept } from '../App.tsx';
import { useAct, useLoad } from '../data.ts';
import { ls, rupees } from '../lib/core.ts';
import { TabError } from '../ui.tsx';
import { fq as qty } from './Kitchen.tsx';

interface InvItem {
  id: string;
  name: string;
  unit: string;
  qty: number;
  min_qty: number;
  cost_paise: number;
  value_paise: number;
  category?: string | null;
  category_id?: string | null;
  active: boolean | number;
  low?: boolean;
  out?: boolean;
  used_in?: { name: string; qty: number }[];
}
interface Cat {
  id: string;
  name: string;
  items: number;
}
interface Move {
  kind: string;
  item: string;
  qty: number;
  unit: string;
  before_qty: number;
  after_qty: number;
  note?: string;
  user_name?: string;
  created_at: string;
}
interface Inv {
  items: InvItem[];
  cats?: Cat[];
  units: string[];
  low: number;
  out: number;
  value_paise: number;
  moves: Move[];
}
interface Rep {
  bought_paise: number;
  waste_paise: number;
  rows: { item: string; unit: string; in: number; use: number; waste: number; bought_paise: number }[];
}
const K: Record<string, string> = { in: 'Stock in', use: 'Used', waste: 'Wasted', count: 'Count', return: 'Put back' };
const T: Record<string, [string, string, boolean]> = {
  in: ['Stock in', 'How much came in?', true],
  use: ['Used', 'How much went to the kitchen?', false],
  waste: ['Wasted', 'How much was wasted?', false],
  count: ['Count', 'How much is actually there now? (sets the stock level)', false],
};
type Dlg = { k: 'item'; it?: InvItem } | { k: 'move'; it: InvItem; mv: string } | { k: 'cats' } | { k: 'catdel'; c: Cat } | { k: 'dl' } | { k: 'up' } | null;
type Api = ReturnType<typeof useAct>['api'];

// a download: the file's own name from the server when it gives one
async function dl(api: Api, path: string, name: string) {
  const res = await api<Response>(path, { raw: true });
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
}

export function Inventory() {
  const { head, can } = useCanteen();
  const { api, toast, refresh } = useAct();
  const [rr, setRr] = useState(() => ls.get('canteen-inv-range', 'week'));
  const q = useLoad<{ v: Inv; rep: Rep | null }>('inventory:' + rr, async a => ({
    v: await a<Inv>('/canteen/inventory'),
    rep: can.reports || can.inv_reports ? await a<Rep>(`/canteen/inventory/report?range=${rr}`).catch(() => null) : null,
  }));
  const [find, setFind] = useState(kept.invQ),
    [cat, setCat] = useState(kept.invCat),
    [low, setLow] = useState(kept.invLow),
    [dlg, setDlg] = useState<Dlg>(null);
  const qi = useRef<HTMLInputElement>(null);
  // the search box: read on every input, even one a script sends that does not bubble
  useEffect(() => {
    const el = qi.current;
    if (!el) return;
    const on = () => flushSync(() => setFind((kept.invQ = el.value.trim().toLowerCase())));
    el.addEventListener('input', on);
    return () => el.removeEventListener('input', on);
  }, [q.data]);
  if (q.isLoading && !q.data) return <Loading />;
  if (!q.data)
    return (
      <>
        {head}
        <TabError error={q.error} />
      </>
    );
  const { v, rep } = q.data,
    cats = v.cats || [],
    live = v.items.filter(i => i.active);
  const close = () => {
    setDlg(null);
    void refresh();
  };
  const hit = (i: InvItem) =>
    (!find || (i.name + ' ' + (i.category || '')).toLowerCase().includes(find)) && (!cat || (i.category_id || '') === cat) && (!low || !!i.low);
  const groups = [
    ...cats.map(c => ({ ...c, list: live.filter(i => i.category_id === c.id) })),
    { id: '', name: 'No category', items: 0, list: live.filter(i => !i.category_id || !cats.some(c => c.id === i.category_id)) },
  ].filter(g => g.list.length);
  const shown = live.filter(hit).length;
  const kpis: [string, React.ReactNode][] = [
    ['Stock items', live.length],
    ['Low stock', v.low],
    ['Out of stock', v.out],
    ['Stock value', rupees(v.value_paise)],
    ...(rep
      ? ([
          ['Bought (' + ({ day: 'today', week: '7 days', month: '30 days' } as Record<string, string>)[rr] + ')', rupees(rep.bought_paise)],
          ['Wasted', rupees(rep.waste_paise)],
        ] as [string, string][])
      : []),
  ];
  const row = (i: InvItem) => (
    <div className={cx('cn-inv', i.out ? 'out' : i.low && 'low')} key={i.id} hidden={!hit(i)} data-icat={i.category_id || ''} data-ilow={i.low ? 1 : 0}>
      <div className="cn-invn">
        <b>{i.name}</b>
        <span className="muted small">
          {i.category || 'No category'} · {rupees(i.cost_paise)} / {i.unit} · min {qty(i.min_qty)}
        </span>
        {!!i.used_in?.length && <span className="muted small">Orders take it: {i.used_in.map(u => `${u.name} ${qty(u.qty)} ${i.unit}`).join(', ')}</span>}
      </div>
      <div className="cn-invq">
        <b>{qty(i.qty)}</b> <span>{i.unit}</span>
        {i.out ? <span className="cn-b unpaid">Out</span> : i.low ? <span className="cn-b unpaid">Low</span> : null}
      </div>
      <div className="cn-inva">
        {can.inv_in && (
          <button type="button" className="btn soft" data-mv="in" data-id={i.id} onClick={() => setDlg({ k: 'move', it: i, mv: 'in' })}>
            + In
          </button>
        )}
        {can.inv_use && (
          <>
            <button type="button" className="btn" data-mv="use" data-id={i.id} onClick={() => setDlg({ k: 'move', it: i, mv: 'use' })}>
              − Use
            </button>
            <button type="button" className="btn" data-mv="waste" data-id={i.id} onClick={() => setDlg({ k: 'move', it: i, mv: 'waste' })}>
              Waste
            </button>
          </>
        )}
        {can.inv_count && (
          <button type="button" className="btn" data-mv="count" data-id={i.id} onClick={() => setDlg({ k: 'move', it: i, mv: 'count' })}>
            Count
          </button>
        )}
        {can.inv_items && (
          <button type="button" className="iconbtn" data-ied={i.id} aria-label={`Edit ${i.name}`} onClick={() => setDlg({ k: 'item', it: i })}>
            <Icon name="pencil" size={15} />
          </button>
        )}
      </div>
    </div>
  );
  return (
    <>
      {head}
      <div className="cn-kpis">
        {kpis.map(([l, x]) => (
          <div className="card" key={l}>
            <span className="muted small">{l}</span>
            <b>{x}</b>
          </div>
        ))}
      </div>
      {!!v.low && (
        <div className="card cn-warn" style={{ display: 'block', marginTop: 10 }}>
          <Icon name="alert" size={16} />{' '}
          <b>
            {v.low} item{v.low === 1 ? ' is' : 's are'} at or below the minimum:
          </b>{' '}
          {live
            .filter(i => i.low)
            .map(i => `${i.name} (${qty(i.qty)} ${i.unit})`)
            .join(', ')}
        </div>
      )}
      <p className="row cn-invbtns">
        {can.inv_items && (
          <button className="btn primary" id="invadd" onClick={() => setDlg({ k: 'item' })}>
            <Icon name="plus" size={16} /> Add stock item
          </button>
        )}
        {can.inv_categories && (
          <button className="btn soft" id="invcats" onClick={() => setDlg({ k: 'cats' })}>
            <Icon name="grid" size={16} /> Categories ({cats.length})
          </button>
        )}
        {can.inv_items && (
          <button className="btn soft" id="invup" onClick={() => setDlg({ k: 'up' })}>
            <Icon name="file" size={16} /> Upload stock
          </button>
        )}
        {(can.inv_view || can.inv_items || can.inv_reports || can.reports_csv) && (
          <button className="btn soft" id="invdl" aria-haspopup="dialog" onClick={() => setDlg({ k: 'dl' })}>
            <Icon name="download" size={16} /> Download ▾
          </button>
        )}
      </p>
      <div className="cn-search">
        <Icon name="search" size={18} />
        <input id="invq" ref={qi} type="search" placeholder="Search stock, e.g. rice" aria-label="Search stock" defaultValue={kept.invQ} autoComplete="off" />
      </div>
      <div className="cn-filters">
        <button type="button" className={'tab' + (low ? ' on' : '')} id="invlow" onClick={() => setLow((kept.invLow = !low))}>
          Low / out only
        </button>
        <button type="button" className={'tab' + (cat ? '' : ' on')} data-icf="" onClick={() => setCat((kept.invCat = ''))}>
          All
        </button>
        {cats.map(c => (
          <button key={c.id} type="button" className={'tab' + (cat === c.id ? ' on' : '')} data-icf={c.id} onClick={() => setCat((kept.invCat = c.id))}>
            {c.name} <span className="muted small">{c.items}</span>
          </button>
        ))}
      </div>
      {live.length ? (
        groups.map(g => (
          <details className="card cn-invg" open data-gid={g.id} key={g.id} hidden={!g.list.some(hit)}>
            <summary>
              <b>{g.name}</b>
              <span className="muted small">
                {g.list.length} item{g.list.length === 1 ? '' : 's'}
                {g.list.some(i => i.low) && (
                  <>
                    {' · '}
                    <span className="cn-lowt">{g.list.filter(i => i.low).length} low</span>
                  </>
                )}{' '}
                · {rupees(g.list.reduce((x, i) => x + i.value_paise, 0))}
              </span>
            </summary>
            <div className="cn-invl">{g.list.map(row)}</div>
          </details>
        ))
      ) : (
        <div className="card empty">
          <span className="et">No stock items yet</span>
          <span>Make categories (Grains, Dairy, Vegetables…), then add what the kitchen keeps: rice, oil, milk, gas cylinders…</span>
        </div>
      )}
      <p className="muted small" id="invnone" hidden={!!shown || !live.length}>
        Nothing matches.
      </p>
      {rep && (
        <div className="card">
          <div className="cn-ch">
            <b>Bought, used and wasted</b>
            <div className="tabs" style={{ padding: 0 }}>
              {[
                ['day', 'Today'],
                ['week', '7 days'],
                ['month', '30 days'],
              ].map(([k, l]) => (
                <button key={k} className={'tab' + (rr === k ? ' on' : '')} data-ir={k} onClick={() => (ls.set('canteen-inv-range', k), setRr(k))}>
                  {l}
                </button>
              ))}
            </div>
          </div>
          <table className="cn-itab">
            <thead>
              <tr>
                <th>Item</th>
                <th>In</th>
                <th>Used</th>
                <th>Wasted</th>
                <th>Bought</th>
              </tr>
            </thead>
            <tbody>
              {rep.rows.length ? (
                rep.rows.map((r, k) => (
                  <tr key={k}>
                    <td>{r.item}</td>
                    <td>
                      {qty(r.in)} {r.unit}
                    </td>
                    <td>{qty(r.use)}</td>
                    <td>{qty(r.waste)}</td>
                    <td>{rupees(r.bought_paise)}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={5} className="muted">
                    No stock changes in this period.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <details className="card">
        <summary>
          <b>Recent changes</b> · {v.moves.length}
        </summary>
        {v.moves.length ? (
          v.moves.map((m, k) => (
            <div className="cn-item" key={k}>
              <span>
                <b>{K[m.kind]}</b> {m.item}: {m.kind === 'count' ? (m.qty >= 0 ? '+' : '') : m.kind === 'in' || m.kind === 'return' ? '+' : '−'}
                {qty(Math.abs(m.qty))} {m.unit}{' '}
                <span className="muted small">
                  ({qty(m.before_qty)} → {qty(m.after_qty)}){m.note ? ' · ' + m.note : ''}
                </span>
              </span>
              <span className="muted small">
                {m.user_name || ''} ·{' '}
                {new Date(m.created_at).toLocaleString('en-IN', {
                  timeZone: 'Asia/Kolkata',
                  day: '2-digit',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            </div>
          ))
        ) : (
          <p className="muted small">No changes yet.</p>
        )}
      </details>
      {v.items.some(i => !i.active) && (
        <details className="card">
          <summary>
            <b>Removed items</b>
          </summary>
          {v.items
            .filter(i => !i.active)
            .map(i => (
              <div className="cn-item" key={i.id}>
                <span>{i.name}</span>
                {can.inv_items && (
                  <button
                    className="btn soft"
                    data-iback={i.id}
                    onClick={async () => {
                      try {
                        await api('/canteen/inventory/' + i.id, { method: 'PATCH', body: { active: true } });
                      } catch (e) {
                        toast((e as Error).message);
                      }
                      void refresh();
                    }}
                  >
                    Put back
                  </button>
                )}
              </div>
            ))}
        </details>
      )}
      {dlg?.k === 'item' && <ItemDialog it={dlg.it} v={v} onClose={close} />}
      {dlg?.k === 'move' && <MoveDialog it={dlg.it} mv={dlg.mv} onClose={close} />}
      {dlg?.k === 'cats' && <CatsDialog cats={cats} onClose={close} onDelete={c => setDlg({ k: 'catdel', c })} />}
      {dlg?.k === 'catdel' && (
        <CatDelDialog
          c={dlg.c}
          others={cats.filter(x => x.id !== dlg.c.id)}
          onClose={() => setDlg(null)}
          onDone={() => {
            void refresh();
            setDlg({ k: 'cats' });
          }}
        />
      )}
      {dlg?.k === 'dl' && <DownloadDialog units={v.units} onClose={() => setDlg(null)} />}
      {dlg?.k === 'up' && <UploadDialog onClose={close} />}
    </>
  );
}
// a new stock item, or one to edit (and remove)
function ItemDialog({ it, v, onClose }: { it?: InvItem; v: Inv; onClose: () => void }) {
  const { api, toast } = useAct();
  const [err, setErr] = useState(''),
    [newCat, setNewCat] = useState(false);
  return (
    <Dialog
      onClose={onClose}
      ok="Save"
      error={err}
      onSubmit={async f => {
        const e = f.elements as unknown as Record<string, HTMLInputElement>;
        try {
          const catBody =
            e.category_id.value === '__new'
              ? {
                  category:
                    e.newcat.value.trim() ||
                    (() => {
                      throw new Error('Type the new category name');
                    })(),
                }
              : { category_id: e.category_id.value };
          if (it)
            await api('/canteen/inventory/' + it.id, {
              method: 'PATCH',
              body: { name: e.name.value, unit: e.unit.value, ...catBody, min_qty: e.min_qty.value, cost: e.cost.value },
            });
          else
            await api('/canteen/inventory', {
              method: 'POST',
              body: { name: e.name.value, unit: e.unit.value, ...catBody, qty: e.qty.value, min_qty: e.min_qty.value, cost: e.cost.value },
            });
          toast(it ? 'Saved' : 'Stock item added');
          (f.closest('dialog') as HTMLDialogElement).close();
        } catch (er) {
          setErr((er as Error).message);
        }
      }}
    >
      <h3>{it ? 'Edit stock item' : 'New stock item'}</h3>
      <label>Name</label>
      <input name="name" required maxLength={80} defaultValue={it?.name || ''} placeholder="e.g. Rice (sona masoori)" />
      <div className="cn-hgrid2">
        <div>
          <label>Unit</label>
          <select name="unit" defaultValue={it?.unit || 'kg'}>
            {v.units.map(u => (
              <option key={u}>{u}</option>
            ))}
          </select>
        </div>
        <div>
          <label>Category</label>
          <select name="category_id" defaultValue={it ? it.category_id || '' : kept.invCat || ''} onChange={e => setNewCat(e.target.value === '__new')}>
            <option value="">No category</option>
            {(v.cats || []).map(c => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
            <option value="__new">＋ New category…</option>
          </select>
          <input
            name="newcat"
            maxLength={40}
            placeholder="New category name"
            hidden={!newCat}
            style={{ marginTop: 6 }}
            ref={el => void (newCat && el?.focus())}
          />
        </div>
      </div>
      <div className="cn-hgrid2">
        {!it && (
          <div>
            <label>Stock now</label>
            <input name="qty" inputMode="decimal" defaultValue="0" />
          </div>
        )}
        <div>
          <label>Minimum level (alert)</label>
          <input name="min_qty" inputMode="decimal" defaultValue={it?.min_qty ?? 0} />
        </div>
        <div>
          <label>Cost per unit (₹)</label>
          <input name="cost" inputMode="decimal" defaultValue={it?.cost_paise != null ? it.cost_paise / 100 : ''} />
        </div>
      </div>
      {it && (
        <p>
          <button
            type="button"
            className="btn danger"
            id="invdel"
            onClick={async e => {
              if (!confirm(`Remove ${it.name} from the inventory? Its history stays.`)) return;
              const d = e.currentTarget.closest('dialog') as HTMLDialogElement;
              try {
                await api('/canteen/inventory/' + it.id, { method: 'DELETE' });
                d.close();
              } catch (er) {
                toast((er as Error).message);
              }
            }}
          >
            Remove from the inventory
          </button>
        </p>
      )}
    </Dialog>
  );
}
function MoveDialog({ it, mv, onClose }: { it: InvItem; mv: string; onClose: () => void }) {
  const { api, toast } = useAct();
  const [err, setErr] = useState(''),
    [t, ask, money] = T[mv];
  return (
    <Dialog
      onClose={onClose}
      ok="Save"
      error={err}
      onSubmit={async f => {
        const e = f.elements as unknown as Record<string, HTMLInputElement>;
        try {
          const r = await api<{ qty: number; unit: string; low?: boolean }>(`/canteen/inventory/${it.id}/move`, {
            method: 'POST',
            body: { kind: mv, qty: e.qty.value, cost: e.cost?.value, note: e.note.value },
          });
          toast(`${it.name}: ${qty(r.qty)} ${r.unit} in stock${r.low ? ' · low' : ''}`);
          (f.closest('dialog') as HTMLDialogElement).close();
        } catch (er) {
          setErr((er as Error).message);
        }
      }}
    >
      <h3>
        {t} · {it.name}
      </h3>
      <p className="muted small">
        In stock:{' '}
        <b>
          {qty(it.qty)} {it.unit}
        </b>
      </p>
      <label>
        {ask} ({it.unit})
      </label>
      <input name="qty" inputMode="decimal" required autoFocus />
      {money && (
        <>
          <label>
            Total cost (₹) <span className="muted small">(optional: sets the cost per unit)</span>
          </label>
          <input name="cost" inputMode="decimal" />
        </>
      )}
      <label>Note {mv === 'waste' ? '(why)' : <span className="muted small">(optional)</span>}</label>
      <input
        name="note"
        maxLength={200}
        required={mv === 'waste'}
        placeholder={mv === 'in' ? 'e.g. supplier, bill no.' : mv === 'waste' ? 'e.g. spoiled, spilt' : ''}
      />
    </Dialog>
  );
}
// categories: add, rename, move up / down, delete (items move to another category or to none)
function CatsDialog({ cats, onClose, onDelete }: { cats: Cat[]; onClose: () => void; onDelete: (c: Cat) => void }) {
  const { api, toast, refresh } = useAct();
  const [err, setErr] = useState('');
  const nw = useRef<HTMLInputElement>(null);
  const go = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      if (ok) toast(ok);
      await refresh();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const add = () => {
    const n = nw.current!.value.trim();
    if (!n) return toast('Type a name');
    void go(() => api('/canteen/inventory/categories', { method: 'POST', body: { name: n } }), `${n} added`).then(() => (nw.current!.value = ''));
  };
  return (
    <Dialog
      onClose={onClose}
      ok="Save"
      error={err}
      onSubmit={async f => {
        // Save: apply every rename typed above, then show the new names
        try {
          for (const r of f.querySelectorAll<HTMLElement>('[data-cid]')) {
            const c = cats.find(x => x.id === r.dataset.cid)!,
              n = r.querySelector<HTMLInputElement>('[data-cname]')!.value.trim();
            if (n && n !== c.name) await api('/canteen/inventory/categories/' + c.id, { method: 'PATCH', body: { name: n } });
          }
          toast('Categories saved');
          (f.closest('dialog') as HTMLDialogElement).close();
        } catch (e) {
          setErr((e as Error).message);
        }
      }}
    >
      <h3>Inventory categories</h3>
      <p className="muted small">Group the stock the way the store is kept. Renaming changes it on every item.</p>
      <div className="cn-icl">
        {cats.length ? (
          cats.map((c, k) => (
            <div className="cn-icr" data-cid={c.id} key={c.id}>
              <input defaultValue={c.name} maxLength={40} aria-label="Category name" data-cname />
              <span className="muted small">
                {c.items} item{c.items === 1 ? '' : 's'}
              </span>
              <button
                type="button"
                className="iconbtn"
                data-cup
                disabled={!k}
                aria-label="Move up"
                onClick={() => void go(() => api('/canteen/inventory/categories/' + c.id, { method: 'PATCH', body: { move: 'up' } }))}
              >
                ▲
              </button>
              <button
                type="button"
                className="iconbtn"
                data-cdown
                disabled={k === cats.length - 1}
                aria-label="Move down"
                onClick={() => void go(() => api('/canteen/inventory/categories/' + c.id, { method: 'PATCH', body: { move: 'down' } }))}
              >
                ▼
              </button>
              <button
                type="button"
                className="iconbtn"
                data-cdel
                aria-label={`Delete ${c.name}`}
                onClick={() => {
                  if (c.items) return onDelete(c);
                  if (confirm(`Delete the category ${c.name}?`))
                    void go(() => api('/canteen/inventory/categories/' + c.id, { method: 'DELETE', body: {} }), 'Category deleted');
                }}
              >
                <Icon name="x" size={15} />
              </button>
            </div>
          ))
        ) : (
          <p className="muted small">No categories yet.</p>
        )}
      </div>
      <div className="tagadd">
        <input
          id="cnew"
          ref={nw}
          maxLength={40}
          placeholder="New category, e.g. Vegetables"
          aria-label="New category"
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        <button type="button" className="btn soft" id="caddb" onClick={add}>
          <Icon name="plus" size={16} /> Add
        </button>
      </div>
    </Dialog>
  );
}
function CatDelDialog({ c, others, onClose, onDone }: { c: Cat; others: Cat[]; onClose: () => void; onDone: () => void }) {
  const { api, toast } = useAct();
  const [err, setErr] = useState('');
  return (
    <Dialog
      onClose={onClose}
      ok="Delete"
      error={err}
      onSubmit={async f => {
        try {
          const r = await api<{ moved: number; to?: string }>('/canteen/inventory/categories/' + c.id, {
            method: 'DELETE',
            body: { move_to: (f.elements as unknown as Record<string, HTMLSelectElement>).to.value },
          });
          toast(`${c.name} deleted · ${r.moved} moved to ${r.to || 'No category'}`);
          onDone();
        } catch (e) {
          setErr((e as Error).message);
        }
      }}
    >
      <h3>Delete {c.name}</h3>
      <p>
        {c.items} stock item{c.items === 1 ? ' is' : 's are'} in it. Move {c.items === 1 ? 'it' : 'them'} to:
      </p>
      <select name="to">
        <option value="">No category</option>
        {others.map(x => (
          <option key={x.id} value={x.id}>
            {x.name}
          </option>
        ))}
      </select>
    </Dialog>
  );
}
// downloads: the stock list and the history (CSV), the template with dropdowns (Excel) and the sample (CSV)
function DownloadDialog({ units, onClose }: { units: string[]; onClose: () => void }) {
  const { can } = useCanteen();
  const { api } = useAct();
  const [err, setErr] = useState(''),
    [busy, setBusy] = useState('');
  const from = useRef<HTMLInputElement>(null),
    to = useRef<HTMLInputElement>(null);
  const hist = can.inv_reports || can.reports_csv,
    stock = can.inv_view || can.inv_reports || can.reports_csv,
    ref = can.inv_items || can.inv_view;
  const get = async (k: string) => {
    setErr('');
    setBusy(k);
    const qs = new URLSearchParams(Object.entries({ from: from.current?.value || '', to: to.current?.value || '' }).filter(([, x]) => x)).toString();
    try {
      await (
        {
          stock: () => dl(api, '/canteen/inventory-stock.csv', 'canteen-inventory-stock.csv'),
          history: () => dl(api, '/canteen/inventory.csv' + (qs ? '?' + qs : ''), 'canteen-inventory-history.csv'),
          template: () => dl(api, '/canteen/inventory-template.xlsx', 'canteen-inventory-template.xlsx'),
          sample: () => dl(api, '/canteen/inventory-sample.csv', 'canteen-inventory-sample.csv'),
        } as Record<string, () => Promise<void>>
      )[k]();
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy('');
  };
  const B = ({ k, children }: { k: string; children: React.ReactNode }) => (
    <button type="button" className="btn soft" data-ivdl={k} disabled={busy === k} onClick={() => void get(k)}>
      <Icon name="download" size={15} /> {children}
    </button>
  );
  return (
    <Dialog onClose={onClose} ok="Done" error={err} onSubmit={async f => (f.closest('dialog') as HTMLDialogElement).close()}>
      <h3>Download</h3>
      <div className="iv-dl">
        {stock && (
          <>
            <B k="stock">Stock list (CSV)</B>
            <p className="muted small">Every item now: stock, minimum, cost, value and status (OK, Low, Out). Edit it and upload it back.</p>
          </>
        )}
        {hist && (
          <>
            <B k="history">History (CSV)</B>
            <div className="cn-hgrid2 iv-dates">
              <div>
                <label>From</label>
                <input type="date" name="from" ref={from} />
              </div>
              <div>
                <label>To</label>
                <input type="date" name="to" ref={to} />
              </div>
            </div>
            <p className="muted small">Every stock change, oldest first, in campus time. Leave the dates empty for all time.</p>
          </>
        )}
        {ref && (
          <>
            <B k="template">Template with dropdowns (Excel)</B>
            <p className="muted small">The upload's columns with dummy rows, and lists to pick the unit and category from.</p>
            <B k="sample">Sample (CSV)</B>
            <p className="muted small">The same columns and dummy rows. A CSV can't hold dropdowns: type a unit from the list ({units.join(', ')}).</p>
          </>
        )}
      </div>
    </Dialog>
  );
}
interface Preview {
  total: number;
  added: number;
  updated: number;
  unchanged: number;
  refused: number;
  categories_created: string[];
  rows: { row: number; item?: string; action: string; reason: string }[];
}
const AL: Record<string, string> = { add: 'Add', update: 'Update', unchanged: 'No change', refused: 'Refused' };
// Upload stock: choose a .csv or .xlsx → preview (row, item, what happens, why) → Import (all in one go, checked again)
function UploadDialog({ onClose }: { onClose: () => void }) {
  const { api, toast } = useAct();
  const [file, setFile] = useState<{ fl: File; data: string } | null>(null),
    [prev, setPrev] = useState<Preview | null>(null),
    [err, setErr] = useState(''),
    [busy, setBusy] = useState('');
  const preview = async (fl: File, data0?: string) => {
    if (/\.xls$/i.test(fl.name)) throw new Error('This is an old Excel file (.xls). Save it as .xlsx or .csv and upload that');
    if (fl.size > 5 * 1024 * 1024) throw new Error('The file is bigger than 5 MB: a stock list file is usually a few KB');
    const data =
      data0 ||
      (await new Promise<string>((ok, no) => {
        const r = new FileReader();
        r.onload = () => ok(r.result as string);
        r.onerror = () => no(new Error('Could not open the file'));
        r.readAsDataURL(fl);
      }));
    setFile({ fl, data });
    setPrev(await api<Preview>('/canteen/inventory/upload/preview', { method: 'POST', body: { name: fl.name, data } }));
  };
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setErr('');
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    }
    setBusy('');
  };
  const p = prev,
    n = p ? p.added + p.updated : 0;
  return (
    <Dialog
      onClose={onClose}
      className="mu"
      ok={busy || (p ? (n ? `Import ${n}` : 'Nothing to import') : 'Preview')}
      okDisabled={!!busy || !file || (!!p && !n)}
      error={err}
      onSubmit={async f =>
        run('Importing…', async () => {
          if (!p) return preview(file!.fl, file!.data);
          try {
            const r = await api<{ added: number; updated: number; refused: number }>('/canteen/inventory/upload/import', {
              method: 'POST',
              body: { name: file!.fl.name, data: file!.data, expect: { added: p.added, updated: p.updated, unchanged: p.unchanged, refused: p.refused } },
            });
            (f.closest('dialog') as HTMLDialogElement).close();
            toast(`Added ${r.added}, updated ${r.updated}${r.refused ? `, refused ${r.refused}` : ''}`);
          } catch (e) {
            if (/changed since the preview|just changed/.test((e as Error).message)) {
              await preview(file!.fl, file!.data);
            }
            throw e;
          }
        })
      }
    >
      <h3>Upload stock</h3>
      <div id="iu">
        {!p ? (
          <>
            <p className="muted small">
              A .csv or .xlsx with the columns <b>Category, Item, Unit, Stock now, Minimum level, Cost per unit (₹)</b> in the first row, one item per row. You
              see what will change before anything is saved.
            </p>
            <label className="mu-file">
              <Icon name="file" size={22} />
              <b>Choose a .csv or .xlsx file</b>
              <span className="muted small">Up to 500 rows, 5 MB</span>
              <input
                type="file"
                accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                onChange={e => {
                  const fl = e.target.files?.[0];
                  if (fl) void run('Checking…', () => preview(fl));
                }}
              />
            </label>
            <div className="mu-dl">
              <span className="muted small">
                <b>Start from a file:</b> the Excel template has dropdowns for the unit and category; a CSV can't hold dropdowns.
              </span>
              <button
                type="button"
                className="btn soft"
                data-iudl="template"
                onClick={() => dl(api, '/canteen/inventory-template.xlsx', 'canteen-inventory-template.xlsx').catch(e => setErr((e as Error).message))}
              >
                <Icon name="download" size={15} /> Template with dropdowns (Excel)
              </button>
              <button
                type="button"
                className="btn soft"
                data-iudl="sample"
                onClick={() => dl(api, '/canteen/inventory-sample.csv', 'canteen-inventory-sample.csv').catch(e => setErr((e as Error).message))}
              >
                <Icon name="download" size={15} /> Sample (CSV)
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="muted small">
              <b>{file!.fl.name}</b> · {p.total} row{p.total === 1 ? '' : 's'}
            </p>
            <div className="mu-sum">
              {(
                [
                  [p.added, 'to add'],
                  [p.updated, 'to update'],
                  [p.unchanged, 'no change'],
                  [p.refused, 'refused'],
                ] as [number, string][]
              ).map(([c, l], i) => (
                <div key={l} className={i === 3 && c ? 'bad' : ''}>
                  <b>{c}</b> {l}
                </div>
              ))}
            </div>
            {!!p.categories_created.length && (
              <p className="mu-note small">
                <b>New categor{p.categories_created.length === 1 ? 'y' : 'ies'}:</b> {p.categories_created.join(', ')}
              </p>
            )}
            <div className="iu-wrap">
              <table className="iu-tab">
                <thead>
                  <tr>
                    <th>Row</th>
                    <th>Item</th>
                    <th>Action</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {p.rows.map((r, k) => (
                    <tr key={k} className={`iu-${r.action}`}>
                      <td>{r.row}</td>
                      <td>{r.item || '—'}</td>
                      <td>
                        <span className="iu-a">{AL[r.action]}</span>
                      </td>
                      <td>{r.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted small">
              A name already in the inventory (any capitals or spacing) updates that item; a different Stock now is saved as a count noted “Upload”. New names
              are added with their stock as the opening count. Refused rows are not saved. Nothing is saved until you press Import.
            </p>
            <p>
              <button
                type="button"
                className="btn soft"
                id="iuother"
                onClick={() => {
                  setPrev(null);
                  setFile(null);
                }}
              >
                Choose another file
              </button>
            </p>
          </>
        )}
      </div>
    </Dialog>
  );
}
