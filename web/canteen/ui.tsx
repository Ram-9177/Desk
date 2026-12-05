// Pieces the canteen desk tabs share: photos and veg marks, the refresh loop, the stock switches, the printer-station
// button and dialog, the UPI payment check at the counter, and what a tab says when it cannot load.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useHost } from '../shared/host.tsx';
import { Dialog } from '../shared/dialog.tsx';
import { Icon, cx } from '../shared/desk.tsx';
import { left, ls, rupees } from './lib/core.ts';
import {
  ST_KEY,
  billHtml,
  kotHtml,
  onStation,
  printHtml,
  startFile,
  startStation,
  station,
  stationStats,
  stopStation,
  type Order,
  type PrintCfg,
} from './lib/print.ts';

export const Thumb = ({ src, cls = '' }: { src?: string | null; cls?: string }) => {
  const [gone, setGone] = useState(false);
  return src && !gone ? <img className={cx('cn-th', cls)} src={src} alt="" loading="lazy" onError={() => setGone(true)} /> : null;
};
export const VegDot = ({ v }: { v: boolean | number }) => (
  <i className={cx('cn-veg', v ? 'v' : 'nv')} title={v ? 'Veg' : 'Non-veg'} aria-label={v ? 'Veg' : 'Non-veg'} />
);
// run fn every ms while the page is in front, unless a dialog is open or `hold()` says to wait (someone typing)
export function usePoll(fn: () => void, ms: number, hold: () => boolean = () => false) {
  const f = useRef(fn),
    h = useRef(hold);
  f.current = fn;
  h.current = hold;
  useEffect(() => {
    const t = setInterval(() => {
      if (!document.hidden && !document.querySelector('dialog[open]') && !h.current()) f.current();
    }, ms);
    return () => clearInterval(t);
  }, [ms]);
}
// a screen that fails says why in plain words; after an update the usual cause is a server that was not restarted
export function TabError({ error }: { error: unknown }) {
  const [v, setV] = useState<{ restart_needed?: boolean; on_disk?: string; commit?: string } | null | undefined>(undefined);
  useEffect(() => {
    fetch('/api/version', { cache: 'no-store' })
      .then(r => r.json())
      .then(setV, () => setV(null));
  }, []);
  const e = error as Error,
    stale = v?.restart_needed || e instanceof TypeError;
  if (v === undefined) return null;
  return stale ? (
    <div className="card cn-warn" style={{ display: 'block' }}>
      <b>This screen could not load.</b>{' '}
      {v?.restart_needed
        ? `The server has new code (${v.on_disk}) but is still running the old version (${v.commit}).`
        : 'The server may be running an older version than this page.'}
      <div style={{ marginTop: 6 }}>
        On the server, in the app folder, run <code>npm ci --omit=dev</code> and then <code>pm2 restart one-desk</code>, then reload this page.
      </div>
      <div className="muted small" style={{ marginTop: 4 }}>
        Details: {e?.message}
      </div>
    </div>
  ) : (
    <p className="err">{e?.message}</p>
  );
}

