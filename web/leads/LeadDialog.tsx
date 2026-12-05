// One lead: call or WhatsApp the person, see what they told the bot and what happened so far, log how the call went
// (the status and the next call follow from it), add a note, change the details, move or take the lead.
import { useEffect, useRef, useState } from 'react';
import { useHost } from '../shared/host.tsx';
import { useChange, useLead } from './api.ts';
import { QUICK, at, fmt, localVal, mins, when } from './lib/time.ts';
import type { Detail, LeadEvent, Outcome } from './lib/types.ts';
import { Dialog, Icon, StatusPill, WaIcon, WhenLine, tel, wa } from './ui.tsx';

const EV: Record<string, (e: LeadEvent, d: Detail) => string> = {
  created: e => `Came in${e.outcome ? ' · ' + ({ whatsapp: 'WhatsApp', import: 'imported', manual: 'added by hand' }[e.outcome] || e.outcome) : ''}`,
  message: e => ({ import: 'Imported again', manual: 'Added again' })[e.outcome || ''] || 'Wrote again on WhatsApp',
  reopened: () => 'Opened again',
  assigned: () => 'Tele-caller',
  call: (e, d) => d.outcomes[e.outcome as Outcome] || 'Call',
  note: () => 'Note',
  edited: () => 'Details changed',
};
const CLOSING = ['won', 'lost', 'invalid'];

export function LeadDialog({ id, focusLog, onClose, onCall }: { id: string; focusLog?: boolean; onClose: () => void; onCall: (id: string) => void }) {
  const { toast } = useHost();
  const q = useLead(id);
  useEffect(() => {
    if (q.error) {
      toast((q.error as Error).message);
      onClose();
    }
  }, [q.error, toast, onClose]);
  if (!q.data) return null;
  return <LeadView d={q.data} focusLog={focusLog} onClose={onClose} onCall={onCall} />;
}

