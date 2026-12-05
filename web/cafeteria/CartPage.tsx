// The cart and checkout: pickup or delivery (with the address), a table when eating in, UPI, name and phone, and the
// email check once per phone (a 6-digit code). The order page opens with the token.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useHost } from '../shared/host.tsx';
import { Icon } from '../shared/desk.tsx';
import { ls, rupees } from '../canteen/lib/core.ts';
import { DealBadge, Price, VegDot } from '../canteen/ui.tsx';
import { Back, Gone } from './MenuPage.tsx';
import { devKey, itemsOf, mineKey, readCart, saveCart, useCanteenMenu, useSlug, type Canteen } from './data.ts';

interface Who {
  name?: string;
  phone?: string;
  email?: string;
  fulfil?: string;
  pay_mode?: string;
  addr?: { block?: string; floor?: string; room?: string; landmark?: string };
}
export function CartPage() {
  const slug = useSlug();
  const q = useCanteenMenu();
  if (!q.data) return q.error ? <Gone slug={slug} msg={(q.error as Error).message} /> : <div className="wrap" />;
  return <Cart c={q.data} />;
}
type F = Record<string, HTMLInputElement>;
function Cart({ c }: { c: Canteen }) {
  const slug = useSlug(),
    nav = useNavigate();
  const { api, toast } = useHost();
  const items = itemsOf(c),
    cart = readCart(slug);
  const count = Object.values(cart).reduce((s, n) => s + n, 0),
    total = Object.entries(cart).reduce((s, [k, n]) => s + (items.get(k)?.price_now || 0) * n, 0);
  const who = ls.get<Who>('canteen-who', {}),
    ad = who.addr || {};
  const [del, setDel] = useState(who.fulfil === 'delivery' && c.pay.delivery),
    [err, setErr] = useState(''),
    [busy, setBusy] = useState(false),
    [ver, setVer] = useState<{ ok: boolean; email?: string } | null>(null),
    [sent, setSent] = useState(false);
  const fr = useRef<HTMLFormElement>(null);
  const gone = !count || !c.open || [...Object.keys(cart)].some(k => !items.has(k));
  useEffect(() => {
    if (gone) {
      if (!c.open) toast(`${c.name} is closed right now`);
      location.replace(`#/d/${slug}/canteen`);
    }
  }, [gone, c.open, c.name, slug, toast]);
  // is this phone's email checked already?
  useEffect(() => {
    const dev = localStorage.getItem(devKey(slug));
    if (!dev) return setVer({ ok: false });
    api<{ ok: boolean; email?: string }>(`/public/${slug}/canteen/device`, { method: 'POST', body: { device: dev } })
      .then(r => {
        if (!r.ok) localStorage.removeItem(devKey(slug));
        setVer(r);
      })
      .catch(() => setVer({ ok: false }));
  }, [api, slug]);
  if (gone) return null;
  if (!c.pay.upi)
    // online orders are paid by UPI and this canteen has no UPI yet: buying is at the counter only
    return (
      <div className="wrap">
        <Back to={`#/d/${slug}/canteen`} title="Your order" />
        <div className="card">
          <b>Order at the canteen counter</b>
          <p className="muted">Online orders are paid by UPI, and {c.name} hasn't set up UPI yet. Show this menu at the counter and pay there (cash or UPI).</p>
          <a className="btn primary" href={`#/d/${slug}/canteen`}>
            <Icon name="back" size={16} /> Back to the menu
          </a>
        </div>
      </div>
    );
  const fee = del ? c.pay.delivery_fee_paise : 0;
  const sendCode = async () => {
    setErr('');
    const email = (fr.current!.elements as unknown as F).email.value.trim();
    try {
      const r = await api<{ minutes: number }>(`/public/${slug}/canteen/otp`, { method: 'POST', body: { email } });
      setSent(true);
      setTimeout(() => (fr.current!.elements as unknown as F).code?.focus());
      toast(`Code sent to ${email}. It works for ${r.minutes} minutes.`);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <div className="wrap">
      <Back to={`#/d/${slug}/canteen`} title="Your order" />
      <div className="card cn-list">
        {Object.entries(cart).map(([k, n]) => {
          const it = items.get(k)!;
          return (
            <div className="cn-item" key={k}>
              <div className="cn-in">
                <VegDot v={it.is_veg} />
                <div>
                  <b>{it.name}</b>
                  {!!it.sold_out && <span className="cn-oos"> Out of stock · booked</span>}
                  <div className="muted small">
                    {n} × <Price it={it} />
                    {it.deal && (
                      <>
                        {' '}
                        <DealBadge d={it.deal} />
                      </>
                    )}
                  </div>
                </div>
              </div>
              <b>{rupees(n * it.price_now)}</b>
            </div>
          );
        })}
        {Object.keys(cart).some(k => items.get(k)!.sold_out) && (
          <div className="cn-note">
            Some items are out of stock right now. You can still book them: the canteen confirms they can make them before cooking, or rejects with a reason
            (any payment is refunded at the counter).
          </div>
        )}
        <div className="cn-item" id="feerow" hidden={!del}>
          <span>Delivery</span>
          <b>{rupees(c.pay.delivery_fee_paise)}</b>
        </div>
        <div className="cn-item cn-tot">
          <b>Total</b>
          <b id="cntot">{rupees(total + fee)}</b>
        </div>
        <div className="cn-cartacts">
          <a className="btn soft" href={`#/d/${slug}/canteen`}>
            <Icon name="plus" size={16} /> Add more
          </a>
          <button
            type="button"
            className="btn"
            id="cnclear"
            onClick={() => {
              if (!confirm('Remove everything from your cart?')) return;
              saveCart(slug, {});
              toast('Cart cleared');
              location.replace(`#/d/${slug}/canteen`);
            }}
          >
            <Icon name="x" size={16} /> Clear cart
          </button>
        </div>
      </div>
      <form
        id="cnf"
        className="card"
        ref={fr}
        onChange={e => {
          const t = e.target as unknown as HTMLInputElement;
          if (t.name === 'fulfil') setDel(t.value === 'delivery');
        }}
        onSubmit={async e => {
          e.preventDefault();
          const f = e.currentTarget.elements as unknown as F;
          setErr('');
          setBusy(true);
          try {
            if (!ver?.ok) {
              if (!f.code) throw new Error('Tap “Send code” and enter the code from your email');
              const r = await api<{ device: string; email: string }>(`/public/${slug}/canteen/verify`, {
                method: 'POST',
                body: { email: f.email.value.trim(), code: f.code.value.trim() },
              });
              localStorage.setItem(devKey(slug), r.device);
              setVer({ ok: true, email: r.email });
              ls.set('canteen-who', { ...ls.get('canteen-who', {}), email: r.email });
            }
            const fulfil = del ? 'delivery' : 'pickup',
              pay_mode = 'upi';
            const addr = del
              ? {
                  block: f.a_block.value.trim(),
                  floor: f.a_floor.value,
                  room: f.a_room.value.trim(),
                  landmark: f.a_landmark.value.trim(),
                  other: !c.pay.blocks.length,
                }
              : undefined;
            const name = (e.currentTarget.elements.namedItem('name') as HTMLInputElement).value;
            ls.set('canteen-who', {
              ...ls.get('canteen-who', {}),
              name: name.trim(),
              phone: f.phone.value.trim(),
              fulfil,
              pay_mode,
              ...(addr ? { addr } : {}),
            });
            const o = await api<{ id: string; key: string }>(`/public/${slug}/canteen/orders`, {
              method: 'POST',
              body: {
                device: localStorage.getItem(devKey(slug)),
                name,
                phone: f.phone.value,
                note: f.note.value,
                fulfil,
                pay_mode,
                addr,
                ...(fulfil === 'pickup' && f.table_id?.value ? { service: 'dine_in', table_id: f.table_id.value } : {}),
                expect_paise: total + fee,
                items: Object.entries(cart).map(([id, qty]) => ({ id, qty })),
              },
            });
            saveCart(slug, {});
            ls.set(mineKey(slug), [{ id: o.id, key: o.key }, ...ls.get<unknown[]>(mineKey(slug), [])].slice(0, 20));
            void nav(`/o/${o.id}?k=${o.key}&new=1`);
          } catch (e2) {
            const er = e2 as Error & { code?: string };
            setErr(er.message);
            setBusy(false);
            if (er.code === 'PRICE_CHANGED') {
              toast(er.message, 7000);
              setTimeout(() => location.reload(), 1500);
            }
            if (er.code === 'VERIFY') {
              localStorage.removeItem(devKey(slug));
              setVer({ ok: false });
            }
          }
        }}
      >
        {c.pay.delivery && (
          <>
            <b>How do you want it?</b>
            <div className="cn-opts">
              <label className="cn-opt">
                <input type="radio" name="fulfil" value="pickup" defaultChecked={!del} />
                <span>
                  <Icon name="utensils" size={18} />
                  <b>Pickup</b>
                  <small>Collect at the counter</small>
                </span>
              </label>
              <label className="cn-opt">
                <input type="radio" name="fulfil" value="delivery" defaultChecked={del} />
                <span>
                  <Icon name="pin" size={18} />
                  <b>Deliver to me</b>
                  <small>{c.pay.delivery_fee_paise ? rupees(c.pay.delivery_fee_paise) + ' delivery' : 'Free delivery'}</small>
                </span>
              </label>
            </div>
            <div id="dbox" className="cn-addr" hidden={!del}>
              <b>Delivery address</b>
              {c.pay.delivery_note && <div className="muted small">{c.pay.delivery_note}</div>}
              <label>Block / building</label>
              {c.pay.blocks.length ? (
                <select name="a_block" defaultValue={ad.block || ''} required={del}>
                  <option value="">Pick your block</option>
                  {c.pay.blocks.map(x => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              ) : (
                <input name="a_block" maxLength={60} defaultValue={ad.block || ''} placeholder="e.g. Boys hostel B, Main block" required={del} />
              )}
              <div className="cn-hgrid2">
                <div>
                  <label>Floor</label>
                  <select name="a_floor" defaultValue={ad.floor || ''}>
                    <option value="">—</option>
                    {c.pay.floors.map(x => (
                      <option key={x}>{x}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label>Room / class no.</label>
                  <input name="a_room" maxLength={40} defaultValue={ad.room || ''} placeholder="e.g. 214" required={del} />
                </div>
              </div>
              <label>
                Landmark <span className="muted small">(optional)</span>
              </label>
              <input name="a_landmark" maxLength={80} defaultValue={ad.landmark || ''} placeholder="e.g. next to the lift, Lab 3" />
            </div>
          </>
        )}
        {!!c.tables?.length && (
          <div id="tbox" hidden={del}>
            <label htmlFor="cntable">Eating here? Pick your table</label>
            <select name="table_id" id="cntable">
              <option value="">No table · I'll take it with me</option>
              {c.tables.map(t => (
                <option key={t.id} value={t.id} disabled={!t.free}>
                  Table {t.name}
                  {t.area ? ' · ' + t.area : ''} · {t.free ? t.seats + ' seats' : 'occupied'}
                </option>
              ))}
            </select>
            <div className="muted small">
              {c.tables.filter(t => t.free).length} of {c.tables.length} tables free now
            </div>
          </div>
        )}
        <b style={{ display: 'block', marginTop: 12 }}>How will you pay?</b>
        <div className="cn-opts">
          <label className="cn-opt">
            <input type="radio" name="pay_mode" value="upi" defaultChecked />
            <span>
              <Icon name="phone" size={18} />
              <b>UPI</b>
              <small>GPay, PhonePe, Paytm…</small>
            </span>
          </label>
        </div>
        <div className="muted small" id="paynote">
          After placing the order you pay with your UPI app{c.pay.pay_window_min ? ` (within ${c.pay.pay_window_min} min)` : ''} and enter the reference number.
          The canteen checks it, then starts cooking. To pay cash, buy at the canteen counter.
        </div>
        <label>Your name</label>
        <input name="name" required maxLength={80} defaultValue={who.name || ''} autoComplete="name" />
        <label>
          Phone{' '}
          <span className="muted small" id="phopt">
            {del ? '(for the delivery person)' : '(optional)'}
          </span>
        </label>
        <input name="phone" type="tel" maxLength={20} defaultValue={who.phone || ''} autoComplete="tel" required={del} />
        <label>
          Note for the canteen <span className="muted small">(optional)</span>
        </label>
        <input name="note" maxLength={200} placeholder="e.g. less spicy" />
        <div id="vbox">
          {ver?.ok ? (
            <p className="muted small">
              <Icon name="ccheck" size={14} /> Verified as {ver.email}
            </p>
          ) : ver ? (
            <div className="cn-otp">
              <b>Verify your email</b>
              <div className="muted small">
                Only for your first order on this phone. We send a 6-digit code; the canteen emails you when your food is ready.
              </div>
              <label>Email</label>
              <div className="row">
                <input name="email" type="email" required maxLength={120} defaultValue={who.email || ''} autoComplete="email" style={{ flex: 1 }} />
                <button type="button" className="btn soft" id="sendc" onClick={() => void sendCode()}>
                  {sent ? 'Send again' : 'Send code'}
                </button>
              </div>
              {sent && (
                <div id="cbox">
                  <label>Code from the email</label>
                  <input name="code" inputMode="numeric" maxLength={6} pattern="\d{6}" autoComplete="one-time-code" placeholder="6 digits" />
                </div>
              )}
            </div>
          ) : null}
        </div>
        <div className="err" id="cnerr">
          {err}
        </div>
        <button className="btn primary big" id="cnplace" disabled={busy}>
          <Icon name="check" size={18} /> Place order
        </button>
      </form>
    </div>
  );
}
