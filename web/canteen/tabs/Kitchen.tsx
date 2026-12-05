// Kitchen: each paid order is a KOT (kitchen order ticket): items and quantities, start cooking, then ready. What is
// running low in the store, taking stock out of the store, and sold-out switches.
import { useEffect, useRef, useState } from 'react';
import { Dialog } from '../../shared/dialog.tsx';
import { Icon, Loading, cx } from '../../shared/desk.tsx';
import { useCanteen, kept } from '../App.tsx';
import { useAct, useTab } from '../data.ts';
import { chime, minsText, timeIST } from '../lib/core.ts';
import { sendPrint, type Order, type PrintCfg } from '../lib/print.ts';
import { StockDialog, TabError, Thumb, usePoll } from '../ui.tsx';

interface Kot extends Order {
  items: (Order['items'][number] & { img?: string | null; parts?: { qty: number; name: string }[] })[];
  print?: { section: string; status: string; error?: string }[];
}
interface KitchenData {
  name: string;
  kots: Kot[];
  done: (Order & { status_text: string })[];
  print: PrintCfg;
  sla?: { prep?: number };
  sections_on?: boolean;
  low?: { name: string; qty: number; unit: string; out?: boolean }[];
  take?: { id: string; name: string; qty: number; unit: string; recipe?: boolean }[] | null;
}
const age = (iso?: string | null) => Math.max(0, Math.round((Date.now() - Date.parse(iso || '')) / 6e4)) || 0; // no time known: 0, never NaN
export const fq = (n: number) => (Math.round(n * 1000) / 1000).toLocaleString('en-IN');

