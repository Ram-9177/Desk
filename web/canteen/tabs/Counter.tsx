// Counter (POS): a customer at the counter (takeaway / dine in, no address) or a delivery (name, phone and address).
// Tap items, take cash (change shown) or UPI, charge: the order is paid, goes straight to the kitchen as a KOT, and the
// bill prints.
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { itemEmoji } from '../../../public/shared.js';
import { Icon, Loading, cx } from '../../shared/desk.tsx';
import { useCanteen, kept } from '../App.tsx';
import { useAct, useLoad } from '../data.ts';
import { na, pic, rupees } from '../lib/core.ts';
import { sendPrint, type Order, type PrintCfg } from '../lib/print.ts';
import { ComboLine, Price, StockDialog, TabError, TimeMenuLine, VegDot, type Priced, type TimeNow } from '../ui.tsx';

interface Item extends Priced {
  id: string;
  name: string;
  description?: string;
  is_veg: boolean | number;
  is_combo?: boolean | number;
  sold_out?: boolean | number;
  available?: number;
  img?: string | null;
  show_photo?: number;
  emoji?: string;
  parts?: { qty: number; name: string }[];
  saves_paise?: number;
  cat: string;
  catName?: string;
}
interface Pos {
  name: string;
  open: boolean;
  categories: { id: string; name: string; items: Item[] }[];
  uncategorised: Item[];
  delivery_fee_paise?: number;
  blocks?: string[];
  floors?: string[];
  upi_id: string;
  print: PrintCfg;
  menus_now?: TimeNow['now'];
}
interface Shift {
  orders: number;
  cash_paise: number;
  upi_paise: number;
  refunds_paise: number;
}
interface Tbl {
  id: string;
  name: string;
  seats: number;
  status: string;
  active: boolean | number;
}
interface CounterData {
  p: Pos;
  sh: Shift;
  tbl: Tbl[];
}
type ApiErr = Error & { code?: string };
type F = HTMLFormElement & Record<string, HTMLInputElement & RadioNodeList>;

