// Auto-replies waiting for a click: each new mail gets a "we received it" reply; nothing goes out without Confirm.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useHost } from '../shared/host.tsx';
import { EmptyState, cx, shortDate } from '../shared/desk.tsx';
import { SubNav, type Me } from './core.tsx';

interface Row {
  id: string;
  ref: string;
  subject?: string;
  requester_name?: string;
  requester_email: string;
  address: string;
  created_at: string;
  their_text?: string;
  body_text: string;
  stale?: boolean;
}
export function Confirm({ me }: { me: Me }) {
  const { api, toast, tenant } = useHost();
  const q = useQuery<Row[]>({ queryKey: ['mail', tenant(), 'confirm'], queryFn: () => api('/maildesk/confirm') });
  const [text, setText] = useState<Record<string, string>>({}),
    [off, setOff] = useState<Record<string, boolean>>({}),
    [gone, setGone] = useState(0);
  const rows = q.data || [];
  const done = (msg: string) => {
    toast(msg);
    setGone(g => g + 1);
    void q.refetch();
  };
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      done(msg);
    } catch (er) {
      toast((er as Error).message);
    }
  };
  return (
    <>
      <SubNav me={{ ...me, confirm: Math.max(0, (me.confirm || 0) - gone) }} />
      <div className="card">
        <div className="mt-h">
          <div className="mt-t">
            <h2>Auto-replies waiting for you</h2>
            <span className="mt-n">{rows.length}</span>
          </div>
          {rows.length > 1 && (
            <button
              type="button"
              className="btn primary"
              id="call"
              onClick={async () => {
                const ids = rows.filter(r => !off[r.id] && (text[r.id] ?? r.body_text) === r.body_text).map(r => r.id);
                if (!ids.length) return toast('Tick the replies to send (an edited reply is confirmed on its own)');
                try {
                  const r = await api<{ confirmed: number; skipped?: { why: string }[] }>('/maildesk/confirm-bulk', { method: 'POST', body: { ids } });
                  done(`${r.confirmed} confirmed${r.skipped?.length ? `; ${r.skipped.length} could not go: ${r.skipped[0].why}` : ''}`);
                } catch (er) {
                  toast((er as Error).message);
                }
              }}
            >
              Confirm all ticked
            </button>
          )}
        </div>
        <p className="muted small">
          Each new mail gets a "we received it" reply. Check it, change the words if needed, then Confirm. Nothing goes out without a click. Red: waiting over a
          day.
        </p>
        {rows.length
          ? rows.map(r => (
              <div key={r.id} className={cx('card mconf', r.stale && 'stale')} data-id={r.id}>
                <div className="mbar">
                  <input type="checkbox" aria-label={`Tick ${r.ref}`} checked={!off[r.id]} onChange={e => setOff(o => ({ ...o, [r.id]: !e.target.checked }))} />
                  <a href={`#/c/mail/t/${r.ref}`}>
                    <span className="mono">{r.ref}</span> {r.subject || '(no subject)'}
                  </a>
                  <span className="muted small">
                    to {r.requester_name || r.requester_email} · {r.address} · {shortDate(r.created_at)}
                  </span>
                </div>
                <details>
                  <summary className="small">Their mail</summary>
                  <div className="mm-b small" style={{ whiteSpace: 'pre-line' }}>
                    {r.their_text || ''}
                  </div>
                </details>
                <textarea
                  rows={6}
                  aria-label={`Reply for ${r.ref}`}
                  value={text[r.id] ?? r.body_text}
                  onChange={e => setText(t => ({ ...t, [r.id]: e.target.value }))}
                />
                <p className="mbar">
                  <button
                    type="button"
                    className="btn primary"
                    data-ok
                    onClick={() => {
                      const v = text[r.id] ?? r.body_text;
                      void act(
                        () => api(`/maildesk/outbound/${r.id}/confirm`, { method: 'POST', body: v !== r.body_text ? { body: v } : {} }),
                        'Confirmed: sending',
                      );
                    }}
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    className="btn"
                    data-no
                    onClick={() => void act(() => api(`/maildesk/outbound/${r.id}/cancel`, { method: 'POST' }), 'Not sent')}
                  >
                    Don't send
                  </button>
                </p>
              </div>
            ))
          : q.data && <EmptyState title="All clear" line="No auto-reply is waiting." />}
      </div>
    </>
  );
}