// ---------- sold out / available, during the shift ----------
interface StockRow {
  id: string;
  name: string;
  available: number;
  sold_out: boolean | number;
  sold_out_by?: string;
}
export function StockDialog({ onClose }: { onClose: () => void }) {
  const { api, toast } = useHost();
  const [list, setList] = useState<StockRow[] | null>(null);
  useEffect(() => {
    api<StockRow[]>('/canteen/stock').then(setList, e => {
      toast(e.message);
      onClose();
    });
  }, [api, toast, onClose]);
  if (!list) return null;
  const flip = async (i: StockRow, what: 'available' | 'sold_out', on: boolean) => {
    setList(l => l!.map(x => (x.id === i.id ? { ...x, [what]: what === 'available' ? (on ? 1 : 0) : on } : x)));
    try {
      const r = await api<{ short?: string[] }>(`/canteen/items/${i.id}/stock`, { method: 'POST', body: { [what]: on } });
      if (what === 'available') toast(on ? 'Available again' : 'Unavailable: nobody can order it until it is switched back');
      else
        toast(
          on
            ? 'Marked sold out'
            : r?.short?.length
              ? `Back in stock, but the store is short: ${r.short.join('; ')}. Stock in or count it, or it goes sold out again with the next stock change.`
              : 'Back in stock',
        );
    } catch (e) {
      setList(l => l!.map(x => (x.id === i.id ? i : x)));
      toast((e as Error).message);
    }
  };
  return (
    <Dialog onClose={onClose} ok="Save" close="Cancel" onSubmit={async f => (f.closest('dialog') as HTMLDialogElement).close()}>
      <h3>Stock</h3>
      <p className="muted small">
        <b>Sold out</b>: run out for today; resets when the canteen opens on a new day (students can still book it). <b>Available</b> off: nobody can order it,
        online or here, until it is switched back on.
      </p>
      <div className="cn-stock">
        {list.length ? (
          list.map(i => (
            <div className="cn-strow" key={i.id}>
              <span className="cn-stn">
                {i.name}
                {i.sold_out_by === 'stock' && <span className="muted small"> · store out</span>}
              </span>
              <label className="chk cn-sw">
                <input type="checkbox" data-aid={i.id} checked={i.available !== 0} onChange={e => void flip(i, 'available', e.target.checked)} /> Available
              </label>
              <label className="chk cn-sw">
                <input type="checkbox" data-sid={i.id} checked={!!i.sold_out} onChange={e => void flip(i, 'sold_out', e.target.checked)} /> Sold out
              </label>
            </div>
          ))
        ) : (
          <p className="muted small">No items on the menu.</p>
        )}
      </div>
    </Dialog>
  );
}

// ---------- the print station ----------
const useStation = () =>
  useSyncExternalStore(
    onStation,
    () => JSON.stringify([station(), stationStats.last, stationStats.done]),
    () => '',
  );