export function Counter() {
  const { head, acc, can, setPrint, upiCheck } = useCanteen();
  const { api, toast, refresh } = useAct();
  const q = useLoad<CounterData>('counter', async a => ({
    p: await a<Pos>('/canteen/pos'),
    sh: await a<Shift>('/canteen/shift'),
    tbl: (await a<{ tables: Tbl[] }>('/canteen/tables').catch(() => ({ tables: [] as Tbl[] }))).tables.filter(t => t.active),
  }));
  const [cart, setCart] = useState<Record<string, number>>(kept.posCart),
    [cat, setCat] = useState(kept.posCat),
    [find, setFind] = useState(''),
    [fv, setFv] = useState({ svc: 'takeaway', pm: 'cash', tendered: '' }),
    [err, setErr] = useState(''),
    [busy, setBusy] = useState(false),
    [stock, setStock] = useState(false),
    [, setLast] = useState(kept.posLast);
  const fr = useRef<F>(null),
    upiRef = useRef('');
  useEffect(() => {
    if (q.data) setPrint(q.data.p.print, q.data.p.name);
  }, [q.data, setPrint]);
  // the cart keeps only items still on sale
  const list: Item[] = q.data
    ? [
        ...q.data.p.categories.flatMap(c => c.items.map(i => ({ ...i, cat: c.id, catName: c.name }))),
        ...q.data.p.uncategorised.map(i => ({ ...i, cat: 'none' })),
      ]
    : [];
  const by = new Map(list.map(i => [i.id, i]));
  const live = Object.fromEntries(Object.entries(cart).filter(([k]) => by.has(k) && !by.get(k)!.sold_out && !na(by.get(k))));
  kept.posCart = live;
  if (q.isLoading) return <Loading />;
  if (!q.data)
    return (
      <>
        {head}
        <TabError error={q.error} />
      </>
    );
  const { p, sh, tbl } = q.data;
  const cats = [
    ...p.categories.map(c => ({ id: c.id, name: c.name, n: c.items.length })),
    ...(p.uncategorised.length ? [{ id: 'none', name: 'Other', n: p.uncategorised.length }] : []),
  ];
  const catNow = cat !== 'all' && !cats.some(c => c.id === cat) ? 'all' : cat;
  const n = Object.values(live).reduce((s, x) => s + x, 0),
    del = fv.svc === 'delivery',
    cash = fv.pm === 'cash',
    fee = del ? p.delivery_fee_paise || 0 : 0,
    t = Object.entries(live).reduce((s, [k, x]) => s + by.get(k)!.price_now * x, 0) + (n ? fee : 0);
  // read the form again (a typed amount, the service, cash or UPI), at once so the change shows straight away
  const read = () => {
    const f = fr.current;
    if (f) flushSync(() => setFv({ svc: f.svc.value, pm: f.pm.value, tendered: f.tendered.value }));
  };
  const add = (k: string, d: number) =>
    flushSync(() =>
      setCart(c => {
        const x = { ...c, [k]: Math.max(0, Math.min(99, (c[k] || 0) + d)) };
        if (!x[k]) delete x[k];
        return x;
      }),
    );
  const notes = [...new Set([t, Math.ceil(t / 5000) * 5000, Math.ceil(t / 10000) * 10000, Math.ceil(t / 50000) * 50000])]
    .filter(x => x >= t && x > 0)
    .slice(0, 4);
  const got = fv.tendered === '' ? t : Math.round(Number(fv.tendered) * 100);
  const v = find.trim().toLowerCase(),
    shown = list.filter(i => (v ? i.name.toLowerCase().includes(v) || (i.description || '').toLowerCase().includes(v) : catNow === 'all' || i.cat === catNow));
  const tile = (i: Item) => {
    const off = !!i.sold_out || na(i),
      qn = live[i.id] || 0;
    return (
      <button
        key={i.id}
        type="button"
        className={cx('cn-pb', off && 'off', i.is_veg ? 'v' : 'nv', !!qn && 'in')}
        data-add={i.id}
        disabled={off}
        aria-label={`Add ${i.name}, ${rupees(i.price_now)}${na(i) ? ', unavailable' : i.sold_out ? ', sold out' : ''}`}
        onClick={() => add(i.id, 1)}
      >
        <span className="cn-pbm">
          {pic(i) && <img src={i.img!} alt="" loading="lazy" onError={e => e.currentTarget.remove()} />}
          <span className="cn-pbl" aria-hidden="true">
            {itemEmoji(i, i.catName)}
          </span>
          <VegDot v={i.is_veg} />
          <span className="cn-pbq">{qn ? '×' + qn : ''}</span>
          {na(i) ? <span className="cn-pbso">Unavailable</span> : i.sold_out ? <span className="cn-pbso">Sold out</span> : null}
          {i.deal && (
            <span className="cn-pbdeal">
              {i.deal.kind === 'flash' ? '⚡' : i.deal.kind === 'eod' ? '🌙' : ''} −{i.deal.pct}%
            </span>
          )}
        </span>
        <span className="cn-pbt">
          <b>{i.name}</b>
          {!!i.is_combo && (
            <span className="cn-pbparts">
              <ComboLine it={i} />
            </span>
          )}
          <span className="cn-pbp">
            <span>
              <Price it={i} />
            </span>
            {!off && <i aria-hidden="true">+</i>}
          </span>
        </span>
      </button>
    );
  };
  const sec = (title: string, cls: string, items: Item[]) =>
    items.length ? (
      <section className="cn-pss" key={cls}>
        <h3 className={cls}>
          <span className="cn-pssl">
            <VegDot v={cls === 'v'} /> {title}
            <b>{items.length}</b>
          </span>
        </h3>
        <div className="cn-posg">{items.map(tile)}</div>
      </section>
    ) : null;
  const veg = shown.filter(i => i.is_veg),
    nonveg = shown.filter(i => !i.is_veg);
  const submit = async () => {
    const f = fr.current!;
    if (busy) return;
    let join = false;
    if (tbl.length && f.svc.value === 'dine_in') {
      const pick = f.querySelector<HTMLInputElement>('[name=table_id]:checked');
      if (!pick) return setErr('Pick a table for this dine-in order');
      if (pick.dataset.busy) {
        if (!confirm(`Table ${pick.closest('label')!.querySelector('b')!.textContent} is occupied. Add this order to the same party's bill?`)) return;
        join = true;
      }
    }
    setBusy(true);
    setErr('');
    let force = false;
    const sell = (frc: boolean, dry?: boolean) =>
      api<Order & { token: string; change_paise?: number }>('/canteen/pos', {
        method: 'POST',
        body: {
          items: Object.entries(live).map(([id, qty]) => ({ id, qty })),
          pay_mode: f.pm.value,
          tendered: f.tendered.value,
          upi_ref: f.pm.value === 'upi' ? upiRef.current : '',
          expect_paise: t,
          name: del ? f.d_name.value : (f.elements.namedItem('name') as HTMLInputElement).value,
          phone: del ? f.d_phone.value : '',
          note: f.note.value,
          service: f.svc.value,
          table_no: f.table_no?.value || '',
          ...(tbl.length && f.svc.value === 'dine_in' ? { table_id: f.table_id?.value || '', join_table: join } : {}),
          addr: del
            ? {
                block: f.a_block.value.trim(),
                floor: f.a_floor.value,
                room: f.a_room.value.trim(),
                landmark: f.a_landmark.value.trim(),
                other: !p.blocks?.length,
              }
            : undefined,
          force_stock: frc,
          dry,
        },
      });
    const fail = (er: ApiErr) => {
      setBusy(false);
      setErr(er.message);
      if (er.code === 'PRICE_CHANGED') void refresh(); // the cart stays; the new prices show
    };
    if (f.pm.value === 'upi') {
      // menu, prices and stock checked before the customer pays; then the money; then the bill
      try {
        await sell(false, true).catch(async (er: ApiErr) => {
          if (er.code === 'LOW_STOCK' && confirm(er.message)) {
            force = true;
            return sell(true, true);
          }
          throw er;
        });
      } catch (er) {
        return fail(er as ApiErr);
      }
      const ok = await upiCheck(t, p.upi_id);
      if (!ok) return setBusy(false);
      upiRef.current = ok.ref;
    }
    try {
      const o = await sell(force).catch((er: ApiErr) => {
        if (er.code === 'LOW_STOCK' && confirm(er.message)) return sell(true);
        throw er;
      });
      kept.posLast = o;
      setLast(o);
      setCart({});
      kept.posCart = {};
      upiRef.current = '';
      toast(`Paid · token ${o.token} sent to the kitchen${o.change_paise ? ` · give change ${rupees(o.change_paise)}` : ''}`, 6000);
      if (p.print.auto_bill && can.print_bill) await sendPrint(api, toast, 'bill', o, p.name, p.print);
      if (p.print.kot_to !== 'none' && (can.print_bill || can.kitchen)) await sendPrint(api, toast, 'kot', o, p.name, p.print);
      f.reset();
      setFv({ svc: 'takeaway', pm: 'cash', tendered: '' });
      setBusy(false);
      void refresh();
    } catch (er) {
      fail(er as ApiErr);
    }
  };
  const last = kept.posLast as (Order & { token: string }) | null;
  return (
    <>
      {head}
      {!!p.menus_now?.length && <TimeMenuLine t={{ now: p.menus_now }} />}
      {!p.open && (
        <div className="card cn-warn" style={{ margin: '8px 0' }}>
          <Icon name="alert" size={16} /> The canteen is closed.
          {can.openclose ? (
            <>
              {' '}
              <button
                type="button"
                className="btn soft"
                id="posopen"
                style={{ marginLeft: 'auto' }}
                onClick={async () => {
                  try {
                    await api('/canteen/open', { method: 'POST' });
                    toast('Canteen open for today');
                  } catch (e) {
                    toast((e as Error).message);
                  }
                  void refresh();
                }}
              >
                Open for the day
              </button>
            </>
          ) : (
            ' Ask the manager to open it.'
          )}
        </div>
      )}
      <div className="cn-pos3">
        <nav className="cn-poscats" aria-label="Categories">
          {[{ id: 'all', name: 'All items', n: list.length }, ...cats].map(c => (
            <button
              key={c.id}
              type="button"
              className={catNow === c.id ? 'on' : ''}
              data-cat={c.id}
              onClick={() =>
                flushSync(() => {
                  kept.posCat = c.id;
                  setCat(c.id);
                  setFind('');
                })
              }
            >
              <span>{c.name}</span>
              <b>{c.n}</b>
            </button>
          ))}
        </nav>
        <div className="cn-posm">
          <div className="cn-search">
            <Icon name="search" size={18} />
            <input
              id="posq"
              type="search"
              placeholder="Find an item"
              aria-label="Find an item"
              autoComplete="off"
              value={find}
              onChange={e => setFind(e.target.value)}
            />
          </div>
          <div id="posgrid">
            {!list.length ? (
              <div className="card empty">
                <span className="et">No items on the menu yet</span>
                <span>
                  {acc.manage ? (
                    <>
                      Add categories and items with prices on the <b>Menu</b> tab.
                    </>
                  ) : (
                    'Ask the canteen manager to add items on the Menu tab.'
                  )}
                </span>
              </div>
            ) : (
              <>
                {v && <p className="muted small">Results for “{v}” in all categories</p>}
                {veg.length || nonveg.length ? (
                  <>
                    {sec('Veg', 'v', veg)}
                    {sec('Non-veg', 'nv', nonveg)}
                  </>
                ) : (
                  <p className="muted">Nothing matches.</p>
                )}
              </>
            )}
          </div>
        </div>
        <form
          className="card cn-posb"
          id="posf"
          ref={fr}
          onInput={read}
          onChange={read}
          onSubmit={e => {
            e.preventDefault();
            void submit();
          }}
        >
          <b>Bill</b>
          <div className="cn-opts">
            {[
              ['takeaway', 'Takeaway'],
              ['dine_in', 'Dine in'],
              ['delivery', 'Delivery'],
            ].map(([val, l], k) => (
              <label className="cn-opt" key={val}>
                <input type="radio" name="svc" value={val} defaultChecked={!k} />
                <span>
                  <b>{l}</b>
                </span>
              </label>
            ))}
          </div>
          <div id="postab" hidden={fv.svc !== 'dine_in'}>
            {tbl.length ? (
              <>
                <label>Table</label>
                <div className="cn-tpick" role="radiogroup" aria-label="Table">
                  {tbl.map(x => (
                    <label className={`cn-tchip ${x.status}`} key={x.id}>
                      <input type="radio" name="table_id" value={x.id} data-busy={x.status === 'occupied' ? 1 : ''} />
                      <span>
                        <b>{x.name}</b>
                        <small>{x.status === 'occupied' ? 'Occupied' : x.seats + ' seats'}</small>
                      </span>
                    </label>
                  ))}
                </div>
                <input type="hidden" name="table_no" value="" />
              </>
            ) : (
              <>
                <label>
                  Table no. <span className="muted small">(optional)</span>
                </label>
                <input name="table_no" maxLength={10} inputMode="numeric" autoComplete="off" />
              </>
            )}
          </div>
          <div id="posdel" className="cn-addr" hidden={!del}>
            <b>Deliver to</b>
            <span className="muted small" style={{ display: 'block' }}>
              Walk-in orders need no address; deliveries do.
            </span>
            <div className="cn-hgrid2">
              <div>
                <label>Customer name</label>
                <input name="d_name" maxLength={80} autoComplete="off" required={del} />
              </div>
              <div>
                <label>Phone</label>
                <input name="d_phone" type="tel" maxLength={20} autoComplete="off" required={del} />
              </div>
            </div>
            <label>Block / building</label>
            {p.blocks?.length ? (
              <select name="a_block" required={del}>
                <option value="">Pick the block</option>
                {p.blocks.map(x => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            ) : (
              <input name="a_block" maxLength={60} placeholder="e.g. Boys hostel B, Main block" required={del} />
            )}
            <div className="cn-hgrid2">
              <div>
                <label>Floor</label>
                <select name="a_floor">
                  <option value="">—</option>
                  {(p.floors || []).map(x => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </div>
              <div>
                <label>Room / class no.</label>
                <input name="a_room" maxLength={40} placeholder="e.g. 214" autoComplete="off" required={del} />
              </div>
            </div>
            <label>
              Landmark <span className="muted small">(optional)</span>
            </label>
            <input name="a_landmark" maxLength={80} placeholder="e.g. next to the lift" autoComplete="off" />
          </div>
          <div id="posl">
            {Object.keys(live).length ? (
              Object.entries(live).map(([k, qn]) => {
                const i = by.get(k)!;
                return (
                  <div className="cn-item" key={k}>
                    <span>
                      {i.name}
                      <br />
                      <span className="muted small">{rupees(i.price_now)} each</span>
                    </span>
                    <span className="cn-step">
                      <button type="button" data-pd={k} aria-label="One less" onClick={() => add(k, -1)}>
                        −
                      </button>
                      <b>{qn}</b>
                      <button type="button" data-pi={k} aria-label="One more" onClick={() => add(k, 1)}>
                        +
                      </button>
                    </span>
                    <b>{rupees(i.price_now * qn)}</b>
                  </div>
                );
              })
            ) : (
              <p className="muted small">Tap items to add them.</p>
            )}
          </div>
          <div className="cn-item" id="posfee" hidden={!del || !p.delivery_fee_paise}>
            <span>Delivery charge</span>
            <b>{rupees(p.delivery_fee_paise || 0)}</b>
          </div>
          <div className="cn-item cn-tot">
            <b>Total</b>
            <b id="post">{rupees(t)}</b>
          </div>
          <div className="cn-opts">
            {['cash', 'upi'].map(m => (
              <label className="cn-opt" key={m}>
                <input type="radio" name="pm" value={m} defaultChecked={m === 'cash'} />
                <span>
                  <Icon name={m === 'cash' ? 'cash' : 'phone'} size={18} />
                  <b>{m === 'cash' ? 'Cash' : 'UPI'}</b>
                </span>
              </label>
            ))}
          </div>
          <div id="poscash" hidden={!cash}>
            <label>Cash received (₹)</label>
            <input name="tendered" inputMode="decimal" placeholder="Exact amount if empty" autoComplete="off" />
            <div className="cn-quick" id="posqk">
              {!!t &&
                notes.map(x => (
                  <button
                    key={x}
                    type="button"
                    className="tab"
                    data-tq={x / 100}
                    onClick={() => {
                      fr.current!.tendered.value = String(x / 100);
                      read();
                    }}
                  >
                    {rupees(x)}
                  </button>
                ))}
            </div>
            <div className="cn-change" id="posch">
              {!t || !cash ? null : !Number.isFinite(got) ? (
                <span className="err">Enter a number</span>
              ) : got < t ? (
                <span className="err">Short by {rupees(t - got)}</span>
              ) : (
                <>
                  Give change <b>{rupees(got - t)}</b>
                </>
              )}
            </div>
          </div>
          <div id="posupi" hidden={cash}>
            <p className="muted small">
              {p.upi_id
                ? "Charge shows a UPI QR for the exact bill. The customer scans and pays; you check the canteen's UPI app, then confirm."
                : "The customer pays to the canteen's UPI; you check the canteen's UPI app, then confirm. (Add the UPI ID under Set up → Payments to show a QR for the exact bill.)"}{' '}
              Nothing is billed until you confirm.
            </p>
          </div>
          <details>
            <summary className="muted small">Customer name / note</summary>
            <label>Name</label>
            <input name="name" maxLength={80} placeholder="Walk-in" />
            <label>Note for the kitchen</label>
            <input name="note" maxLength={200} />
          </details>
          <div className="err" id="poserr">
            {err}
          </div>
          <button className="btn primary big" id="poscharge" disabled={busy || !n || !p.open}>
            {n ? `Charge ${rupees(t)} & send to kitchen` : 'Charge & send to kitchen'}
          </button>
          <button
            type="button"
            className="btn"
            id="posclear"
            onClick={() => {
              setCart({});
              fr.current!.reset();
              setFv({ svc: 'takeaway', pm: 'cash', tendered: '' });
            }}
          >
            Clear
          </button>
          {can.stock && (
            <button type="button" className="btn" id="posstock" onClick={() => setStock(true)}>
              Stock &amp; availability
            </button>
          )}
          {last && can.print_bill && (
            <button type="button" className="btn" id="posreb" onClick={() => void sendPrint(api, toast, 'bill', last, p.name, p.print, true)}>
              <Icon name="file" size={15} /> Reprint last bill {last.token}
            </button>
          )}
        </form>
      </div>
      <a href="#posf" className="cn-posbar" id="posbar" hidden={!n}>
        {n} item{n === 1 ? '' : 's'} · {rupees(t)} · Go to bill ↓
      </a>
      <div className="card cn-shift">
        <b>My shift today</b>
        <span>
          {sh.orders} paid order{sh.orders === 1 ? '' : 's'}
        </span>
        <span>
          Cash <b>{rupees(sh.cash_paise)}</b>
        </span>
        <span>
          UPI <b>{rupees(sh.upi_paise)}</b>
        </span>
        {!!sh.refunds_paise && (
          <span>
            Refunds <b>{rupees(sh.refunds_paise)}</b>
          </span>
        )}
      </div>
      {stock && (
        <StockDialog
          onClose={() => {
            setStock(false);
            void refresh();
          }}
        />
      )}
    </>
  );
}
