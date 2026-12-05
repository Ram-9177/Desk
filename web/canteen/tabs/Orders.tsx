// Orders: open or close the canteen for the day, the board (waiting for payment, in the kitchen, ready, out for
// delivery) as small cards; a tap opens the whole order with its buttons (take the payment, ready, collected, reject).
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Dialog } from '../../shared/dialog.tsx';
import { Icon, Loading, cx } from '../../shared/desk.tsx';
import { useCanteen, kept } from '../App.tsx';
import { useAct, useTab } from '../data.ts';
import { hoursText, rupees, timeIST, type Hours } from '../lib/core.ts';
import { sendPrint, type Order, type PrintCfg } from '../lib/print.ts';
import { TabError, usePoll } from '../ui.tsx';

interface OrdersData {
  name: string;
  open: boolean;
  orders: (Order & { status_text?: string })[];
  print: PrintCfg;
  upi?: { id: string } | null;
  sla?: { prep?: number; delivery?: number };
  state?: { accepting: boolean; hours?: Hours };
  today_check?: { color: string; hex: string };
}
const REASONS = ['Payment not received', 'Item sold out', 'Canteen closing', 'Too many orders right now', 'Not collected', 'Could not deliver'];
const qtyOf = (o: Order) => o.items.reduce((n, i) => n + i.qty, 0);

