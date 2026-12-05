// Set up (campus admins): Leads on or off, the tele-callers, the timings; connecting the WhatsApp bot (the link, the key,
// Meta's own API, a sample check); bringing in old leads from a CSV; sharing out the leads nobody has.
import { useRef, useState } from 'react';
import { useHost } from '../../shared/host.tsx';
import { useChange, useSetup } from '../api.ts';
import { plural } from '../lib/time.ts';
import type { Parsed, Setup as S } from '../lib/types.ts';
import { ErrorLine, Icon, Loading, WaIcon } from '../ui.tsx';

const HDR = 'X-Leads-Key';
const EXAMPLE = JSON.stringify(
  {
    phone: '919876543210',
    name: 'Ravi Kumar',
    message: 'Hi, I want to know the fees for BPT',
    course: 'BPT',
    city: 'Guntur',
    email: 'ravi@example.com',
    id: 'message-id-from-the-bot',
  },
  null,
  2,
);

export function Setup() {
  const q = useSetup();
  if (q.isLoading) return <Loading />;
  if (!q.data) return <ErrorLine error={q.error} />;
  return <SetupView s={q.data} />;
}

function SetupView({ s }: { s: S }) {
  const { toast, reroute } = useHost();
  const put = useChange((api, b: Record<string, unknown>) => api<{ on: boolean; moved: number }>('/leads/setup', { method: 'PUT', body: b }));
  const newKey = useChange(api => api('/leads/setup/key', { method: 'POST' }));
  const spread = useChange(api => api<{ given: number }>('/leads/spread', { method: 'POST' }));
  const run = (p: Promise<unknown>, msg: (r: any) => string) => p.then(r => toast(msg(r))).catch(e => toast((e as Error).message));
  const [busy, setBusy] = useState(false);
  const curl = s.key
    ? `curl -X POST '${s.link}' \\\n  -H 'Content-Type: application/json' \\\n  -H '${HDR}: ${s.key}' \\\n  -d '{"phone":"9876543210","name":"Test lead","message":"Testing the link"}'`
    : '';
  return (
    <>
      {!s.on && (
        <div className="card ld-off">
          <b>Leads are off on this campus.</b> Pick the tele-callers, tick "Leads on" and save. Then connect the WhatsApp bot below.
        </div>
      )}
      <form
        className="card"
        id="ldset"
        onSubmit={async e => {
          e.preventDefault();
          const f = e.currentTarget,
            el = f.elements as unknown as Record<string, HTMLInputElement>;
          setBusy(true);
          try {
            const r = await put.mutateAsync({
              on: el.on.checked,
              callers: [...f.querySelectorAll<HTMLInputElement>('[name=caller]:checked')].map(x => x.value),
              first_call_min: el.first.value,
              retry_min: el.retry.value,
              country_code: el.cc.value,
            });
            toast(r.moved ? `Saved. ${plural(r.moved, 'open lead')} moved to the other tele-callers` : 'Saved');
            reroute?.(); // the desk's header follows: Leads on or off
          } catch (er) {
            toast((er as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="chead">
          <span className="tile t-blue">
            <Icon name="phone" />
          </span>
          <span>Leads and tele-callers</span>
        </div>
        <label className="chk ld-on">
          <input type="checkbox" name="on" defaultChecked={s.on} />
          <span>
            <b>Leads on</b>: leads from the WhatsApp bot come in and go to the tele-callers
          </span>
        </label>
        <label style={{ marginTop: 14 }}>Tele-callers</label>
        <div className="muted small">
          Desk service providers who call the leads. New leads go to whoever has the fewest open leads. Tele-callers in no ticket team open straight on Leads
          and are left out of the desk's points and Fair Score.
        </div>
        <div className="ld-callers">
          {s.providers.length ? (
            s.providers.map(p => (
              <label className="chk" key={p.id}>
                <input type="checkbox" name="caller" value={p.id} defaultChecked={s.callers.includes(p.id)} /> {p.name}{' '}
                <span className="muted small">
                  {p.email}
                  {p.team && ' · also in a ticket team'}
                </span>
              </label>
            ))
          ) : (
            <p className="muted small">No service providers on this campus yet. Add them under People first.</p>
          )}
        </div>
        <div className="row">
          <div>
            <label htmlFor="ldfirst">First call within (minutes of working time)</label>
            <input id="ldfirst" name="first" type="number" min={5} max={2880} defaultValue={s.cfg.first_call_min} />
          </div>
          <div>
            <label htmlFor="ldretry">No answer: try again after (minutes of working time)</label>
            <input id="ldretry" name="retry" type="number" min={10} max={2880} defaultValue={s.cfg.retry_min} />
          </div>
          <div>
            <label htmlFor="ldcc">Country code for 10-digit numbers</label>
            <input id="ldcc" name="cc" inputMode="numeric" maxLength={4} defaultValue={s.cfg.country_code} />
          </div>
        </div>
        <div className="muted small">
          Working time follows the campus working hours (SLA &amp; points). A lead that comes in at night is due the next working morning.
        </div>
        <p>
          <button className="btn primary" disabled={busy}>
            Save
          </button>
        </p>
      </form>
      {s.key && (
        <div className="card" id="ldbot">
          <div className="chead">
            <span className="tile t-green">
              <WaIcon />
            </span>
            <span>Connect your WhatsApp bot</span>
          </div>
          <p className="muted small" style={{ marginTop: 0 }}>
            In your WhatsApp bot's settings (WATI, Interakt, AiSensy, Gupshup, Twilio or any other), find <b>Webhook</b>, <b>API</b> or <b>Integrations</b> and
            add a webhook that <b>POSTs each new lead or message</b> to this link, with the key in the <code>{HDR}</code> header. If the bot cannot add a
            header, put <code>?key=</code> and the key at the end of the link.
          </p>
          <label>Leads link</label>
          <CopyBox id="ldlink" text={s.link} secret={s.key} />
          <label>Leads key</label>
          <KeyBox k={s.key} />
          <p>
            <button
              type="button"
              className="btn danger"
              id="ldnewkey"
              onClick={() => {
                if (confirm('Make a new leads key? The bot stops sending leads until you put the new key in its settings.'))
                  void run(newKey.mutateAsync(undefined), () => 'New key made');
              }}
            >
              Make a new key
            </button>{' '}
            <span className="muted small">The old key stops working at once: update the bot with the new one.</span>
          </p>
          <details className="ld-how" open>
            <summary>What the bot must send</summary>
            <p className="muted small">
              JSON (or a form) with at least the person's <b>phone number</b>. Names like <code>phone</code>, <code>mobile</code>, <code>waId</code> or{' '}
              <code>from</code> all work, and so do <code>name</code>, <code>message</code>/<code>text</code>, <code>course</code>, <code>city</code>,{' '}
              <code>email</code>. Send the message's <code>id</code> too, so a message sent twice is saved once. Every other answer the bot collected is kept
              and shown on the lead. The same phone number is the same person: their next messages join their lead.
            </p>
            <CopyBox id="ldex" text={EXAMPLE} secret={s.key} />
            <p className="muted small">Try the link from a computer:</p>
            <CopyBox id="ldcurl" text={curl} secret={s.key} />
          </details>
          <details className="ld-how">
            <summary>Using Meta's WhatsApp Cloud API directly (no bot company)</summary>
            <ol className="muted small">
              <li>In Meta for Developers, open your app → WhatsApp → Configuration → Webhook → Edit.</li>
              <li>
                Callback URL: the leads link with <code>?key=</code> and the key at the end (Copy below).
              </li>
              <li>Verify token: the leads key. Press "Verify and save".</li>
              <li>
                Under Webhook fields, subscribe to <b>messages</b>.
              </li>
              <li>
                Optional, safer: put the app's <b>App secret</b> (App settings → Basic) below, so ONE Desk checks Meta's signature on every delivery.
              </li>
            </ol>
            <CopyBox id="ldmeta" text={s.link + '?key=' + s.key} secret={s.key} />
            <form
              id="ldsec"
              className="row"
              onSubmit={e => {
                e.preventDefault();
                const inp = e.currentTarget.elements.namedItem('secret') as HTMLInputElement,
                  v = inp.value.trim();
                if (!v) return toast('Type the app secret first');
                void run(put.mutateAsync({ app_secret: v }), () => 'App secret saved').then(() => (inp.value = ''));
              }}
            >
              <div>
                <label htmlFor="ldsecret">Meta app secret</label>
                <input
                  id="ldsecret"
                  name="secret"
                  type="password"
                  autoComplete="off"
                  placeholder={s.cfg.has_app_secret ? 'Saved. Type a new one to change it' : 'Not set'}
                />
              </div>
              <div style={{ flex: 0 }}>
                <button className="btn">Save</button>
              </div>
              {s.cfg.has_app_secret && (
                <div style={{ flex: 0 }}>
                  <button
                    type="button"
                    className="btn danger"
                    id="ldsecx"
                    onClick={() => void run(put.mutateAsync({ app_secret: '' }), () => 'App secret removed')}
                  >
                    Remove
                  </button>
                </div>
              )}
            </form>
          </details>
          <SampleCheck />
        </div>
      )}
      {s.on && <Import />}
      {!!s.counts.unassigned && (
        <div className="card ld-pool">
          <div className="ld-poolh">
            <b>{plural(s.counts.unassigned, 'open lead')} with nobody</b>
            <button
              type="button"
              className="btn soft"
              id="ldspread2"
              onClick={() => void run(spread.mutateAsync(undefined), r => `${plural(r.given, 'lead')} shared out`)}
            >
              <Icon name="users" size={15} /> Share among the tele-callers
            </button>
          </div>
        </div>
      )}
    </>
  );
}

// a box of text to copy: the key stays hidden on screen in every box; Copy still copies it in full
const hide = (t: string, key: string | null) => (key ? t.split(key).join('•••••• (the leads key)') : t);
function useCopy() {
  const { toast } = useHost();
  return async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied');
    } catch {
      toast('Select the text and copy it');
    }
  };
}
function CopyBox({ id, text, secret, label = 'Copy' }: { id: string; text: string; secret: string | null; label?: string }) {
  const copy = useCopy();
  return (
    <div className="codebox">
      <pre id={id} data-full={text}>
        {hide(text, secret)}
      </pre>
      <button type="button" className="btn" data-copy={id} onClick={() => void copy(text)}>
        <Icon name="copy" size={14} /> {label}
      </button>
    </div>
  );
}
function KeyBox({ k }: { k: string }) {
  const copy = useCopy(),
    [shown, setShown] = useState(false);
  return (
    <div className="codebox">
      <pre id="ldkey" className={shown ? undefined : 'ld-mask'}>
        {k}
      </pre>
      <button type="button" className="btn" id="ldshow" onClick={() => setShown(v => !v)}>
        <Icon name="eye" size={14} /> {shown ? 'Hide' : 'Show'}
      </button>
      <button type="button" className="btn" data-copy="ldkey" onClick={() => void copy(k)}>
        <Icon name="copy" size={14} /> Copy
      </button>
    </div>
  );
}
// paste one delivery as the bot sends it: what ONE Desk reads from it (nothing is saved)
function SampleCheck() {
  const sample = useRef<HTMLTextAreaElement>(null),
    { api } = useHost();
  const [res, setRes] = useState<{ leads?: Parsed[]; error?: string } | null>(null);
  return (
    <details className="ld-how">
      <summary>Check a sample from your bot</summary>
      <p className="muted small">Paste one delivery exactly as your bot sends it (its webhook log or documentation shows it). Nothing is saved.</p>
      <textarea id="ldsample" rows={6} ref={sample} placeholder='{"waId":"919876543210","senderName":"Ravi","text":"Fees for BPT?"}' />
      <p>
        <button
          type="button"
          className="btn"
          id="ldparse"
          onClick={async () => {
            try {
              setRes(await api<{ leads: Parsed[] }>('/leads/parse', { method: 'POST', body: { sample: sample.current?.value || '' } }));
            } catch (e) {
              setRes({ error: (e as Error).message });
            }
          }}
        >
          Check
        </button>
      </p>
      <div id="ldparsed">
        {res?.error ? (
          <p className="err">{res.error}</p>
        ) : res?.leads?.length ? (
          <div className="tblwrap">
            <table className="rtable">
              <thead>
                <tr>
                  <th>Phone</th>
                  <th>Name</th>
                  <th>Message</th>
                  <th>Course</th>
                  <th>Other answers</th>
                </tr>
              </thead>
              <tbody>
                {res.leads.map((x, i) => (
                  <tr key={i}>
                    <td className={x.ok ? undefined : 'hot'}>{x.ok ? x.phone_text : 'No phone number found'}</td>
                    <td>{x.name || '—'}</td>
                    <td>{x.message || '—'}</td>
                    <td>{x.course || '—'}</td>
                    <td>
                      {Object.entries(x.extra).length
                        ? Object.entries(x.extra).map(([k, v]) => (
                            <div key={k}>
                              {k}: {v}
                            </div>
                          ))
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : res ? (
          <p className="err">No lead in it. Leads need a phone number; a delivery with only message statuses (sent, read) has none, and that is fine.</p>
        ) : null}
      </div>
    </details>
  );
}
// old leads from a CSV exported from the bot: all or nothing; the same number joins its lead
interface ImportResult {
  rows: number;
  created: number;
  merged: number;
  duplicate: number;
  skipped: number;
  skipped_rows: { row: number; why: string }[];
}
function Import() {
  const { toast } = useHost();
  const [csv, setCsv] = useState(''),
    [info, setInfo] = useState(''),
    [res, setRes] = useState<ImportResult | null>(null),
    [err, setErr] = useState('');
  const imp = useChange((api, b: { csv: string; mode: string }) => api<ImportResult>('/leads/import', { method: 'POST', body: b }));
  return (
    <form
      className="card"
      id="ldimp"
      onSubmit={async e => {
        e.preventDefault();
        const mode = (e.currentTarget.querySelector('[name=mode]:checked') as HTMLInputElement).value;
        setErr('');
        try {
          setRes(await imp.mutateAsync({ csv, mode }));
          toast('Import done');
        } catch (er) {
          setRes(null);
          setErr((er as Error).message);
        }
      }}
    >
      <div className="chead">
        <span className="tile t-violet">
          <Icon name="download" />
        </span>
        <span>Bring in old leads</span>
      </div>
      <p className="muted small" style={{ marginTop: 0 }}>
        In the bot's dashboard, export the contacts or chats as a spreadsheet and save it as <b>CSV</b> (Excel: File → Save as → CSV). The first row must be
        headings; a column named <b>Phone</b> (or Mobile, WhatsApp, Number) is needed, and Name, Course, City, Email, Message and Date are read when they are
        there. A number that is already a lead joins that lead. Nothing is saved if anything goes wrong.
      </p>
      <input
        type="file"
        id="ldfile"
        accept=".csv,text/csv,.txt"
        aria-label="CSV file"
        onChange={async e => {
          const f = e.target.files?.[0];
          setCsv('');
          setInfo('');
          if (!f) return;
          if (f.size > 8e6) return setInfo('The file is too big (8 MB at most). Split it into parts.');
          if (/\.xlsx?$/i.test(f.name)) return setInfo('That is an Excel file. In Excel, use File → Save as → CSV, then choose the CSV here.');
          const text = await f.text(),
            n = text.split(/\r?\n/).filter(x => x.trim()).length - 1;
          setInfo(`${f.name}: about ${plural(n, 'row')}`);
          if (n >= 1) setCsv(text);
        }}
      />
      <div className="muted small" id="ldfinfo">
        {info}
      </div>
      <label className="chk" style={{ marginTop: 10 }}>
        <input type="radio" name="mode" value="spread" defaultChecked /> Share them among the tele-callers now
      </label>
      <label className="chk">
        <input type="radio" name="mode" value="pool" /> Keep them in the pool: tele-callers take them one by one
      </label>
      <p>
        <button className="btn primary" id="ldimpb" disabled={!csv || imp.isPending}>
          {imp.isPending ? 'Importing…' : 'Import'}
        </button>
      </p>
      <div id="ldimpr">
        {err && <p className="err">{err}</p>}
        {res && (
          <div className="ld-res">
            <b>
              {res.created} new lead{res.created === 1 ? '' : 's'}
            </b>{' '}
            from {plural(res.rows, 'row')}
            {!!res.merged && ` · ${res.merged} joined a lead with the same number`}
            {!!res.duplicate && ` · ${res.duplicate} already imported`}
            {!!res.skipped && ` · ${res.skipped} skipped`}
            {!!res.skipped_rows.length && (
              <ul className="muted small">
                {res.skipped_rows.map(x => (
                  <li key={x.row}>
                    Row {x.row}: {x.why}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </form>
  );
}