export function Kitchen() {
  const { head, can, setPrint } = useCanteen();
  const { api, toast, refresh } = useAct();
  const q = useTab<KitchenData>('kitchen', '/canteen/kitchen');
  const [stock, setStock] = useState(false),
    [take, setTake] = useState(false),
    [busy, setBusy] = useState<string | null>(null);
  usePoll(() => void q.refetch(), 8000);
  // a KOT that was not on the screen before: a chime and a note
  useEffect(() => {
    if (!q.data) return;
    const ids = q.data.kots.map(o => o.id),
      fresh = kept.kotSeen ? q.data.kots.filter(o => !kept.kotSeen!.includes(o.id)) : [];
    if (fresh.length) {
      chime();
      toast('New KOT in the kitchen');
    }
    kept.kotSeen = ids;
    setPrint(q.data.print, q.data.name);
  }, [q.data, toast, setPrint]);
  if (q.isLoading) return <Loading />;
  if (!q.data)
    return (
      <>
        {head}
        <TabError error={q.error} />
      </>
    );
  const k = q.data;
  const go = async (id: string, what: 'start' | 'ready') => {
    setBusy(id);
    try {
      await api(what === 'start' ? `/canteen/kitchen/${id}/start` : `/canteen/orders/${id}/ready`, { method: 'POST' });
      toast(what === 'start' ? 'Cooking' : 'Marked ready');
    } catch (e) {
      toast((e as Error).message);
    }
    setBusy(null);
    void refresh();
  };
  const reslip = async (id: string) => {
    setBusy(id);
    try {
      const r = await api<{ slips: number }>(`/canteen/orders/${id}/kot`, { method: 'POST' });
      toast(`Sent again to ${r.slips} section printer${r.slips === 1 ? '' : 's'}`);
    } catch (e) {
      toast((e as Error).message);
    }
    setBusy(null);
    void refresh();
  };
  return (
    <>
      {head}
      <div className="cn-kh">
        <b>{k.name} · Kitchen</b>
        <span className="muted small">
          {k.kots.length} KOT{k.kots.length === 1 ? '' : 's'} · refreshes by itself
        </span>
        {k.take && (
          <button
            type="button"
            className="btn soft"
            id="ktake"
            onClick={() => (k.take!.length ? setTake(true) : toast('The inventory has no stock items yet'))}
          >
            Take from store
          </button>
        )}
        {can.stock && (
          <button type="button" className="btn soft" id="kstock" onClick={() => setStock(true)}>
            Stock &amp; availability
          </button>
        )}
      </div>
      {!!k.low?.length && (
        <div className="cn-low" role="status">
          <Icon name="alert" size={15} /> <b>Running low in the store:</b>{' '}
          {k.low.map((i, n) => (
            <span key={n} className={cx('cn-lowi', i.out && 'out')}>
              {i.name} · {fq(i.qty)} {i.unit}
              {i.out ? ' · out' : ''}
            </span>
          ))}
        </div>
      )}
      <div className="cn-kots">
        {k.kots.length ? (
          k.kots.map(o => {
            const failed = o.print?.some(p => p.status === 'failed');
            return (
              <div
                key={o.id}
                className={cx(
                  'card cn-kot',
                  o.kot_started_at ? 'cooking' : 'new',
                  age(o.accepted_at || o.paid_at || o.created_at) > (k.sla?.prep || 15) && 'late',
                )}
                data-tk={o.token_no}
              >
                <div className="cn-koth">
                  <b>KOT {o.token}</b>
                  <span>
                    {o.fulfil === 'delivery' ? (
                      <>
                        <Icon name="pin" size={13} /> Delivery
                      </>
                    ) : (
                      'Pickup'
                    )}
                  </span>
                  <span className="cn-age">{minsText(age(o.accepted_at || o.paid_at || o.created_at))}</span>
                </div>
                <table className="cn-ktab">
                  <tbody>
                    {o.items.map((i, n) => (
                      <tr key={n}>
                        <td className="q">{i.qty}</td>
                        <td>
                          <Thumb src={i.img} cls="sm" />
                          {i.name}
                          {i.booked && <span className="cn-oos"> was out of stock</span>}
                          {!!i.parts?.length && <div className="muted small">{i.parts.map(p => `${p.qty * i.qty} × ${p.name}`).join(' · ')}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {o.note && (
                  <div className="cn-note">
                    <Icon name="pencil" size={13} /> {o.note}
                  </div>
                )}
                <div className="muted small">
                  {o.name} · paid {o.accepted_at ? timeIST(o.accepted_at) : ''}
                </div>
                <div className="fact">
                  {o.kot_started_at ? (
                    <button type="button" className="btn primary" data-k="ready" data-id={o.id} disabled={busy === o.id} onClick={() => void go(o.id, 'ready')}>
                      <Icon name="bell" /> {o.fulfil === 'delivery' ? 'Ready · packed' : 'Ready'}
                    </button>
                  ) : (
                    <button type="button" className="btn primary" data-k="start" data-id={o.id} disabled={busy === o.id} onClick={() => void go(o.id, 'start')}>
                      <Icon name="play" /> Start cooking
                    </button>
                  )}
                  {k.sections_on ? (
                    <button
                      type="button"
                      className={cx('btn', failed && 'danger')}
                      data-reslip={o.id}
                      aria-label={`Print KOT ${o.token} again on the section printers`}
                      disabled={busy === o.id}
                      onClick={() => void reslip(o.id)}
                    >
                      {failed ? 'Reprint' : 'Print again'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      data-print={o.id}
                      aria-label={`Print KOT ${o.token}`}
                      onClick={() => void sendPrint(api, toast, 'kot', o, k.name, k.print, true)}
                    >
                      Print
                    </button>
                  )}
                </div>
                {k.sections_on && !!o.print?.length && (
                  <div className="cn-slips">
                    {o.print.map((p, n) => (
                      <span key={n} className={`cn-slip ${p.status}`} title={p.error || ''}>
                        <Icon name={p.status === 'printed' ? 'check' : p.status === 'failed' ? 'alert' : 'clock'} size={12} /> {p.section}
                        {p.status === 'failed' ? ' · printer failed' : p.status === 'printed' ? '' : ' · printing…'}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        ) : (
          <div className="card empty" style={{ gridColumn: '1/-1' }}>
            <span className="et">No KOTs right now</span>
            <span>Paid orders appear here as soon as the counter confirms the payment.</span>
          </div>
        )}
      </div>
      <details className="card cn-done" open={kept.openDone} onToggle={e => (kept.openDone = (e.target as HTMLDetailsElement).open)}>
        <summary>
          <b>Done in the last 2 hours</b> · {k.done.length}
        </summary>
        {k.done.length ? (
          k.done.map(o => (
            <div className="cn-item" key={o.id}>
              <span>
                <span className={`cn-tk sm s-${o.status}`}>{o.token}</span> {o.items.map(i => `${i.qty}× ${i.name}`).join(', ')}
              </span>
              <span className="muted small">{o.status_text}</span>
            </div>
          ))
        ) : (
          <p className="muted small">Nothing yet.</p>
        )}
      </details>
      {stock && (
        <StockDialog
          onClose={() => {
            setStock(false);
            void refresh();
          }}
        />
      )}
      {take && k.take && <TakeDialog items={k.take} onClose={() => setTake(false)} />}
    </>
  );
}
// what the kitchen takes out of the store (oil, gas, vegetables…): the inventory goes down at once and keeps who took it
function TakeDialog({ items, onClose }: { items: NonNullable<KitchenData['take']>; onClose: () => void }) {
  const { api, toast, refresh } = useAct();
  const [id, setId] = useState(''),
    [err, setErr] = useState('');
  const qty = useRef<HTMLInputElement>(null),
    note = useRef<HTMLInputElement>(null),
    it = items.find(i => i.id === id);
  return (
    <Dialog
      onClose={onClose}
      ok="Take out"
      error={err}
      onSubmit={async f => {
        try {
          if (!it) throw new Error('Pick a stock item');
          const q = Number(String(qty.current!.value).replace(/,/g, ''));
          if (!(q > 0)) throw new Error('Enter how much (more than 0)');
          if (q > it.qty + 1e-9) throw new Error(`Only ${fq(it.qty)} ${it.unit} in stock. Ask the store to count it if that is wrong.`);
          const n = note.current!.value.trim();
          await api(`/canteen/inventory/${it.id}/move`, { method: 'POST', body: { kind: 'use', qty: q, note: 'Kitchen' + (n ? ': ' + n : '') } });
          toast(`Took ${fq(q)} ${it.unit} ${it.name}`);
          void refresh();
          (f.closest('dialog') as HTMLDialogElement).close();
        } catch (e) {
          setErr((e as Error).message);
        }
      }}
    >
      <h3>Take from store</h3>
      <p className="muted small">What the kitchen takes out of the store (oil, gas, vegetables…). The inventory goes down at once and keeps who took it.</p>
      <label htmlFor="ktinv">Stock item</label>
      <select id="ktinv" name="inv" required value={id} onChange={e => setId(e.target.value)}>
        <option value="">Pick an item…</option>
        {items.map(i => (
          <option key={i.id} value={i.id}>
            {i.name} · {fq(i.qty)} {i.unit} in stock
          </option>
        ))}
      </select>
      <div className="cn-warn" id="ktrec" hidden={!it?.recipe}>
        <Icon name="alert" size={14} /> Orders already take this item out by their recipe. Take it out here only for what the recipes don't cover, or it is
        counted twice.
      </div>
      <label htmlFor="ktqty">
        How much{' '}
        <span className="muted small" id="ktunit">
          {it ? `(${it.unit})` : ''}
        </span>
      </label>
      <input id="ktqty" name="qty" inputMode="decimal" required autoComplete="off" ref={qty} />
      <label htmlFor="ktnote">
        Note <span className="muted small">(optional)</span>
      </label>
      <input id="ktnote" name="note" maxLength={150} placeholder="e.g. for the lunch curry" ref={note} />
    </Dialog>
  );
}
