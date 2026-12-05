// One order, live: the token and its status, paying by UPI (the apps, the QR, the reference number), the live receipt,
// the steps, the items, cancelling an unpaid order, and rating the food once it is collected. Read again every 8 s,
// never while the reference number is being typed or a comment written.
import { useEffect, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router';
import { useHost } from '../shared/host.tsx';
import { Icon, cx } from '../shared/desk.tsx';
import { chime, rupees } from '../canteen/lib/core.ts';
import { Thumb } from '../canteen/ui.tsx';
import { Back } from './MenuPage.tsx';
import { IOS, PHONE, useSlug, utrOf } from './data.ts';

interface OItem {
  id: string;
  name: string;
  qty: number;
  price_paise: number;
  img?: string | null;
}
interface Order {
  id: string;
  token: string;
  status: string;
  status_text: string;
  canteen: string;
  fulfil: string;
  deliver_to?: string;
  pay_mode: string;
  pay_status: string;
  pay_by?: string | null;
  upi_ref?: string;
  upi?: { id: string; link: string } | null;
  total: string;
  delivery_fee_paise?: number;
  note?: string;
  bill_no?: string | null;
  reject_reason?: string;
  ahead?: number;
  wait_min?: number;
  items: OItem[];
  check?: { hex: string; color: string; day: string; code: string } | null;
  can_rate?: boolean;
  rated?: boolean;
  ratings?: { item_id: string; stars: number; comment?: string }[];
  feedback_note?: string;
}
const ss = {
  get: (k: string) => {
    try {
      return sessionStorage.getItem(k) || '';
    } catch {
      return '';
    }
  },
  set: (k: string, v: string) => {
    try {
      sessionStorage.setItem(k, v);
    } catch {
      /* private mode */
    }
  },
  del: (k: string) => {
    try {
      sessionStorage.removeItem(k);
    } catch {
      /* private mode */
    }
  },
};
const ENDED = ['collected', 'rejected', 'cancelled'];

export function OrderPage() {
  const slug = useSlug(),
    { id = '' } = useParams(),
    sp = new URLSearchParams(useLocation().search),
    key = sp.get('k') || '';
  const { api, toast } = useHost();
  const [o, setO] = useState<Order | null>(null),
    [gone, setGone] = useState(''),
    [seen, setSeen] = useState(0);
  const prev = useRef<string | null>(null),
    first = useRef(true);
  const load = async () => {
    // keep a typed reference, an open UPI QR and a comment being written
    const a = document.activeElement as HTMLElement | null;
    if (
      !first.current &&
      (a?.id === 'cnutr' || (document.getElementById('cnrate')?.contains(a) && a?.tagName === 'INPUT') || document.querySelector('.cn-qrpay[open]'))
    )
      return;
    try {
      const x = await api<Order>(`/public/${slug}/canteen/orders/${id}?k=${encodeURIComponent(key)}`);
      setSeen(Date.now());
      const del = x.fulfil === 'delivery',
        done = del ? 'out' : 'ready';
      if (x.status === done && prev.current && prev.current !== done) {
        chime();
        toast(del ? `Your order ${x.token} is on its way!` : `Your order ${x.token} is ready!`, 6000);
      }
      if (x.status === 'accepted' && prev.current === 'placed') toast('Payment confirmed. Your order is in the kitchen.', 5000);
      if (first.current) {
        if (sp.get('new')) toast(`Order placed. Your token is ${x.token}.`);
        if (sp.get('rate')) setTimeout(() => document.getElementById('cnrate')?.scrollIntoView({ block: 'start' })); // from the "Rate my food" email
      }
      first.current = false;
      prev.current = x.status;
      document.title =
        x.status === 'ready' && !del ? `✅ ${x.token} ready · ${x.canteen}` : x.status === 'out' ? `🛵 ${x.token} on its way` : `${x.token} · ${x.canteen}`;
      setO(x);
    } catch (e) {
      setGone((e as Error).message);
    }
  };
  const live = !!o && !ENDED.includes(o.status);
  useEffect(() => {
    void load();
  }, [id]); // read once when the order opens; the loop below keeps it fresh
  useEffect(() => {
    if (o && !live) return;
    const t = setInterval(() => !document.hidden && void load(), 8000);
    // back from the UPI app: shown fresh, with the "Paid? paste the UTR" help
    const back = () => {
      if (document.visibilityState === 'visible' && upiBack(id)) void load().then(() => document.getElementById('cnutrf')?.scrollIntoView({ block: 'center' }));
    };
    document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', back);
    };
  });
  if (gone)
    return (
      <div className="wrap">
        <h1>Order not found</h1>
        <p className="muted">{gone}</p>
        <a href={`#/d/${slug}/canteen`}>Back to the menu</a>
      </div>
    );
  if (!o) return <div className="wrap" />;
  const del = o.fulfil === 'delivery',
    steps: [string, string][] = [
      ['placed', o.status === 'placed' ? 'Payment' : 'Paid'],
      ['accepted', 'Preparing'],
      del ? ['out', 'On the way'] : ['ready', 'Ready'],
      ['collected', del ? 'Delivered' : 'Collected'],
    ];
  const rank = ({ placed: 0, accepted: 1, ready: del ? 1.5 : 2, out: 2, collected: 3 } as Record<string, number>)[o.status] ?? -1,
    end = ['rejected', 'cancelled'].includes(o.status);
  const msg = (
    {
      accepted: 'Paid. Your food is being prepared; this page refreshes by itself.',
      ready: del ? 'Packed and waiting for the delivery person.' : 'Show this token at the counter to collect.',
      out: `On its way to ${o.deliver_to || ''}.`,
      collected: del ? 'Delivered. Enjoy your food!' : 'Collected. Enjoy your food!',
    } as Record<string, string>
  )[o.status];
  return (
    <div className="wrap">
      <Back to={`#/d/${slug}/canteen`} title="Your order" />
      <p className="muted small">
        {o.canteen} · {del ? `Delivery to ${o.deliver_to}` : 'Pickup at the counter'} · {o.pay_mode === 'upi' ? 'UPI' : 'Cash'}
      </p>
      <div className={`card cn-token s-${o.status}`}>
        <span className="muted small">Token</span>
        <b>{o.token}</b>
        <span className="cn-stat">{o.status_text}</span>
        {msg && <p>{msg}</p>}
        {o.status === 'accepted' && (
          <p className="cn-eta">
            {o.ahead ? `${o.ahead} order${o.ahead === 1 ? '' : 's'} ahead of you` : 'You are next'}
            {o.wait_min ? ` · usually about ${o.wait_min} min` : ''}
          </p>
        )}
        {end && o.reject_reason && (
          <p className="err">
            {o.status === 'cancelled' ? '' : 'Reason: '}
            {o.reject_reason}
          </p>
        )}
        {o.status === 'rejected' && ['paid', 'claimed'].includes(o.pay_status) && <p>If you paid, collect your refund at the counter with this token.</p>}
      </div>
      {o.status === 'placed' && <PayBox o={o} slug={slug} k={key} reload={load} />}
      {o.check && <LiveReceipt o={o} seen={seen} />}
      {!end && (
        <ol className="cn-steps">
          {steps.map(([, l], i) => (
            <li key={l} className={i < rank ? 'done' : i === Math.floor(rank) || (o.status === 'placed' && i === 0) ? 'now' : ''}>
              <i></i>
              {l}
            </li>
          ))}
        </ol>
      )}
      <div className="card cn-list">
        {o.items.map((it, n) => (
          <div className="cn-item" key={n}>
            <span className="cn-in">
              <Thumb src={it.img} cls="sm" />
              <span>
                {it.qty} × {it.name}
              </span>
            </span>
            <b>{rupees(it.qty * it.price_paise)}</b>
          </div>
        ))}
        {!!o.delivery_fee_paise && (
          <div className="cn-item">
            <span>Delivery</span>
            <b>{rupees(o.delivery_fee_paise)}</b>
          </div>
        )}
        <div className="cn-item cn-tot">
          <b>Total{o.pay_status === 'paid' ? ' · paid' : ''}</b>
          <b>{o.total}</b>
        </div>
        {o.note && (
          <div className="muted small" style={{ paddingTop: 8 }}>
            Note: {o.note}
          </div>
        )}
      </div>
      {o.status === 'placed' && o.pay_status === 'unpaid' && (
        <p>
          <button
            className="btn danger"
            id="cncancel"
            onClick={async () => {
              if (!confirm('Cancel this order?')) return;
              try {
                await api(`/public/${slug}/canteen/orders/${id}/cancel`, { method: 'POST', body: { k: key } });
                toast('Order cancelled');
              } catch (e) {
                toast((e as Error).message);
              }
              void load();
            }}
          >
            Cancel order
          </button>
        </p>
      )}
      <Rate o={o} slug={slug} k={key} reload={load} />
      <p>
        <a className="btn" href={`#/d/${slug}/canteen`}>
          <Icon name="utensils" size={18} /> Back to the menu
        </a>
      </p>
    </div>
  );
}
// UPI: what the student typed or pasted survives the page refreshing, and leaving for the UPI app and coming back
const upiBack = (id: string) => {
  const t = +ss.get('cn-upi-go:' + id);
  return !!t && Date.now() - t < 30 * 6e4;
};
function PayBox({ o, slug, k, reload }: { o: Order; slug: string; k: string; reload: () => Promise<void> }) {
  const { api, toast } = useHost();
  const [utr, setUtr] = useState(() => ss.get('cn-utr:' + o.id)),
    [err, setErr] = useState(''),
    [taken, setTaken] = useState(false);
  const keep = (v: string) => {
    setUtr(v);
    ss.set('cn-utr:' + o.id, v);
  };
  // a UTR already used on another order (any campus) is said while it is typed, and Send waits until it is changed
  useEffect(() => {
    const v = utrOf(utr) || utr.trim();
    if (!/^[A-Za-z0-9]{6,30}$/.test(v)) {
      setTaken(false);
      return;
    }
    const t = setTimeout(async () => {
      try {
        const r = await api<{ taken: boolean }>(`/public/${slug}/canteen/orders/${o.id}/utr-check?k=${encodeURIComponent(k)}&ref=${encodeURIComponent(v)}`);
        setTaken(r.taken);
        setErr(r.taken ? 'This UTR is already used on another order. Check the 12-digit UTR / UPI Ref. No. of YOUR payment in your UPI app.' : '');
      } catch {
        /* checked again on Send */
      }
    }, 350);
    return () => clearTimeout(t);
  }, [utr, api, slug, o.id, k]);
  const fill = (t: string) => {
    const u = utrOf(t);
    if (!u) return false;
    keep(u);
    setErr('');
    return true;
  };
  const mins = o.pay_by ? Math.max(0, Math.ceil((Date.parse(o.pay_by) - Date.now()) / 6e4)) : null;
  const left = mins != null && <p className="muted small">Please pay within {mins} min, or the order is cancelled.</p>;
  if (o.pay_mode === 'cash')
    return (
      <div className="card cn-pay">
        <b>
          <Icon name="cash" size={18} /> Pay {o.total} at the counter
        </b>
        <p>
          Show token <b>{o.token}</b> and pay in cash. Your order goes to the kitchen as soon as you have paid.
        </p>
        {left}
      </div>
    );
  if (o.pay_status === 'claimed')
    return (
      <div className="card cn-pay ok">
        <b>
          <Icon name="ccheck" size={18} /> Payment sent
        </b>
        <p>
          The canteen is checking UPI reference <b>{o.upi_ref}</b>. Your order goes to the kitchen once it is confirmed.
        </p>
      </div>
    );
  const q = o.upi ? o.upi.link.split('?')[1] : '',
    back = upiBack(o.id),
    apps = o.upi
      ? [
          ['Any UPI app', `upi://pay?${q}`, 'upi'],
          ['Google Pay', `${IOS ? 'gpay' : 'tez'}://upi/pay?${q}`, 'gpay'],
          ['PhonePe', `phonepe://pay?${q}`, 'phonepe'],
          ['Paytm', `paytmmp://pay?${q}`, 'paytm'],
        ].filter(a => !(IOS && a[2] === 'upi'))
      : [];
  const qr = o.upi && (
    <>
      <img src={`/api/public/${slug}/canteen/orders/${o.id}/upi.svg?k=${encodeURIComponent(k)}`} alt={`UPI QR code for ${o.total}`} width="200" height="200" />
      <div className="muted small">UPI ID: {o.upi.id}</div>
    </>
  );
  return (
    <div className="card cn-pay">
      <b>
        <Icon name="cash" size={18} /> Pay {o.total} with UPI
      </b>
      {o.upi &&
        (PHONE ? (
          <>
            <p className="muted small">Tap your UPI app: it opens with the canteen and {o.total} filled in. Pay, then come back here.</p>
            <div className="cn-upiapps">
              {apps.map(([l, h, kk]) => (
                <a
                  key={kk}
                  className={cx('btn', kk === 'upi' || (IOS && kk === 'gpay') ? 'primary' : 'soft')}
                  href={h}
                  data-upiapp={kk}
                  onClick={() => ss.set('cn-upi-go:' + o.id, String(Date.now()))}
                >
                  {l}
                </a>
              ))}
            </div>
            <details className="cn-qrpay">
              <summary>Paying from another phone? Show the UPI QR</summary>
              {qr}
            </details>
          </>
        ) : (
          <>
            <p className="muted small">Scan this with the UPI app on your phone: the canteen and the amount fill in by themselves.</p>
            <div className="cn-qrpay">{qr}</div>
          </>
        ))}
      <form
        id="cnutrf"
        className={back ? 'back' : ''}
        onSubmit={async e => {
          e.preventDefault();
          const inp = document.getElementById('cnutr') as HTMLInputElement,
            v = utrOf(inp.value) || inp.value.trim();
          inp.blur();
          try {
            await api(`/public/${slug}/canteen/orders/${o.id}/upi-ref`, { method: 'POST', body: { k, ref: v } });
            ss.del('cn-utr:' + o.id);
            ss.del('cn-upi-go:' + o.id);
            toast('Thanks! The canteen will check your payment.');
            await reload();
          } catch (er) {
            setErr((er as Error).message);
          }
        }}
      >
        {back && (
          <div className="cn-upiback">
            <Icon name="ccheck" size={16} />{' '}
            <span>
              <b>Paid?</b> In your UPI app, open this payment and copy its <b>UTR / UPI Ref. No.</b> (12 digits), then tap Paste.
            </span>
          </div>
        )}
        <label htmlFor="cnutr">After paying, enter the UPI reference number (UTR)</label>
        <div className="row cn-utrrow">
          <input
            id="cnutr"
            inputMode="text"
            maxLength={200}
            placeholder="e.g. 412345678901"
            autoComplete="off"
            value={utr}
            required
            onChange={e => keep(e.target.value)}
            onPaste={e => {
              const t = e.clipboardData?.getData('text') || '';
              if (utrOf(t) && utrOf(t) !== t.trim()) {
                e.preventDefault();
                fill(t); // a whole payment message: just its UTR
              }
            }}
          />
          {!!navigator.clipboard?.readText && (
            <button
              type="button"
              className="btn soft"
              id="cnutrp"
              onClick={async () => {
                try {
                  if (!fill(await navigator.clipboard.readText())) setErr('No UTR in what you copied. Copy the 12-digit UTR / UPI Ref. No. from your UPI app.');
                } catch {
                  document.getElementById('cnutr')?.focus();
                  setErr('Long-press the box and choose Paste.');
                }
              }}
            >
              Paste
            </button>
          )}
          <button className="btn primary" disabled={taken}>
            Send
          </button>
        </div>
        <div className="muted small">
          You can paste the whole payment message: the 12-digit UTR is picked out of it. The order goes to the kitchen once the canteen sees your payment.
        </div>
        <div className="err" id="cnutre">
          {err}
        </div>
      </form>
      {left}
    </div>
  );
}
// The live receipt: drawn from the server every few seconds, with today's colour and word (staff see the same), this
// order's check code, a ticking clock and a moving band. A screenshot or an old copy freezes and shows "not live".
function LiveReceipt({ o, seen }: { o: Order; seen: number }) {
  const ck = o.check!;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const age = Math.round((now - seen) / 1000),
    stale = age > 25 || !navigator.onLine;
  return (
    <div className={`card cn-rc s-${o.status}`} style={{ ['--ck' as string]: ck.hex }} aria-live="polite">
      <div className="cn-rcband">
        <span>{ck.color}</span>
        <b>{o.canteen}</b>
        <span>{ck.day.split('-').reverse().join('/')}</span>
      </div>
      <div className="cn-rcbody">
        <div className="cn-rcrow">
          <span>Receipt · today's colour {ck.color}</span>
          <span className={cx('cn-rclive', stale && 'off')} id="rclive">
            {stale ? '● NOT LIVE' : '● LIVE'}
          </span>
        </div>
        <div className="cn-rcbig">
          <div>
            <small>Token</small>
            <b>{o.token}</b>
          </div>
          <div>
            <small>Check code</small>
            <b className="mono">{ck.code}</b>
          </div>
          <div>
            <small>Bill no.</small>
            <b>{o.bill_no ?? '—'}</b>
          </div>
        </div>
        <div className="cn-rcclock" id="rcclock">
          {new Date(now).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}
        </div>
        <div className="cn-rcitems">
          {o.items.map((i, n) => (
            <div key={n}>
              <span>
                {i.qty} × {i.name}
              </span>
              <b>{rupees(i.qty * i.price_paise)}</b>
            </div>
          ))}
          {!!o.delivery_fee_paise && (
            <div>
              <span>Delivery</span>
              <b>{rupees(o.delivery_fee_paise)}</b>
            </div>
          )}
          <div className="t">
            <span>Paid · {o.pay_mode === 'upi' ? 'UPI' : 'Cash'}</span>
            <b>{o.total}</b>
          </div>
        </div>
        <div className="muted small" id="rcseen">
          {stale
            ? 'Not checked with the canteen just now: connect to the internet and reload.'
            : `Checked with the canteen ${age <= 1 ? 'just now' : age + ' s ago'}`}
        </div>
        {o.status === 'collected' && <div className="cn-rcstamp">{o.fulfil === 'delivery' ? 'DELIVERED' : 'COLLECTED'}</div>}
      </div>
      <div className="muted small cn-rchelp">
        Show this live screen at the counter. Staff check today's colour and the check code. Screenshots don't work: the clock stops and it says not live.
      </div>
    </div>
  );
}
// feedback once the food is collected / delivered: 1-5 stars for each item taken, an optional comment each, a note for the canteen
function Rate({ o, slug, k, reload }: { o: Order; slug: string; k: string; reload: () => Promise<void> }) {
  const { api, toast } = useHost();
  const mine = Object.fromEntries((o.ratings || []).map(r => [r.item_id, r]));
  const [edit, setEdit] = useState(false),
    [stars, setStars] = useState<Record<string, number>>(() => Object.fromEntries(Object.entries(mine).map(([id, r]) => [id, r.stars]))),
    [err, setErr] = useState(''),
    [busy, setBusy] = useState(false);
  if (o.status !== 'collected' || (!o.can_rate && !o.rated)) return null;
  if (o.rated && !edit)
    return (
      <div className="card cn-rate done" id="cnrate">
        <b>
          <Icon name="ccheck" size={18} /> Thanks for your feedback!
        </b>
        {o.items.map(it =>
          mine[it.id] ? (
            <div className="cn-item" key={it.id}>
              <span>
                {it.name}
                {mine[it.id].comment && (
                  <span className="muted small" style={{ display: 'block' }}>
                    “{mine[it.id].comment}”
                  </span>
                )}
              </span>
              <span className="cn-stars ro" aria-label={`${mine[it.id].stars} of 5 stars`}>
                {'★'.repeat(mine[it.id].stars)}
                <i>{'★'.repeat(5 - mine[it.id].stars)}</i>
              </span>
            </div>
          ) : null,
        )}
        {o.feedback_note && <p className="muted small">Your note: {o.feedback_note}</p>}
        {o.can_rate && (
          <button type="button" className="btn soft" id="cnrateedit" onClick={() => setEdit(true)}>
            Change my feedback
          </button>
        )}
      </div>
    );
  return (
    <form
      className="card cn-rate"
      id="cnrate"
      onSubmit={async e => {
        e.preventDefault();
        const f = e.currentTarget.elements as unknown as Record<string, HTMLInputElement>;
        setErr('');
        const items = o.items.filter(it => stars[it.id]).map(it => ({ id: it.id, stars: stars[it.id], comment: f['c_' + it.id]?.value || '' }));
        if (!items.length) return setErr('Tap the stars for at least one item');
        setBusy(true);
        try {
          await api(`/public/${slug}/canteen/orders/${o.id}/feedback`, { method: 'POST', body: { k, items, note: f.note.value } });
          setEdit(false);
          toast('Thanks for your feedback!');
          await reload();
        } catch (er) {
          setErr((er as Error).message);
        }
        setBusy(false);
      }}
    >
      <b>How was your food?</b>
      <p className="muted small">Rate each item you took. It helps the canteen know what to keep and what to fix.</p>
      {o.items.map(it => (
        <div className="cn-rit" key={it.id}>
          <div className="cn-in">
            <Thumb src={it.img} cls="sm" />
            <b>{it.name}</b>
          </div>
          <div className="cn-stars" role="radiogroup" aria-label={`Stars for ${it.name}`}>
            {[1, 2, 3, 4, 5].map(n => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={stars[it.id] === n}
                aria-label={`${n} star${n === 1 ? '' : 's'}`}
                data-star={n}
                data-it={it.id}
                className={(stars[it.id] || 0) >= n ? 'on' : ''}
                onClick={() => setStars(s => ({ ...s, [it.id]: n }))}
              >
                ★
              </button>
            ))}
          </div>
          <input name={'c_' + it.id} maxLength={300} placeholder={`Add a comment on ${it.name}`} defaultValue={mine[it.id]?.comment || ''} autoComplete="off" />
        </div>
      ))}
      <label>Anything else for the canteen?</label>
      <input name="note" maxLength={500} defaultValue={o.feedback_note || ''} placeholder="e.g. great taste, a bit cold" autoComplete="off" />
      <div className="err" id="cnrerr">
        {err}
      </div>
      <button className="btn primary big" disabled={busy}>
        <Icon name="check" size={18} /> Send feedback
      </button>
    </form>
  );
}