export function Orders() {
  const { head, can, setPrint, upiCheck } = useCanteen();
  const { api, toast, refresh, act } = useAct();
  const q = useTab<OrdersData>('orders', '/canteen/orders');
  const [find, setFind] = useState(kept.S_find),
    [open, setOpen] = useState<string | null>(null),
    [reject, setReject] = useState<{ id: string } | null>(null);
  usePoll(
    () => void q.refetch(),
    10000,
    () => document.activeElement?.id === 'cnfind',
  );
  useEffect(() => {
    if (q.data) setPrint(q.data.print, q.data.name);
  }, [q.data, setPrint]);
  if (q.isLoading) return <Loading />;
  if (!q.data)
    return (
      <>
        {head}
        <TabError error={q.error} />
      </>
    );
  const d = q.data,
    by = (s: string[]) => d.orders.filter(o => s.includes(o.status)),
    late = (o: Order) =>
      (o.status === 'accepted' && o.accepted_at && (Date.now() - Date.parse(o.accepted_at)) / 6e4 > (d.sla?.prep || 15)) ||
      (o.status === 'out' && o.out_at && (Date.now() - Date.parse(o.out_at)) / 6e4 > (d.sla?.delivery || 20));
  const done = by(['collected', 'rejected', 'cancelled']),
    pend = by(['placed', 'accepted', 'ready', 'out']).length;
  const shown = (o: Order) => !find || +o.token_no === +find;
  const Mini = ({ o }: { o: Order }) => (
    <button
      type="button"
      className={cx('card cn-om', `s-${o.status}`, late(o) && 'late')}
      data-open={o.id}
      data-tk={o.token_no}
      hidden={!shown(o)}
      aria-haspopup="dialog"
      aria-label={`Order ${o.token}, ${o.name}, ${o.total}: open`}
      onClick={() => flushSync(() => setOpen(o.id))} // at once: the order opens in the same tap
    >
      <span className={`cn-tk s-${o.status}`}>{o.token}</span>
      <span className="cn-omn">
        <b>{o.name}</b>
        <small>
          {timeIST(o.created_at)}
          {o.earlier ? ' · ' + new Date(o.day + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : ''} ·{' '}
          {qtyOf(o)} item
          {qtyOf(o) === 1 ? '' : 's'}
        </small>
      </span>
      <b className="cn-amt">{o.total}</b>
      <span className="cn-omb">
        <span className={`cn-b ${o.pay_status}`}>
          {o.pay_mode === 'upi' ? 'UPI' : 'Cash'} · {o.pay_status === 'paid' ? 'paid' : o.pay_status === 'claimed' ? 'check UTR' : 'not paid'}
        </span>
        {o.fulfil === 'delivery' && (
          <span className="cn-b del">
            <Icon name="pin" size={11} /> Delivery
          </span>
        )}
        {o.channel === 'counter' && <span className="cn-b ctr">Counter</span>}
        {o.kot_started_at && o.status === 'accepted' && <span className="cn-b paid">Cooking</span>}
        {late(o) && <span className="cn-b unpaid">Late</span>}
        {o.has_booked && o.status === 'placed' && (
          <span className="cn-b unpaid">
            <Icon name="alert" size={11} /> Out of stock
          </span>
        )}
        {o.note && (
          <span className="cn-b" title={o.note}>
            <Icon name="pencil" size={11} /> Note
          </span>
        )}
      </span>
    </button>
  );
  const col = (t: string, list: Order[], empty: string) => (
    <section className="cn-col">
      <h3>
        {t} <span className="cnt">{list.length}</span>
      </h3>
      {list.length ? list.map(o => <Mini key={o.id} o={o} />) : <p className="muted small">{empty}</p>}
    </section>
  );
  const openOrder = open && d.orders.find(o => o.id === open);
  return (
    <>
      {head}
      <div className={cx('card cn-openbar', d.open && 'on')}>
        <div className="cn-ob">
          <div className="cn-obh">
            <span className="cn-obi">
              <Icon name={d.open ? 'ccheck' : 'clock'} size={18} />
            </span>
            <span className="cn-obt">
              <b className="cn-obn">{d.name}</b>
              <span className="cn-obs">{d.open ? 'Open today' : 'Closed'}</span>
            </span>
          </div>
          <div className="muted small">
            {d.open && d.state && !d.state.accepting ? 'Opened, but outside the canteen timings: students can order once the timings allow. ' : ''}
            {d.state?.hours ? hoursText(d.state.hours) + ' · ' : ''}
            {d.open
              ? 'Students can order now. Mark items sold out with the Stock button.'
              : 'Open the canteen to start taking orders. Sold-out marks reset each new day.'}
          </div>
          {d.today_check && (
            <div className="cn-todayck" style={{ ['--ck' as string]: d.today_check.hex }}>
              <i aria-hidden="true" />
              <span>Today's receipt colour</span>
              <b>{d.today_check.color}</b>
            </div>
          )}
        </div>
        <input
          id="cnfind"
          className="cn-find"
          inputMode="numeric"
          placeholder="Find token, e.g. 47"
          aria-label="Find token"
          value={find}
          onChange={e => {
            kept.S_find = e.target.value.replace(/\D/g, '');
            setFind(kept.S_find);
          }}
          onKeyDown={e => {
            if (e.key !== 'Enter') return;
            const hit = d.orders.filter(o => ['placed', 'accepted', 'ready', 'out'].includes(o.status) && shown(o));
            if (hit.length === 1) setOpen(hit[0].id); // a token typed in Find opens that order when it is the only one left
          }}
        />
        {can.openclose && (
          <button
            type="button"
            className={cx('btn', !d.open && 'primary')}
            id="cnopen"
            onClick={() => {
              if (
                d.open &&
                !confirm(
                  `Close the canteen? Students can no longer place orders.${pend ? ` ${pend} order${pend === 1 ? ' is' : 's are'} still in progress: you can still finish ${pend === 1 ? 'it' : 'them'}.` : ''}`,
                )
              )
                return;
              void act(() => api(d.open ? '/canteen/close' : '/canteen/open', { method: 'POST' }), d.open ? 'Canteen closed' : 'Canteen open for today');
            }}
          >
            {d.open ? 'Close for today' : 'Open canteen for the day'}
          </button>
        )}
      </div>
      <div className="cn-board">
        {col('Waiting for payment', by(['placed']).reverse(), 'Nobody waiting to pay')}
        {col('In the kitchen', by(['accepted']).reverse(), 'Nothing being prepared')}
        {col('Ready', by(['ready']).reverse(), 'Nothing waiting')}
        {col('Out for delivery', by(['out']).reverse(), 'No deliveries on the way')}
      </div>
      <details className="card cn-done" open={kept.openDone} onToggle={e => (kept.openDone = (e.target as HTMLDetailsElement).open)}>
        <summary>
          <b>Done today</b> · {done.length} ({by(['collected']).length} collected)
        </summary>
        {done.length ? (
          done.map(o => (
            <div className="cn-item" key={o.id}>
              <span>
                <span className={`cn-tk sm s-${o.status}`}>{o.token}</span> {o.name} · {o.items.map(i => `${i.qty}× ${i.name}`).join(', ')}
              </span>
              <span className="muted small">
                {o.status === 'rejected'
                  ? ['paid', 'claimed'].includes(o.pay_status)
                    ? 'Rejected · refund ' + o.total
                    : 'Rejected'
                  : o.status === 'cancelled'
                    ? o.reject_reason || 'Cancelled by student'
                    : o.total + (o.fulfil === 'delivery' ? ' · delivered' : '')}
              </span>
            </div>
          ))
        ) : (
          <p className="muted small">Nothing yet.</p>
        )}
      </details>
      {openOrder && (
        <OrderDialog
          o={openOrder}
          d={d}
          onClose={() => setOpen(null)}
          onReject={id => {
            setOpen(null);
            setReject({ id });
          }}
          upiCheck={upiCheck}
        />
      )}
      {reject && (
        <RejectDialog
          onClose={() => setReject(null)}
          send={async reason => {
            await api(`/canteen/orders/${reject.id}/rejected`, { method: 'POST', body: { reason } });
            toast('Order rejected');
            void refresh();
          }}
        />
      )}
    </>
  );
}

// the whole order, with what can be done next
function OrderDialog({
  o,
  d,
  onClose,
  onReject,
  upiCheck,
}: {
  o: Order;
  d: OrdersData;
  onClose: () => void;
  onReject: (id: string) => void;
  upiCheck: ReturnType<typeof useCanteen>['upiCheck'];
}) {
  const { can } = useCanteen();
  const { api, toast, refresh } = useAct();
  const ref = useRef<HTMLDialogElement>(null),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    const el = ref.current!;
    if (!el.open) el.showModal?.();
    return () => el.close?.();
  }, []);
  const close = () => ref.current?.close();
  const print = (kind: 'bill' | 'kot') => sendPrint(api, toast, kind, o, d.name, d.print, true).then(() => void refresh());
  const kot = async () => {
    if (!d.print.sections) return print('kot');
    try {
      const r = await api<{ slips: number }>(`/canteen/orders/${o.id}/kot`, { method: 'POST' });
      toast(`KOT sent to ${r.slips} section printer${r.slips === 1 ? '' : 's'}`);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  // a step of the order (payment taken → kitchen, ready, out, collected)
  const step = async (a: string, pm?: string) => {
    if (
      a === 'accepted' &&
      o.has_booked &&
      !confirm('This order has out-of-stock items. Can the kitchen make them? If not, press Cancel and reject the order.')
    )
      return;
    let body: Record<string, unknown> = {};
    if (a === 'accepted' && pm === 'upi') {
      const ok = await upiCheck(o.total_paise, d.upi?.id || '', o.upi_ref || '', o.id);
      if (!ok) return;
      body = { pay_mode: 'upi', upi_ref: ok.ref };
    } else if (a === 'accepted') {
      if (!confirm(`Did you receive ${o.total} in cash? The order goes to the kitchen.`)) return;
      body = { pay_mode: 'cash' };
    }
    setBusy(true);
    try {
      const r = await api<Order>(`/canteen/orders/${o.id}/${a}`, { method: 'POST', body });
      close();
      if (a === 'accepted') {
        if (d.print.auto_bill && can.print_bill) await sendPrint(api, toast, 'bill', r, d.name, d.print);
        if (d.print.kot_to !== 'none' && (can.print_bill || can.kitchen)) await sendPrint(api, toast, 'kot', r, d.name, d.print);
      }
    } catch (e) {
      toast((e as Error).message);
    }
    setBusy(false);
    void refresh();
  };
  const rej = (t: string) =>
    can.reject ? (
      <button type="button" className="btn danger" data-a="rejected" data-id={o.id} onClick={() => onReject(o.id)}>
        {t}
      </button>
    ) : null;
  // an online order is paid by UPI (one placed as cash before that rule can still be closed as cash); the counter takes both
  const modes = (o.channel === 'counter' || o.pay_mode === 'cash' ? ['cash', ...(d.upi || o.pay_mode === 'upi' ? ['upi'] : [])] : ['upi']).sort(
    (x, y) => +(y === o.pay_mode) - +(x === o.pay_mode),
  );
  return (
    <dialog ref={ref} className="cn-odlg" aria-label={`Order ${o.token}`} onClose={onClose} onClick={e => e.target === ref.current && close()}>
      <button type="button" className="iconbtn cn-odx" aria-label="Close" onClick={close}>
        <Icon name="x" size={18} />
      </button>
      <div className={`card cn-oc s-${o.status}`} data-tk={o.token_no}>
        <div className="cn-oh">
          <span className={`cn-tk s-${o.status}`}>{o.token}</span>
          <div>
            <b>{o.name}</b>
            {o.earlier && <span className="cn-so"> from {o.day}</span>}
            <div className="muted small">
              {timeIST(o.created_at)}
              {o.phone ? ' · ' + o.phone : ''}
            </div>
          </div>
          <b className="cn-amt">{o.total}</b>
        </div>
        <div className="cn-sum">
          <span>
            <small>Order</small>
            <b>{o.token}</b>
          </span>
          <span>
            <small>Amount</small>
            <b>{o.total}</b>
          </span>
          {o.pay_status === 'paid' && o.check_code && (
            <span>
              <small>Check</small>
              <b className="mono">{o.check_code}</b>
            </span>
          )}
          <span>
            <small>{o.pay_mode === 'upi' ? 'UTR' : 'Payment'}</small>
            <b className="mono">{o.pay_mode === 'upi' ? o.upi_ref || '—' : 'Cash'}</b>
          </span>
        </div>
        {o.has_booked && o.status === 'placed' && (
          <div className="cn-warn">
            <Icon name="alert" size={14} /> Has out-of-stock items: confirm you can make them before sending to the kitchen.
          </div>
        )}
        <div className="cn-badges">
          {o.channel === 'counter' && <span className="cn-b ctr">Counter</span>}
          <span className={`cn-b ${o.pay_status}`}>
            {o.pay_mode === 'upi' ? 'UPI' : 'Cash'} · {o.pay_status === 'paid' ? 'paid' : o.pay_status === 'claimed' ? `ref ${o.upi_ref}` : 'not paid yet'}
          </span>
          {o.fulfil === 'delivery' ? (
            <span className="cn-b del">
              <Icon name="pin" size={12} /> {o.deliver_to}
            </span>
          ) : (
            <span className="cn-b">Pickup</span>
          )}
        </div>
        <table className="cn-itab">
          <thead>
            <tr>
              <th>Item</th>
              <th>Qty</th>
              <th>Amount</th>
            </tr>
          </thead>
          <tbody>
            {o.items.map((i, k) => (
              <tr key={k}>
                <td>
                  {i.name}
                  {i.booked && <span className="cn-oos"> out of stock</span>}
                </td>
                <td>{i.qty}</td>
                <td>{rupees(i.qty * i.price_paise)}</td>
              </tr>
            ))}
            {!!o.delivery_fee_paise && (
              <tr>
                <td>Delivery</td>
                <td />
                <td>{rupees(o.delivery_fee_paise)}</td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr>
              <td>Total</td>
              <td>{qtyOf(o)}</td>
              <td>{o.total}</td>
            </tr>
          </tfoot>
        </table>
        {o.kot_started_at && o.status === 'accepted' && (
          <div className="cn-b paid" style={{ marginTop: 6, display: 'inline-flex' }}>
            Kitchen is cooking
          </div>
        )}
        {o.status === 'accepted' && o.accepted_at && (Date.now() - Date.parse(o.accepted_at)) / 6e4 > (d.sla?.prep || 15) && (
          <div className="cn-b unpaid" style={{ marginTop: 6, display: 'inline-flex' }}>
            Past the {d.sla?.prep || 15}-min kitchen target
          </div>
        )}
        {o.status === 'out' && o.out_at && (Date.now() - Date.parse(o.out_at)) / 6e4 > (d.sla?.delivery || 20) && (
          <div className="cn-b unpaid" style={{ marginTop: 6, display: 'inline-flex' }}>
            Past the {d.sla?.delivery || 20}-min delivery target
          </div>
        )}
        {o.note && (
          <div className="cn-note">
            <Icon name="pencil" size={13} /> {o.note}
          </div>
        )}
        {o.status === 'rejected' && <div className="muted small">Rejected: {o.reject_reason}</div>}
        {can.print_bill && o.pay_status === 'paid' && !['rejected', 'cancelled'].includes(o.status) && (
          <p className="cn-prow">
            <button type="button" className="btn" data-bill={o.id} onClick={() => void print('bill')}>
              <Icon name="file" size={15} /> {o.bill_prints ? 'Reprint bill' : 'Print bill'}
            </button>
            <button type="button" className="btn" data-kotp={o.id} onClick={() => void kot()}>
              KOT
            </button>
          </p>
        )}
        {o.status === 'placed' && o.pay_status === 'claimed' && (
          <div className="cn-warn" style={{ display: 'block' }}>
            <Icon name="alert" size={14} /> The student says they paid by UPI: UTR <b className="mono">{o.upi_ref}</b>. Check the canteen's UPI app before you
            approve.
          </div>
        )}
        <div className="fact">
          {o.status === 'placed' ? (
            <>
              {can.pay &&
                modes.map((pm, k) => (
                  <button
                    key={pm}
                    type="button"
                    className={cx('btn', !k && 'primary')}
                    data-a="accepted"
                    data-pm={pm}
                    data-id={o.id}
                    disabled={busy}
                    onClick={() => void step('accepted', pm)}
                  >
                    <Icon name="check" /> {pm === 'cash' ? 'Cash received' : o.pay_status === 'claimed' ? 'UPI checked' : 'UPI received'} · to kitchen
                  </button>
                ))}
              {rej('Reject')}
            </>
          ) : o.status === 'accepted' ? (
            <>
              {can.ready && (
                <button type="button" className="btn primary" data-a="ready" data-id={o.id} disabled={busy} onClick={() => void step('ready')}>
                  <Icon name="bell" /> {o.fulfil === 'delivery' ? 'Packed' : 'Mark ready'}
                </button>
              )}
              {rej('Reject')}
            </>
          ) : o.status === 'ready' ? (
            <>
              {can.handover &&
                (o.fulfil === 'delivery' ? (
                  <button type="button" className="btn primary" data-a="out" data-id={o.id} disabled={busy} onClick={() => void step('out')}>
                    <Icon name="send" /> Out for delivery
                  </button>
                ) : (
                  <button type="button" className="btn primary" data-a="collected" data-id={o.id} disabled={busy} onClick={() => void step('collected')}>
                    <Icon name="ccheck" /> Collected
                  </button>
                ))}
              {rej('Not collected')}
            </>
          ) : o.status === 'out' ? (
            <>
              {can.handover && (
                <button type="button" className="btn primary" data-a="collected" data-id={o.id} disabled={busy} onClick={() => void step('collected')}>
                  <Icon name="ccheck" /> Delivered
                </button>
              )}
              {rej('Not delivered')}
            </>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}
function RejectDialog({ onClose, send }: { onClose: () => void; send: (reason: string) => Promise<void> }) {
  const [err, setErr] = useState(''),
    box = useRef<HTMLTextAreaElement>(null);
  return (
    <Dialog
      onClose={onClose}
      ok="Save"
      error={err}
      onSubmit={async f => {
        try {
          await send(box.current!.value);
          (f.closest('dialog') as HTMLDialogElement).close();
        } catch (e) {
          setErr((e as Error).message);
        }
      }}
    >
      <h3>Reject order</h3>
      <p className="muted small">The student sees this reason and gets an email.</p>
      <div className="cn-chips">
        {REASONS.map(r => (
          <button key={r} type="button" className="tab" data-r={r} onClick={() => (box.current!.value = r)}>
            {r}
          </button>
        ))}
      </div>
      <label htmlFor="cnrr">Reason</label>
      <textarea id="cnrr" name="reason" required minLength={3} maxLength={200} ref={box} />
    </Dialog>
  );
}
