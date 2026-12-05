// Before a reply goes: what exactly is sent (from, to, cc, subject), the spelling check with "use mine as written",
// Check with AI, and how it will look with the signature. After Send: 10 seconds to Undo, then the thread shows Sent
// (or why not) once it has really gone.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useHost } from '../shared/host.tsx';
import { Dialog } from '../shared/dialog.tsx';
import { Icon } from '../shared/desk.tsx';

interface P {
  from: string;
  to: string;
  cc: string[];
  subject: string;
  text: string;
  corrected: string;
  signature?: string;
  changes: { from: string; to: string }[];
  ai?: { check?: boolean } | null;
}
const Lines = ({ t }: { t: string }) => (
  <>
    {t.split('\n').map((l, i, a) => (
      <span key={i}>
        {l}
        {i < a.length - 1 && <br />}
      </span>
    ))}
  </>
);
const Body = ({ text, sig }: { text: string; sig?: string }) => (
  <>
    {String(text || '')
      .trim()
      .split(/\n{2,}/)
      .map((p, i) => (
        <p key={i}>
          <Lines t={p} />
        </p>
      ))}
    {sig && (
      <p className="muted">
        <Lines t={sig} />
      </p>
    )}
  </>
);
export function Preview({
  mref,
  body,
  onClose,
  onSent,
}: {
  mref: string;
  body: { body: string; to?: string; cc: string[] };
  onClose: () => void;
  onSent: (id: string) => void;
}) {
  const { api, toast } = useHost();
  const [p, setP] = useState<P | null>(null),
    [text, setText] = useState(''),
    [kept, setKept] = useState(false),
    [notes, setNotes] = useState(''),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState('');
  useEffect(() => {
    api<P>(`/maildesk/threads/${mref}/preview`, { method: 'POST', body })
      .then(x => {
        setP(x);
        setText(x.corrected);
      })
      .catch(er => {
        toast((er as Error).message);
        onClose();
      });
  }, []); // once, when the window opens
  if (!p) return null;
  const fixes = p.changes.filter(c => c.from !== 'sentences');
  return (
    <Dialog
      onClose={onClose}
      ok="Send"
      error={err}
      onSubmit={async f => {
        try {
          const r = await api<{ id: string }>(`/maildesk/threads/${mref}/reply`, {
            method: 'POST',
            body: { ...body, body: text, close: (f.elements.namedItem('close') as HTMLInputElement).checked },
          });
          onSent(r.id);
          (f.closest('dialog') as HTMLDialogElement).close();
        } catch (e) {
          setErr((e as Error).message);
        }
      }}
    >
      <h2>Check before sending</h2>
      <table className="mprev small">
        <tbody>
          <tr>
            <th>From</th>
            <td>{p.from}</td>
          </tr>
          <tr>
            <th>To</th>
            <td>{p.to}</td>
          </tr>
          {!!p.cc.length && (
            <tr>
              <th>Cc</th>
              <td>{p.cc.join(', ')}</td>
            </tr>
          )}
          <tr>
            <th>Subject</th>
            <td>{p.subject}</td>
          </tr>
        </tbody>
      </table>
      {p.corrected !== p.text && !kept && (
        <div className="queuebar small" style={{ margin: '8px 0' }}>
          <Icon name="check" size={16} />
          <span>
            <b>Spelling checked{fixes.length ? ':' : ''}</b>
            {fixes.length
              ? ` ${fixes
                  .slice(0, 6)
                  .map(c => `${c.from} → ${c.to}`)
                  .join(', ')}${fixes.length > 6 ? ' …' : ''}`
              : ' sentences tidied'}
          </span>
          <button
            type="button"
            className="btn"
            id="pkeep"
            onClick={() => {
              setText(p.text);
              setKept(true);
            }}
          >
            Use mine as written
          </button>
        </div>
      )}
      <label htmlFor="ptext">
        Text <small>(change it here if needed)</small>
      </label>
      <textarea id="ptext" name="text" rows={9} maxLength={20000} value={text} onChange={e => setText(e.target.value)} />
      {p.ai?.check && (
        <p className="mbar">
          <button
            type="button"
            className="btn"
            id="pai"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await api<{ changed: boolean; text: string; notes: string[] }>(`/maildesk/threads/${mref}/check`, {
                  method: 'POST',
                  body: { body: text },
                });
                if (r.changed) setText(r.text);
                setNotes(r.changed ? `Changed: ${r.notes.join('; ') || 'wording'}` : r.notes.join('; ') || 'Nothing to change');
              } catch (er) {
                setNotes((er as Error).message);
              }
              setBusy(false);
            }}
          >
            {busy ? (
              'Checking…'
            ) : (
              <>
                <Icon name="idea" size={16} />
                Check with AI
              </>
            )}
          </button>
          <span className="muted small" id="pnotes">
            {notes}
          </span>
        </p>
      )}
      <label>How it will look</label>
      <div className="mprevbody" id="pbody">
        <Body text={text} sig={p.signature} />
      </div>
      <label className="small">
        <input type="checkbox" name="close" /> Close the mail after sending
      </label>
    </Dialog>
  );
}
// "Sending in 10 s · Undo"; after the countdown the thread is read until the reply has really gone (Sent, or why not)
export function Undo({ id, mref, onDone }: { id: string; mref: string; onDone: () => void }) {
  const { api, toast } = useHost();
  const [n, setN] = useState(10);
  const gone = useRef(false);
  useEffect(() => {
    const here = location.hash.split('?')[0];
    const t = setInterval(() => setN(x => x - 1), 1000);
    const settle = async (k: number): Promise<void> => {
      if (gone.current || location.hash.split('?')[0] !== here) return;
      let m: { id: string; state: string; error?: string } | undefined;
      try {
        m = (await api<{ messages: { id: string; state: string; error?: string }[] }>(`/maildesk/threads/${encodeURIComponent(mref)}`)).messages.find(
          x => x.id === id,
        );
      } catch {
        /* shown on the next look */
      }
      if (!m || !['queued', 'sending'].includes(m.state) || k >= 15) {
        if (m?.state === 'sent') toast('Reply sent');
        else if (m?.state === 'failed') toast('Not sent: ' + (m.error || 'see the mail'));
        gone.current = true;
        onDone();
        return;
      }
      setTimeout(() => void settle(k + 1), 2000);
    };
    const s = setTimeout(() => {
      clearInterval(t);
      void settle(0);
    }, 10000);
    return () => {
      clearInterval(t);
      clearTimeout(s);
    };
  }, []); // once, when the window opens
  if (n <= 0) return null;
  return createPortal(
    <div className="mundo" role="status">
      <span>Sending in {n} s</span>
      <button
        type="button"
        className="btn"
        onClick={async () => {
          gone.current = true;
          try {
            await api(`/maildesk/outbound/${id}/cancel`, { method: 'POST' });
            toast('Not sent');
          } catch (er) {
            toast((er as Error).message);
          }
          onDone();
        }}
      >
        Undo
      </button>
    </div>,
    document.body,
  );
}
