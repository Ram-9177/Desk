// The student menu: the canteen's state, live orders on this phone, popular picks, filters, the menu by category with
// Add / steppers, and the cart bar. A flash or end-of-day sale pops up once per sale on this phone.
import { useEffect, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Link, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { itemEmoji } from '../../public/shared.js';
import { useHost } from '../shared/host.tsx';
import { Icon, cx } from '../shared/desk.tsx';
import { ThemeSwitch } from '../shared/theme.tsx';
import { hoursText, left, ls, na, pic, rupees, t12 } from '../canteen/lib/core.ts';
import { FilterBar, useFilters, type FRow } from '../canteen/filters.tsx';
import { ComboLine, DealBadge, Price, Thumb, TimeMenuLine, VegDot } from '../canteen/ui.tsx';
import { devKey, itemsOf, mineKey, readCart, saveCart, useCanteenMenu, useSlug, type Canteen, type Cart, type Item, type State } from './data.ts';

// one line for the banner, from the server's state
export function StateLine({ st }: { st: State }) {
  const b = (x: string, rest: ReactNode = '') => (
    <>
      <b>{x}</b> {rest}
    </>
  );
  switch (st.why) {
    case 'open':
      return b(
        'Open now.',
        st.mins_left != null && st.mins_left <= 30
          ? `Hurry, last orders in ${st.mins_left} min.`
          : st.closes_at
            ? `Order until ${t12(st.last_order_at)}.`
            : 'Order ahead, collect with your token.',
      );
    case 'later':
      return b(`Opens at ${t12(st.opens_at)}.`, 'Look at the menu now, order once it opens.');
    case 'closed':
      return b('Closed right now.', 'Ordering starts when the canteen opens.');
    case 'over':
      return b('Closed for today.', 'See you tomorrow!');
    case 'last_orders_done':
      return b('Last orders are over.', `The counter closes at ${t12(st.closes_at)}.`);
    case 'not_today':
      return b('Closed today.');
    case 'off':
      return b('Closed.');
    default:
      return b('Closed right now.');
  }
}
export const Back = ({ to, title }: { to: string; title: ReactNode }) => (
  <div className="head">
    <a className="iconbtn" href={to} aria-label="Back">
      <Icon name="back" />
    </a>
    <h1>{title}</h1>
  </div>
);
export function MenuPage() {
  const slug = useSlug();
  const q = useCanteenMenu();
  if (!q.data) return q.error ? <Gone slug={slug} msg={(q.error as Error).message} /> : <div className="wrap cn-wrap" />;
  const c = q.data;
  if (!c.on)
    return (
      <div className="wrap">
        <Back to={`#/d/${slug}`} title={c.name} />
        <div className="card empty">
          <span className="et">No canteen ordering here yet</span>
          <span>{c.campus} has not started canteen orders on ONE Desk.</span>
        </div>
      </div>
    );
  return <Menu c={c} refetch={() => void q.refetch()} />;
}
export const Gone = ({ slug, msg }: { slug: string; msg: string }) => (
  <div className="wrap">
    <Back to={`#/d/${slug}`} title="Canteen" />
    <p className="err">{msg}</p>
  </div>
);
function Menu({ c, refetch }: { c: Canteen; refetch: () => void }) {
  const slug = useSlug();
  const { toast } = useHost();
  const items = itemsOf(c);
  const [cart, setCartS] = useState<Cart>(() => {
    const x = readCart(slug);
    for (const k of Object.keys(x)) if (!items.has(k) || na(items.get(k))) delete x[k];
    return x;
  });
  const setCart = (x: Cart) => {
    saveCart(slug, x);
    flushSync(() => setCartS(x));
  };
  useEffect(() => {
    document.title = `${c.name} · ${c.campus}`;
  }, [c.name, c.campus]);
  const count = Object.values(cart).reduce((s, n) => s + n, 0),
    total = Object.entries(cart).reduce((s, [k, n]) => s + (items.get(k)?.price_now || 0) * n, 0);
  const pop = new Set(c.popular || []),
    fast = new Set(c.fast || []),
    mine = ls.get<unknown[]>(mineKey(slug), []).length;
  const groups = [...c.categories, ...(c.uncategorised.length ? [{ id: 'x', name: c.categories.length ? 'More' : 'Menu', items: c.uncategorised }] : [])];
  const fcats = groups.map(g => ({ id: g.id, name: g.name })),
    f = useFilters('canteen-filters2', fcats);
  const add = (k: string, d: number) => {
    const n = Math.max(0, Math.min(20, (cart[k] || 0) + d)),
      x = { ...cart, [k]: n };
    if (!n) delete x[k];
    setCart(x);
    const it = items.get(k)!;
    if (d > 0 && n === 1) toast(it.sold_out ? `${it.name} booked: the canteen confirms before cooking` : `${it.name} added`, it.sold_out ? 3000 : 1500);
  };
  const fr = (it: Item): FRow => ({
    name: (it.name + ' ' + (it.description || '')).toLowerCase(),
    cat: it.cat_id || 'x',
    veg: !!it.is_veg,
    price: it.price_now,
    deal: !!it.deal,
    avail: na(it) ? 'na' : it.sold_out ? 'so' : 'ok',
  });
  const all = groups.flatMap(g => g.items.map(i => items.get(i.id)!)),
    n = all.filter(i => f.hit(fr(i))).length,
    sorted = f.cmp ? all.filter(i => f.hit(fr(i))).sort((a, b) => f.cmp!(fr(a), fr(b))) : null;
  // a sale keeps its countdown fresh (not while a cart is being built or the filters are in use)
  const sale = all.filter(i => i.deal && i.deal.kind !== 'discount' && !i.sold_out && !na(i));
  useEffect(() => {
    if (!sale.length) return;
    const t = setInterval(() => {
      if (!document.hidden && !Object.keys(readCart(slug)).length && !f.st.q && !document.activeElement?.closest?.('#cnf')) refetch();
    }, 60000);
    return () => clearInterval(t);
  });
  const stepper = (it: Item) =>
    na(it) ? null : !c.open ? (
      it.sold_out ? (
        <span className="cn-so">Out of stock</span>
      ) : null
    ) : !cart[it.id] && it.sold_out ? (
      <button
        type="button"
        className="btn cn-add cn-book"
        data-inc={it.id}
        title="Out of stock: book it and the canteen confirms"
        onClick={() => add(it.id, 1)}
      >
        Book
      </button>
    ) : cart[it.id] ? (
      <span className="cn-step">
        <button type="button" data-dec={it.id} aria-label={`One less ${it.name}`} onClick={() => add(it.id, -1)}>
          −
        </button>
        <b>{cart[it.id]}</b>
        <button type="button" data-inc={it.id} aria-label={`One more ${it.name}`} onClick={() => add(it.id, 1)}>
          +
        </button>
      </span>
    ) : (
      <button type="button" className="btn soft cn-add" data-inc={it.id} onClick={() => add(it.id, 1)}>
        Add
      </button>
    );
  const row = (it: Item) => (
    <div
      key={it.id}
      className={cx('cn-item', (!!it.sold_out || na(it)) && 'off')}
      data-name={fr(it).name}
      data-cat={it.cat_id || 'x'}
      data-veg={it.is_veg ? 1 : 0}
      data-price={it.price_now}
      data-deal={it.deal ? 1 : 0}
      data-avail={fr(it).avail}
      hidden={!f.hit(fr(it))}
    >
      <div className="cn-in">
        {pic(it) ? (
          <span className="cn-mic">
            <Thumb src={it.img} cls="lg" />
            <span className="cn-emo" aria-hidden="true">
              {itemEmoji(it, it.cat)}
            </span>
          </span>
        ) : (
          <span className="cn-emo solo" aria-hidden="true">
            {itemEmoji(it, it.cat)}
          </span>
        )}
        <VegDot v={it.is_veg} />
        <div>
          <b>{it.name}</b>
          {!!it.is_combo && (
            <>
              {' '}
              <span className="cn-combo">Combo</span>
            </>
          )}
          {na(it) ? (
            <>
              {' '}
              <span className="cn-oos">Unavailable</span>
            </>
          ) : it.sold_out ? (
            <>
              {' '}
              <span className="cn-oos">Out of stock</span>
            </>
          ) : null}
          {fast.has(it.id) ? (
            <>
              {' '}
              <span className="cn-fast">🔥 Fast moving</span>
            </>
          ) : pop.has(it.id) ? (
            <>
              {' '}
              <span className="cn-pop">★ Popular</span>
            </>
          ) : null}
          {it.deal && (
            <>
              {' '}
              <DealBadge d={it.deal} />
            </>
          )}
          {!!it.is_combo && (
            <div className="small">
              <ComboLine it={it} />
            </div>
          )}
          {it.description && <div className="muted small">{it.description}</div>}
          <div className="cn-price">
            <Price it={it} />
          </div>
        </div>
      </div>
      <div id={'st-' + it.id}>{stepper(it)}</div>
    </div>
  );
  return (
    <>
      <div className="wrap cn-wrap">
        <Back to={`#/d/${slug}`} title={c.name} />
        <div className={cx('cn-banner', c.open && 'on')}>
          <Icon name={c.open ? 'ccheck' : 'clock'} size={18} />
          <span>
            <StateLine st={c.state} />
            {c.state.hours && (
              <span className="cn-hrs">
                <Icon name="clock" size={13} /> {hoursText(c.state.hours)}
              </span>
            )}
            {c.open && !!c.busy && (
              <span className="cn-hrs">
                {c.busy} order{c.busy === 1 ? '' : 's'} in the kitchen{c.wait_min ? ` · usually ready in about ${c.wait_min} min` : ''}
              </span>
            )}
          </span>
        </div>
        <TimeMenuLine t={c.time_menus} />
        <Live c={c} items={items} cart={cart} setCart={setCart} />
        {!!c.popular?.length && c.open && (
          <div className="cn-picks">
            <b>Popular this week</b>
            <div>
              {c.popular
                .map(k => items.get(k))
                .filter((x): x is Item => !!x)
                .map(it => {
                  const off = !!it.sold_out || na(it);
                  return (
                    <button
                      type="button"
                      className="cn-pick"
                      key={it.id}
                      disabled={off}
                      data-inc={off ? undefined : it.id}
                      onClick={() => !off && add(it.id, 1)}
                    >
                      <b>{it.name}</b>
                      <span>{na(it) ? 'Unavailable' : it.sold_out ? 'Sold out' : rupees(it.price_now) + ' · Add'}</span>
                    </button>
                  );
                })}
            </div>
          </div>
        )}
        <FilterBar id="cnf" f={f} cats={fcats} offers={all.some(i => i.deal)} n={n} />
        {!!mine && (
          <a className="svc" href={`#/d/${slug}/canteen/mine`}>
            <span className="chip c2">
              <Icon name="ticket" size={22} />
            </span>
            <span className="t">
              <b>My orders</b>
              <span className="muted small">Tokens and live status</span>
            </span>
            <span className="chev">
              <Icon name="chev" />
            </span>
          </a>
        )}
        {groups.length > 1 && (
          <div className="tabs cn-cats" hidden={f.active}>
            {groups.map(g => (
              <a
                key={g.id}
                className="tab"
                href="#"
                data-go={g.id}
                onClick={e => {
                  e.preventDefault();
                  document.getElementById('cat-' + g.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
              >
                {g.name}
              </a>
            ))}
          </div>
        )}
        <p className="muted" id="cnnone" hidden={!groups.length || !!n}>
          Nothing on the menu matches.{' '}
          <button type="button" className="linkbtn" id="cnfclear2" onClick={f.clear}>
            Clear filters
          </button>
        </p>
        <div className="card cn-list cn-flat" hidden={!sorted || !n}>
          {sorted?.map(row)}
        </div>
        {groups.length ? (
          groups.map(g => (
            <section className="cn-cat" id={'cat-' + g.id} key={g.id} hidden={!!sorted || !g.items.some(i => f.hit(fr(items.get(i.id)!)))}>
              <h2>
                {g.name}{' '}
                <span className="muted small">
                  {g.items.length} item{g.items.length === 1 ? '' : 's'}
                </span>
              </h2>
              <div className="card cn-list">{sorted ? null : g.items.map(i => row(items.get(i.id)!))}</div>
            </section>
          ))
        ) : (
          <div className="card empty">
            <span className="et">The menu is being prepared</span>
            <span>Please check back soon.</span>
          </div>
        )}
        <div className="th-row cn-thfoot">
          <span className="muted small">Theme</span>
          <ThemeSwitch />
        </div>
      </div>
      <div className="cn-bar" id="cnbar" hidden={!count || !c.open}>
        <Link className="btn primary big" to="/cart">
          <Icon name="utensils" size={18} /> {count} item{count === 1 ? '' : 's'} · {rupees(total)}{' '}
          <span style={{ marginLeft: 'auto' }}>
            View cart <Icon name="chev" size={16} />
          </span>
        </Link>
      </div>
      {!!sale.length && c.open && <SalePopup sale={sale} onSee={() => f.set({ deal: true })} />}
    </>
  );
}
// a pop-up for a live flash or end-of-day sale, once per sale on this phone
function SalePopup({ sale, onSee }: { sale: Item[]; onSee: () => void }) {
  const slug = useSlug(),
    d = sale[0].deal!,
    sk = 'canteen-sale:' + slug + ':' + d.kind + d.until;
  const [show, setShow] = useState(() => !ls.get(sk, false));
  useEffect(() => {
    if (!show) return;
    ls.set(sk, true);
    const t = setTimeout(() => setShow(false), 15000);
    return () => clearTimeout(t);
  }, [show, sk]);
  if (!show) return null;
  const best = Math.max(...sale.map(i => i.deal!.pct));
  return (
    <div className={`cn-popup ${d.kind}`} role="dialog" aria-label="Offer">
      <button type="button" className="cn-px" aria-label="Close" onClick={() => setShow(false)}>
        <Icon name="x" size={18} />
      </button>
      <b>{d.kind === 'flash' ? '⚡ Flash sale!' : '🌙 End-of-day sale!'}</b>
      <span>
        Up to {best}% off on {sale.length} item{sale.length === 1 ? '' : 's'}
        {left(d.until)}
      </span>
      <div className="cn-pi">
        {sale.slice(0, 3).map(i => (
          <span key={i.id}>
            {i.name} <b>{rupees(i.price_now)}</b>
          </span>
        ))}
      </div>
      <button
        type="button"
        className="btn primary"
        id="cnseeoff"
        onClick={() => {
          setShow(false);
          onSee();
          document.getElementById('cnf')?.scrollIntoView({ behavior: 'smooth' });
        }}
      >
        See offers
      </button>
    </div>
  );
}
interface MineRow {
  id: string;
  key: string;
  token: string;
  status: string;
  status_text: string;
  total: string;
  pay_mode?: string;
  pay_status?: string;
  fulfil?: string;
  rated?: boolean;
  items: { id: string; name: string; qty: number }[];
}
export function useMine() {
  const { api } = useHost(),
    slug = useSlug();
  return useQuery<MineRow[]>({
    queryKey: ['cafeteria', slug, 'mine'],
    queryFn: () =>
      localStorage.getItem(devKey(slug))
        ? api<MineRow[]>(`/public/${slug}/canteen/mine`, { method: 'POST', body: { device: localStorage.getItem(devKey(slug)) } }).catch(() => [])
        : Promise.resolve([]),
  });
}
// a live order on this phone sits on top; the last collected one can be rated, or ordered again in one tap
function Live({ c, items, cart, setCart }: { c: Canteen; items: Map<string, Item>; cart: Cart; setCart: (x: Cart) => void }) {
  const slug = useSlug(),
    nav = useNavigate();
  const { toast } = useHost();
  const rows = useMine().data || [];
  const live = rows.filter(o => ['placed', 'accepted', 'ready', 'out'].includes(o.status)),
    last = rows.find(o => o.status === 'collected');
  return (
    <div id="cnlive">
      {live.map(o => (
        <a key={o.id} className={`cn-livecard s-${o.status}`} href={`#/d/${slug}/canteen/o/${o.id}?k=${o.key}`}>
          <span className={`cn-tk s-${o.status}`}>{o.token}</span>
          <span>
            <b>{o.status_text}</b>
            <span className="muted small">
              {o.status === 'placed'
                ? o.pay_mode === 'cash'
                  ? `Pay ${o.total} at the counter with this token`
                  : o.pay_status === 'claimed'
                    ? 'Payment being checked'
                    : `Pay ${o.total} by UPI`
                : o.status === 'ready' && o.fulfil !== 'delivery'
                  ? 'Show the token at the counter'
                  : 'Tap to follow it live'}
            </span>
          </span>
          <Icon name="chev" size={18} />
        </a>
      ))}
      {last && !last.rated && !live.length && (
        <a className="cn-livecard s-collected" href={`#/d/${slug}/canteen/o/${last.id}?k=${last.key}&rate=1`}>
          <span className="cn-tk s-collected">{last.token}</span>
          <span>
            <b>How was your food?</b>
            <span className="muted small">Rate {last.items.map(i => i.name).join(', ')}</span>
          </span>
          <Icon name="chev" size={18} />
        </a>
      )}
      {last && c.open && (
        <button
          type="button"
          className="cn-again"
          id="cnagain"
          onClick={() => {
            const x = { ...cart };
            let n = 0;
            for (const i of last.items) {
              const it = items.get(i.id);
              if (it && !it.sold_out && !na(it)) {
                x[i.id] = Math.min(20, (x[i.id] || 0) + i.qty);
                n++;
              }
            }
            if (!n) return toast('Those items are not available right now');
            setCart(x);
            void nav('/cart');
          }}
        >
          <Icon name="history" size={18} />
          <span>
            <b>Order again</b>
            <span className="muted small">{last.items.map(i => `${i.qty}× ${i.name}`).join(', ')}</span>
          </span>
        </button>
      )}
    </div>
  );
}
export function MinePage() {
  const slug = useSlug();
  const q = useMine(),
    refetch = q.refetch;
  useEffect(() => {
    const t = setInterval(() => !document.hidden && void refetch(), 15000);
    return () => clearInterval(t);
  }, [refetch]);
  return (
    <div className="wrap">
      <Back to={`#/d/${slug}/canteen`} title="My orders" />
      {q.data?.length ? (
        q.data.map(o => (
          <a key={o.id} className="svc" href={`#/d/${slug}/canteen/o/${o.id}?k=${o.key}`}>
            <span className={`cn-tk s-${o.status}`}>{o.token}</span>
            <span className="t">
              <b>{o.status_text}</b>
              <span className="muted small">
                {o.items.map(i => `${i.qty}× ${i.name}`).join(', ')} · {o.total}
              </span>
              {o.status === 'collected' && !o.rated && <span className="cn-ratehint">★ Rate your food</span>}
            </span>
            <span className="chev">
              <Icon name="chev" />
            </span>
          </a>
        ))
      ) : q.isLoading ? null : (
        <div className="card empty">
          <span className="et">No recent orders on this phone</span>
        </div>
      )}
    </div>
  );
}