export function StationButton({ onOpen }: { onOpen: () => void }) {
  useStation();
  const st = station(),
    bad = st && stationStats.last && !stationStats.last.ok;
  return (
    <button type="button" className={cx('btn soft cn-stbtn', st && (bad ? 'bad' : 'on'))} id="cnstation" aria-haspopup="dialog" onClick={onOpen}>
      <Icon name="printer" /> {st ? `${st.role === 'counter' ? 'Counter' : 'Kitchen'} printer${bad ? ' · offline' : ' · on'}` : 'Printer on this computer'}
    </button>
  );
}
function StationState() {
  useStation();
  const st = station(),
    last = stationStats.last;
  if (!st) return <>This computer is not a printer station.</>;
  if (!last) return <>Starting…</>;
  if (!last.ok) return <span className="err">Can't reach ONE Desk: {last.error || ''}. Retrying…</span>;
  const other = st.role === 'counter' ? last.other?.kitchen : last.other?.counter;
  return (
    <>
      On · checked {new Date(last.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })} · printed {stationStats.done} here
      {last.kot_to === 'kitchen' && st.role === 'counter' && !other && (
        <>
          <br />
          <span className="err">No kitchen printer is on: KOTs wait until the kitchen computer opens its canteen screen.</span>
        </>
      )}
    </>
  );
}
const TEST_ORDER = (): Order => ({
  id: 'test',
  token: '#000',
  token_no: 0,
  name: 'Printer test',
  cashier: '',
  bill_no: 'TEST',
  status: 'accepted',
  created_at: new Date().toISOString(),
  paid_at: new Date().toISOString(),
  accepted_at: new Date().toISOString(),
  channel: 'counter',
  service: 'takeaway',
  items: [{ name: 'Test item (not a sale)', qty: 1, price_paise: 100 }],
  total: '₹1',
  total_paise: 100,
  pay_mode: 'cash',
  pay_status: 'paid',
  note: 'printer test',
});
export function StationDialog({ pr, name, onClose }: { pr: PrintCfg; name: string; onClose: () => void }) {
  const { api, toast } = useHost();
  const st = station(),
    cur = st?.role || '';
  const [role, setRole] = useState<string>(cur);
  return (
    <Dialog
      onClose={onClose}
      ok="Save"
      onSubmit={async () => {
        if (role) {
          ls.set(ST_KEY, { role, tid: localStorage.getItem('tid') || '', since: cur === role ? st?.since : null });
          stationStats.last = null;
          startStation(api);
          toast(`This computer is now the ${role} printer`);
        } else {
          try {
            localStorage.removeItem(ST_KEY);
          } catch {
            /* private mode */
          }
          stopStation();
          toast('This computer is no longer a printer');
        }
        stationStats.done += 0;
      }}
    >
      <h3>Printer on this computer</h3>
      <p className="muted small">
        Make the computer at the counter and the one in the kitchen <b>print stations</b>. They print by themselves the moment an order is paid: nobody presses
        Print, and no print window. Phones and other screens send their prints there.
      </p>
      <div className="cn-strole">
        <label className="chk">
          <input type="radio" name="role" value="counter" checked={role === 'counter'} onChange={() => setRole('counter')} />{' '}
          <span>
            <b>Counter printer</b>
            <span className="muted small">Bills{pr.kot_to === 'counter' ? ' and KOTs (one printer)' : ''}</span>
          </span>
        </label>
        <label className="chk">
          <input type="radio" name="role" value="kitchen" checked={role === 'kitchen'} onChange={() => setRole('kitchen')} />{' '}
          <span>
            <b>Kitchen printer</b>
            <span className="muted small">
              KOTs
              {pr.kot_to === 'kitchen'
                ? ''
                : ' you print by hand (Set up → printing says KOTs print ' + (pr.kot_to === 'counter' ? 'at the counter' : 'nowhere') + ')'}
            </span>
          </span>
        </label>
        <label className="chk">
          <input type="radio" name="role" value="" checked={!role} onChange={() => setRole('')} />{' '}
          <span>
            <b>Not a printer</b>
            <span className="muted small">Prints from this screen go to the stations</span>
          </span>
        </label>
      </div>
      <div className="card cn-stsetup">
        <b>Once per computer: print with no print window</b>
        <ol className="small">
          <li>
            Make the receipt printer this computer's <b>default printer</b> (Windows: Settings → Bluetooth &amp; devices → Printers &amp; scanners; turn off
            “Let Windows manage my default printer”).
          </li>
          <li>
            Download the start file, put it on the desktop (and in the Startup folder to open by itself), and open it. It opens this canteen screen in its own
            window that prints straight to the default printer.
          </li>
          <li>
            In that window, sign in, open the canteen and pick the same printer here again. Then press <b>Test print</b>: a slip should come out with no print
            window.
          </li>
        </ol>
        <p className="row">
          <button type="button" className="btn soft" data-sf="chrome" onClick={() => startFile('chrome', role || 'counter')}>
            <Icon name="download" size={15} /> Start file · Chrome
          </button>
          <button type="button" className="btn soft" data-sf="edge" onClick={() => startFile('edge', role || 'counter')}>
            <Icon name="download" size={15} /> Start file · Edge
          </button>
        </p>
        <details className="small">
          <summary>Mac or Linux</summary>
          <p>
            Mac: <code>open -na "Google Chrome" --args --kiosk-printing --user-data-dir="$HOME/OneDeskPrinter" "{location.origin}/#/c/canteen"</code>
          </p>
          <p>
            Linux: <code>google-chrome --kiosk-printing --user-data-dir="$HOME/.onedesk-printer" "{location.origin}/#/c/canteen"</code>
          </p>
        </details>
        <p className="muted small">
          Keep the canteen screen open in that window (it can sit behind other windows; don't minimise it). If a print window still appears, the window was not
          opened with the start file. If the computer is off, its prints wait and come out when it is back (from the last 6 hours).
        </p>
      </div>
      <p className="small" id="ststate">
        <StationState />
      </p>
      <p className="row">
        <button
          type="button"
          className="btn"
          id="sttest"
          onClick={() => void printHtml(role === 'kitchen' ? kotHtml(TEST_ORDER(), name, pr) : billHtml(TEST_ORDER(), name, pr))}
        >
          Test print
        </button>
      </p>
    </Dialog>
  );
}

