// "Check before sending": the note corrected on the server, the changes, and the exact email the requester will get.
// ask() resolves with the text to send (corrected, original or edited), or null when the provider goes back. A note
// from a small window (transfer, the answer to a reopen request) goes through the same check (checked()).
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useHost } from '../shared/host.tsx';
import { Icon } from '../shared/desk.tsx';

interface Prev {
  text: string;
  original: string;
  html: string;
  subject: string;
  to?: string;
  sends: boolean;
  as_typed?: boolean;
  recipients?: { name: string }[];
  changes: { from: string; to: string }[];
  earlier?: { tickets: string[]; people: number } | null;
}
interface Ask {
  id: string;
  req: Record<string, unknown>;
  who: string;
  photos: number;
  done: (v: string | null) => void;
}
// the preview as a hook: [the sheet to draw, ask(…)]
export function usePreview() {
  const [a, setA] = useState<Ask | null>(null);
  const ask = (id: string, req: Record<string, unknown>, who: string, photos = 0) => new Promise<string | null>(done => setA({ id, req, who, photos, done }));
  const node = a ? (
    <Sheet
      key={a.id + JSON.stringify(a.req)}
      a={a}
      onEnd={v => {
        setA(null);
        a.done(v);
      }}
    />
  ) : null;
  // a note from a small window: the same check; Back stops that window's save (it stays open with the text)
  const checked = async (id: string, who: string, to: string, note: string, more: Record<string, unknown> = {}) => {
    const typed = String(note || '').trim();
    if (!typed) throw new Error('Write a note first');
    const p = await ask(id, { to, note: typed, ...more }, who);
    if (p == null) throw new Error(''); // Back: nothing was sent
    return { note: p, approved: true, typed };
  };
  return { node, ask, checked };
}
function Sheet({ a, onEnd }: { a: Ask; onEnd: (v: string | null) => void }) {
  const { api, toast } = useHost();
  const [r, setR] = useState<Prev | null>(null),
    [text, setText] = useState(''),
    [view, setView] = useState<'fixed' | 'orig'>('fixed'),
    [html, setHtml] = useState(''),
    [err, setErr] = useState('');
  const dlg = useRef<HTMLDialogElement>(null),
    ta = useRef<HTMLTextAreaElement>(null),
    turn = useRef(0);
  useEffect(() => {
    api<Prev>(`/tickets/${a.id}/preview`, { method: 'POST', body: a.req })
      .then(x => {
        setR(x);
        setText(x.text);
        setHtml(x.html);
      })
      .catch(er => {
        toast((er as Error).message);
        onEnd(null);
      });
  }, []); // once, when the sheet opens
  useEffect(() => {
    if (r && dlg.current && !dlg.current.open) dlg.current.showModal?.();
  }, [r]);
  // the email is drawn again after each change; only the answer for the newest text is shown (an older one may arrive late)
  useEffect(() => {
    if (!r) return;
    const mine = ++turn.current;
    const t = setTimeout(async () => {
      try {
        const x = await api<Prev>(`/tickets/${a.id}/preview`, { method: 'POST', body: { ...a.req, note: text || ' ', text_as_is: true } });
        if (mine === turn.current) setHtml(x.html);
      } catch {
        /* keep the last one */
      }
    }, 400);
    return () => clearTimeout(t);
  }, [text]); // each change of the note
  if (!r) return null;
  const end = (v: string | null) => {
    turn.current++;
    dlg.current?.close();
    onEnd(v);
  };
  const many = (r.recipients || []).length > 1; // several people reported the same problem: each of them gets this note
  const fixes = r.changes.filter(c => !['spacing', 'sentences', 'CAPITALS'].includes(c.from));
  const extra = r.changes
    .filter(c => ['spacing', 'sentences', 'CAPITALS'].includes(c.from))
    .map(c => (c.from === 'CAPITALS' ? 'capitals made normal' : c.from === 'spacing' ? 'spacing tidied' : 'capitals and full stops'));
  const ea = r.earlier,
    en = ea?.tickets.length || 0; // "Also close earlier open tickets": the people on those tickets get this note too
  return createPortal(
    <dialog
      ref={dlg}
      className="sheet prev"
      onCancel={e => {
        e.preventDefault();
        end(null);
      }}
    >
      <div className="pv-h">
        <div>
          <h2>Check before sending</h2>
          <div className="muted small">
            This is exactly what {many ? `the ${r.recipients!.length} people who reported this ticket` : a.who || 'the requester'} will{' '}
            {r.sends ? 'get by email and see on their ticket page' : 'see on their ticket page'}.
          </div>
        </div>
        <button type="button" className="msheet-x" data-x aria-label="Close" onClick={() => end(null)}>
          <Icon name="x" size={20} />
        </button>
      </div>
      {r.as_typed ? (
        <div className="pv-fix ok">
          <Icon name="check" size={15} /> This note is too long to tidy, so it goes exactly as you typed it.
        </div>
      ) : r.changes.length ? (
        <>
          <div className="pv-tabs" role="tablist">
            {(
              [
                ['fixed', 'Corrected'],
                ['orig', 'My original'],
              ] as const
            ).map(([k, l]) => (
              <button
                key={k}
                type="button"
                className={view === k ? 'on' : ''}
                data-v={k}
                onClick={() => {
                  setView(k);
                  setText(k === 'orig' ? r.original : r.text);
                }}
              >
                {l}
              </button>
            ))}
          </div>
          <div className="pv-fix">
            <Icon name="check" size={15} />{' '}
            <b>
              {fixes.length + extra.length} fix{fixes.length + extra.length === 1 ? '' : 'es'}
            </b>
            , meaning unchanged
            {fixes.length > 0 && ': '}
            {fixes.map((c, i) => (
              <span key={i}>
                {i ? ' · ' : ''}
                <del>{c.from}</del> <ins>{c.to}</ins>
              </span>
            ))}
            {extra.length ? `${fixes.length ? ' · ' : ': '}${extra.join(' · ')}` : ''}
          </div>
        </>
      ) : (
        <div className="pv-fix ok">
          <Icon name="check" size={15} /> Looks good. No corrections needed.
        </div>
      )}
      <label htmlFor="pvt">
        Your note <small>(you can still change it)</small>
      </label>
      <textarea
        id="pvt"
        ref={ta}
        rows={3}
        maxLength={5000}
        value={text}
        onChange={e => {
          setErr('');
          setText(e.target.value);
        }}
      />
      <div className="err" id="pverr" role="alert">
        {err}
      </div>
      {!!en && (
        <div className="ntoff" id="pvalso">
          <Icon name="calert" size={15} />{' '}
          <span>
            This also closes {en === 1 ? 'the earlier ticket' : `${en} earlier tickets`}{' '}
            <b>
              {ea!.tickets.slice(0, 6).join(', ')}
              {en > 6 ? ` and ${en - 6} more` : ''}
            </b>
            .{' '}
            {ea!.people ? (
              <>
                The{' '}
                <b>
                  {ea!.people} {ea!.people === 1 ? 'person' : 'people'}
                </b>{' '}
                who reported {en === 1 ? 'it' : 'them'} get this same note by email
              </>
            ) : (
              `The people who reported ${en === 1 ? 'it' : 'them'} see this same note on their ticket page`
            )}
            , so write it for everyone: no name, amount or number meant for one person.
          </span>
        </div>
      )}
      {!!a.photos && (
        <div className="muted small" id="pvph" style={{ marginTop: 8 }}>
          📎 Your {a.photos === 1 ? 'photo is' : `${a.photos} photos are`} added under this update, in the email and on the ticket page.
        </div>
      )}
      <div className="pv-mail">
        <div className="pv-sub">
          {r.sends &&
            (many ? (
              <>
                To <b>{r.recipients!.length} people</b> (
                {r
                  .recipients!.slice(0, 3)
                  .map(x => x.name)
                  .join(', ')}
                {r.recipients!.length > 3 ? ` and ${r.recipients!.length - 3} more` : ''}), each greeted by name ·{' '}
              </>
            ) : (
              `To ${r.to} · `
            ))}
          <b>{r.subject}</b>
        </div>
        <iframe key={html} title="Email preview" sandbox="" srcDoc={html}></iframe>
      </div>
      <div className="pv-acts">
        <button type="button" className="btn" data-x onClick={() => end(null)}>
          Back
        </button>
        <button
          type="button"
          className="btn primary"
          data-go
          onClick={() => {
            const v = text.trim();
            if (!v) {
              setErr('Write a note first: the box above is empty.');
              ta.current?.focus();
              return;
            }
            end(v);
          }}
        >
          <Icon name="send" size={16} /> Send update
        </button>
      </div>
    </dialog>,
    document.body,
  );
}