function LeadView({ d, focusLog, onClose, onCall }: { d: Detail; focusLog?: boolean; onClose: () => void; onCall: (id: string) => void }) {
  const { toast } = useHost(),
    l = d.lead;
  const [outcome, setOutcome] = useState<Outcome | ''>(''),
    [err, setErr] = useState('');
  const nv = useRef<HTMLInputElement>(null),
    note = useRef<HTMLTextAreaElement>(null),
    log = useRef<HTMLHeadingElement>(null);
  const call = useChange((api, b: Record<string, unknown>) => api(`/leads/${l.id}/call`, { method: 'POST', body: b }));
  const saveNote = useChange((api, n: string) => api(`/leads/${l.id}/note`, { method: 'POST', body: { note: n } }));
  const details = useChange((api, b: Record<string, string>) => api('/leads/' + l.id, { method: 'PATCH', body: b }));
  const assign = useChange((api, user_id: string | null) => api(`/leads/${l.id}/assign`, { method: 'POST', body: { user_id } }));
  useEffect(() => {
    if (focusLog) log.current?.scrollIntoView?.({ block: 'start' });
  }, [focusLog]);
  // a change that keeps the lead open: say so, then the lead (and the lists behind it) are read again
  const after = async (p: Promise<unknown>, msg: string) => {
    try {
      await p;
      setErr('');
      toast(msg);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const pick = (v: Outcome) => {
    setOutcome(v);
    if (v === 'interested' && nv.current && !nv.current.value) nv.current.value = localVal(at(1, 10));
  };
  const ex = Object.entries(l.extra || {});
  const quick = QUICK.map(([t, f], i) => [t, f, i] as const).filter(([, f]) => f().getTime() > Date.now() + 6e4);
  return (
    <Dialog
      className="ld-dlg"
      onClose={onClose}
      ok={d.can.log ? 'Save call' : undefined}
      close="Close"
      error={err}
      onSubmit={async f => {
        const el = f.elements as unknown as Record<string, HTMLInputElement>;
        const oc = (f.querySelector('[name=outcome]:checked') as HTMLInputElement | null)?.value as Outcome | undefined;
        if (!oc) return setErr('Pick how the call went, or use "Save as a note only"');
        const next = el.next?.value;
        try {
          await call.mutateAsync({ outcome: oc, note: el.note.value, reason: el.reason?.value, next_call_at: next ? new Date(next).toISOString() : undefined });
        } catch (e) {
          return setErr((e as Error).message);
        }
        toast(CLOSING.includes(oc) ? `Lead ${l.ref} closed: ${d.outcomes[oc]}` : 'Call saved');
        (f.closest('dialog') as HTMLDialogElement).close();
      }}
    >
      <div className="ld-dh">
        <div>
          <h3>
            {l.name || 'No name yet'} <span className="ld-ref">{l.ref}</span>
          </h3>
          <div className="muted small">
            {l.source_text} · came in {fmt(l.created_at)}
          </div>
        </div>
        <StatusPill l={l} />
      </div>
      <div className="ld-dact">
        <a
          className="btn primary"
          href={tel(l)}
          id="ldcall"
          onClick={e => {
            onCall(l.id);
            const dl = e.currentTarget.closest('dialog');
            setTimeout(() => dl?.close(), 50);
          }}
        >
          <Icon name="phone" /> Call {l.phone_text}
        </a>
        <a className="btn" href={wa(l)} target="_blank" rel="noopener">
          <WaIcon /> WhatsApp
        </a>
      </div>
      <WhenLine l={l} />
      <dl className="ld-facts">
        <dt>Tele-caller</dt>
        <dd>
          {d.can.assign ? (
            <select
              id="ldmove"
              aria-label="Tele-caller"
              value={l.assigned_to || ''}
              onChange={e => {
                const v = e.target.value || null;
                void after(assign.mutateAsync(v), v ? 'Lead moved' : 'Lead is back in the pool');
              }}
            >
              <option value="">Nobody yet (pool)</option>
              {d.callers.map(c => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          ) : d.can.take ? (
            <>
              <span>Nobody yet</span>{' '}
              <button type="button" className="btn soft" id="ldtake" onClick={() => void after(assign.mutateAsync('me'), 'The lead is yours')}>
                Take this lead
              </button>
            </>
          ) : (
            l.caller || 'Nobody yet'
          )}
        </dd>
        <dt>Course</dt>
        <dd>{l.course || '—'}</dd>
        <dt>City</dt>
        <dd>{l.city || '—'}</dd>
        <dt>Email</dt>
        <dd>{l.email || '—'}</dd>
      </dl>
      <details className="ld-edit">
        <summary>Change name, course, city or email</summary>
        <div className="row">
          <div>
            <label htmlFor="lde_name">Name</label>
            <input id="lde_name" defaultValue={l.name} maxLength={80} />
          </div>
          <div>
            <label htmlFor="lde_course">Course</label>
            <input id="lde_course" defaultValue={l.course} maxLength={120} />
          </div>
        </div>
        <div className="row">
          <div>
            <label htmlFor="lde_city">City</label>
            <input id="lde_city" defaultValue={l.city} maxLength={120} />
          </div>
          <div>
            <label htmlFor="lde_email">Email</label>
            <input id="lde_email" type="email" defaultValue={l.email} maxLength={120} />
          </div>
        </div>
        <p>
          <button
            type="button"
            className="btn"
            id="ldesave"
            onClick={e => {
              const box = e.currentTarget.closest('details')!;
              const body = Object.fromEntries(['name', 'course', 'city', 'email'].map(k => [k, (box.querySelector('#lde_' + k) as HTMLInputElement).value]));
              void after(details.mutateAsync(body), 'Details saved');
            }}
          >
            Save details
          </button>
        </p>
      </details>
      {l.message && (
        <div className="ld-first">
          <small>First message</small>“{l.message}”
        </div>
      )}
      {!!ex.length && (
        <details className="ld-extra" open>
          <summary>What they told the bot</summary>
          <table>
            <tbody>
              {ex.map(([k, v]) => (
                <tr key={k}>
                  <th>{k}</th>
                  <td>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {d.can.log && (
        <>
          <h4 className="ld-h4" id="ldlog" ref={log}>
            How did the call go?
          </h4>
          <div className="ld-oc">
            {(Object.entries(d.outcomes) as [Outcome, string][]).map(([k, v]) => (
              <label key={k} className={`ld-ocb o-${k}`}>
                <input type="radio" name="outcome" value={k} checked={outcome === k} onChange={() => pick(k)} />
                <span>{v}</span>
              </label>
            ))}
          </div>
          <div id="ldnext" hidden={!['callback', 'interested', 'no_answer'].includes(outcome)}>
            <label htmlFor="ldnv">Next call</label>
            <div className="ld-quick">
              {quick.map(([t, f, i]) => (
                <button
                  key={i}
                  type="button"
                  className="chip-btn"
                  data-qk={i}
                  onClick={() => {
                    if (nv.current) nv.current.value = localVal(f());
                  }}
                >
                  {t}
                </button>
              ))}
            </div>
            <input type="datetime-local" id="ldnv" name="next" ref={nv} required={outcome === 'callback' || outcome === 'interested'} />
            <div className="muted small" id="ldnh">
              {outcome === 'no_answer' ? `Leave it empty to try again in ${mins(d.retry_min)} of working time.` : ''}
            </div>
          </div>
          <div id="ldwhy" hidden={outcome !== 'lost'}>
            <label htmlFor="ldr">Why not?</label>
            <select id="ldr" name="reason">
              <option value="">Choose…</option>
              {d.lost_reasons.map(r => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </div>
          <label htmlFor="ldnote">What they said</label>
          <textarea
            id="ldnote"
            name="note"
            rows={3}
            maxLength={1000}
            ref={note}
            placeholder="e.g. Wants the fee details for BPT; father will decide by Friday"
          />
          <p className="ld-noterow">
            <button
              type="button"
              className="btn"
              id="ldnoteonly"
              onClick={() => {
                const n = note.current?.value.trim() || '';
                if (!n) return setErr('Write the note first');
                void after(
                  saveNote.mutateAsync(n).then(() => {
                    if (note.current) note.current.value = '';
                  }),
                  'Note saved',
                );
              }}
            >
              <Icon name="pencil" size={15} /> Save as a note only
            </button>
          </p>
        </>
      )}
      <h4 className="ld-h4">History</h4>
      <ul className="ld-tl">
        {d.events
          .slice()
          .reverse()
          .map((e, i) => (
            <li key={i} className={`ld-ev k-${e.kind} o-${e.outcome || ''}`}>
              <div>
                <b>{(EV[e.kind] || (x => x.kind))(e, d)}</b>
                <span className="muted small">
                  {' '}
                  · {fmt(e.created_at)}
                  {e.actor_name && ' · ' + e.actor_name}
                </span>
              </div>
              {e.body && <div className="ld-evb">{e.body}</div>}
              {e.next_call_at && <div className="muted small">Next call {when(e.next_call_at)}</div>}
            </li>
          ))}
      </ul>
    </Dialog>
  );
}