// ---------- UPI at the counter: a QR for the exact amount, then the cashier checks the canteen's UPI app ----------
export interface UpiAsk {
  amount: number;
  upiId: string;
  ref0?: string;
  orderId?: string;
  done: (r: { ref: string } | null) => void;
}
export function UpiDialog({ ask, onClose }: { ask: UpiAsk; onClose: () => void }) {
  const { api } = useHost();
  const { amount, upiId, ref0 = '', orderId = '' } = ask;
  const [img, setImg] = useState(''),
    [err, setErr] = useState(''),
    [taken, setTaken] = useState(false),
    [ref, setRef] = useState(ref0);
  const answered = useRef(false);
  const finish = (r: { ref: string } | null) => {
    if (answered.current) return;
    answered.current = true;
    ask.done(r);
  };
  useEffect(() => {
    if (!upiId) return;
    api<Response>(`/canteen/pos/upi.svg?amount=${amount}`, { raw: true })
      .then(async r => {
        if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error?.message || 'QR could not load');
        setImg(URL.createObjectURL(await r.blob()));
      })
      .catch(e => setErr(e.message));
  }, [api, amount, upiId]);
  // a UTR already used on another order (any campus) is said at once, and Payment received waits until it is changed or cleared
  useEffect(() => {
    const v = ref.trim().replace(/\s/g, '');
    if (!/^[A-Za-z0-9]{6,30}$/.test(v)) {
      setTaken(false);
      return;
    }
    const t = setTimeout(async () => {
      try {
        const r = await api<{ taken: boolean }>(`/canteen/utr-check?ref=${encodeURIComponent(v)}&order=${encodeURIComponent(orderId)}`);
        setTaken(r.taken);
        setErr(r.taken ? `UTR ${v} is already used on another order. Check the number in the canteen's UPI app.` : '');
      } catch {
        /* checked again on save */
      }
    }, 300);
    return () => clearTimeout(t);
  }, [api, ref, orderId]);
  const dlg = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dlg.current!;
    if (!d.open) d.showModal?.();
    return () => d.close?.();
  }, []);
  return (
    <dialog
      ref={dlg}
      className="cn-upid"
      onClose={() => {
        finish(null);
        onClose();
      }}
    >
      <form
        method="dialog"
        onSubmit={e => {
          const yes = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === 'yes',
            r = (e.currentTarget.elements.namedItem('ref') as HTMLInputElement).value.trim().replace(/\s/g, ''); // as typed, or filled in by a tool
          e.preventDefault();
          if (yes && r && !/^[A-Za-z0-9]{6,30}$/.test(r)) return setErr('A UTR is 6 to 30 letters or digits (or leave it empty)');
          if (yes && !confirm(`Have you seen ${rupees(amount)} arrive in the canteen's UPI app?`)) return;
          finish(yes ? { ref: r } : null);
          dlg.current?.close();
        }}
      >
        <h3>UPI payment · {rupees(amount)}</h3>
        {upiId && (
          <>
            <p className="muted small">
              Turn the screen to the customer. They scan with any UPI app and pay <b>{rupees(amount)}</b> to {upiId}.
            </p>
            <img alt={`UPI QR for ${rupees(amount)}`} width="240" height="240" className="cn-upiqr" id="upiimg" src={img || undefined} />
          </>
        )}
        {ref0 && (
          <div className="cn-warn" style={{ display: 'block' }}>
            The student sent UTR <b className="mono">{ref0}</b>. Find a payment of <b>{rupees(amount)}</b> with this number in the canteen's UPI app.
          </div>
        )}
        <ol className="small">
          <li>
            Open the canteen's UPI app and find the payment of <b>{rupees(amount)}</b>.
          </li>
          <li>
            {ref0
              ? 'Check the reference number matches (correct it if the app shows another).'
              : 'Type its reference number (UTR) below if you can, then confirm.'}
          </li>
        </ol>
        <label htmlFor="upiref">
          UTR from the canteen's UPI app <span className="muted small">(optional)</span>
        </label>
        <input id="upiref" name="ref" maxLength={30} autoComplete="off" inputMode="text" defaultValue={ref0} onChange={e => setRef(e.target.value)} />
        <div className="err" id="upierr">
          {err}
        </div>
        <p className="row">
          <button className="btn" value="no">
            Cancel · not paid
          </button>
          <button className="btn primary" value="yes" disabled={taken}>
            <Icon name="check" /> Payment received
          </button>
        </p>
      </form>
    </dialog>
  );
}
// a menu item's price: struck-out list price beside the deal price while a deal runs
export interface Priced {
  price_paise: number;
  price_now: number;
  deal?: { kind: string; pct: number } | null;
}
export const Price = ({ it }: { it: Priced }) =>
  it.deal ? (
    <>
      <s className="muted">{rupees(it.price_paise)}</s> {rupees(it.price_now)}
    </>
  ) : (
    <>{rupees(it.price_paise)}</>
  );
// a combo's parts (2× Idli + Vada) and what it saves
export const ComboLine = ({ it }: { it: { is_combo?: boolean | number; parts?: { qty: number; name: string }[]; saves_paise?: number } }) =>
  it.is_combo ? (
    <span className="cn-parts">
      {(it.parts || []).map(p => `${p.qty > 1 ? p.qty + '× ' : ''}${p.name}`).join(' + ')}
      {(it.saves_paise || 0) > 0 && (
        <>
          {' '}
          <b className="cn-save">saves {rupees(it.saves_paise!)}</b>
        </>
      )}
    </span>
  ) : null;
// students and the counter: which time menu is on now, and which comes next
export interface TimeNow {
  now?: { name: string; to: string }[];
  next?: { name: string; from: string } | null;
}
export const TimeMenuLine = ({ t }: { t?: TimeNow | null }) =>
  t && (t.now?.length || t.next) ? (
    <div className="cn-tmnow small">
      <Icon name="clock" size={13} />{' '}
      {t.now?.length ? (
        <>
          <b>{t.now.map(x => `${x.name} menu`).join(' & ')}</b> till {t.now.map(x => x.to).join(' / ')}
        </>
      ) : (
        'Some items are on a time menu'
      )}
      {t.next && (
        <>
          {' '}
          ·{' '}
          <span className="muted">
            {t.next.name} menu from {t.next.from}
          </span>
        </>
      )}
    </div>
  ) : null;
export const DealBadge = ({ d }: { d?: { kind: string; pct: number; until?: string | null } | null }) =>
  !d ? null : d.kind === 'flash' ? (
    <span className="cn-deal flash">
      ⚡ Flash sale −{d.pct}%{left(d.until)}
    </span>
  ) : d.kind === 'eod' ? (
    <span className="cn-deal eod">
      🌙 End-of-day −{d.pct}%{left(d.until)}
    </span>
  ) : (
    <span className="cn-deal">
      −{d.pct}% off{left(d.until)}
    </span>
  );
// a photo made small enough to send (900 px, JPEG); a HEIC the browser can't open goes as it is: the server converts it
export const shrinkImg = (f: File) =>
  new Promise<string>((ok, no) => {
    const u = URL.createObjectURL(f),
      im = new Image();
    im.onload = () => {
      const k = Math.min(1, 900 / Math.max(im.naturalWidth, im.naturalHeight)),
        c = document.createElement('canvas');
      c.width = Math.round(im.naturalWidth * k);
      c.height = Math.round(im.naturalHeight * k);
      const g = c.getContext('2d')!;
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(im, 0, 0, c.width, c.height);
      URL.revokeObjectURL(u);
      ok(c.toDataURL('image/jpeg', 0.82));
    };
    im.onerror = () => {
      URL.revokeObjectURL(u);
      const r = new FileReader();
      r.onload = () => ok(r.result as string);
      r.onerror = no;
      r.readAsDataURL(f);
    };
    im.src = u;
  });
