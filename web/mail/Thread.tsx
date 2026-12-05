// One mail thread: its messages (kept attachments open through ONE Desk), take it, lane, hold / close / reject, Forward
// to a service (a desk ticket), the reply box with quick answers and Suggest a reply, the preview before sending, the
// 10-second Undo, and internal notes. While a reply is going out the page reads itself again every few seconds; what is
// being typed stays.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useHost } from '../shared/host.tsx';
import { Dialog } from '../shared/dialog.tsx';
import { Avatar, Icon, shortDate } from '../shared/desk.tsx';
import { CustomFields, TypeFields, collectForm, type Svc } from '../shared/form.tsx';
import { isGeneral } from '../../public/shared.js';
import { LANES, LaneChip, STATUS, Sel, SlaChip, StatusPill } from './core.tsx';
import { Preview, Undo } from './Preview.tsx';

interface FileRow {
  id: string;
  file_name: string;
  size_bytes: number;
  mime: string;
}
interface Msg {
  id: string;
  dir: 'in' | 'out';
  from_name?: string;
  from_email: string;
  cc_list: string[];
  to_list: string[];
  received_at?: string;
  has_attachments?: boolean;
  files?: FileRow[];
  ai?: { summary: string } | null;
  ai_provider?: string;
  body_text?: string;
  origin?: string;
  state?: string;
  sent_by?: string;
  send_after?: string;
  sent_at?: string;
  error?: string;
}
export interface ThreadData {
  thread: {
    ref: string;
    subject?: string;
    status: string;
    lane: string;
    sla_state?: string;
    first_response_due_at?: string;
    first_responded_at?: string;
    owner?: string;
    owner_user_id?: string | null;
    category?: string;
    requester_email: string;
    requester_name?: string;
  };
  channel: { address: string; display_name?: string; mode: string; default_service_id?: string };
  can: { work?: boolean; forward?: boolean; reply?: boolean };
  messages: Msg[];
  templates: { id: string; name: string; body: string }[];
  notes: { author?: string; created_at: string; body: string }[];
  others: { ref: string; subject?: string; status: string; created_at: string }[];
  desk?: { id: string; ticket_no: number; service: string; status: string; updated_at: string } | null;
  suggested_service?: { id: string; name: string } | null;
  ai?: { draft?: boolean; why?: string } | null;
}
const size = (b: number) => (b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
const Text = ({ t }: { t?: string }) => (
  <div className="mm-b">
    {String(t || '')
      .split('\n')
      .map((l, i, a) => (
        <span key={i}>
          {l}
          {i < a.length - 1 && <br />}
        </span>
      ))}
  </div>
);
export function Thread({ mref }: { mref: string }) {
  const { api, toast, tenant } = useHost();
  const [undo, setUndo] = useState<string | null>(null);
  const q = useQuery<ThreadData>({
    queryKey: ['mail', tenant(), 'thread', mref],
    queryFn: () => api(`/maildesk/threads/${encodeURIComponent(mref)}`),
    refetchInterval: x => (x.state.data?.messages.some(m => m.state === 'queued' || m.state === 'sending') ? 4000 : false),
  });
  const [body, setBody] = useState(''),
    [cc, setCc] = useState(''),
    [to, setTo] = useState(''),
    [dlg, setDlg] = useState<null | 'preview' | 'fwd' | 'hold' | 'rejected'>(null),
    [busyAi, setBusyAi] = useState(false);
  if (q.error) return <p className="err">{(q.error as Error).message}</p>;
  if (!q.data) return null;
  const d = q.data,
    t = d.thread,
    can = d.can,
    ref = t.ref;
  document.title = `${t.ref} · ONE Desk`;
  // everyone who wrote in this thread (a reply-all can bring in a third person); the latest writer is picked first
  const who = [...new Set([t.requester_email.toLowerCase(), ...d.messages.filter(m => m.dir === 'in').map(m => m.from_email.toLowerCase())])];
  const toNow = to && who.includes(to) ? to : who[who.length - 1];
  const reload = () => void q.refetch();
  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      if (ok) toast(ok);
    } catch (er) {
      toast((er as Error).message);
    }
    reload();
  };
  // a kept attachment: fetched through ONE Desk (signed in), opened in a new tab or saved
  const fileBlob = async (id: string, dl?: boolean) => {
    const r = await api<Response>(`/maildesk/threads/${ref}/files/${id}${dl ? '?download=1' : ''}`, { raw: true });
    if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error?.message || 'Could not open the file');
    return URL.createObjectURL(await r.blob());
  };
  const msg = (m: Msg) =>
    m.dir === 'in' ? (
      <article className="card mmsg in" key={m.id}>
        <div className="mm-h">
          <Avatar name={m.from_name || m.from_email} size={32} />
          <div>
            <b>{m.from_name || m.from_email}</b>{' '}
            <span className="muted small">
              &lt;{m.from_email}&gt;{m.cc_list.length ? ` · cc ${m.cc_list.join(', ')}` : ''}
            </span>
            <div className="muted small">
              {shortDate(m.received_at)}
              {m.has_attachments && !m.files?.length ? ' · has attachments (in Outlook)' : ''}
              {m.ai ? ` · read by ${m.ai_provider}: ${m.ai.summary}` : ''}
            </div>
          </div>
        </div>
        <Text t={m.body_text} />
        {!!m.files?.length && (
          <div className="mbar mfiles">
            {m.files.map(f => (
              <span className="mfile" key={f.id}>
                <Icon name="file" size={14} /> {f.file_name} <span className="muted small">{size(f.size_bytes)}</span>
                {/^(application\/pdf|image\/)/.test(f.mime) && (
                  <button
                    type="button"
                    className="btn"
                    data-fopen={f.id}
                    onClick={async () => {
                      const w = window.open('', '_blank');
                      try {
                        const u = await fileBlob(f.id);
                        if (w) w.location = u;
                        else location.href = u;
                      } catch (er) {
                        w?.close();
                        toast((er as Error).message);
                      }
                    }}
                  >
                    Open
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  data-fget={f.id}
                  onClick={async () => {
                    try {
                      const a = document.createElement('a');
                      a.href = await fileBlob(f.id, true);
                      a.download = f.file_name;
                      a.click();
                    } catch (er) {
                      toast((er as Error).message);
                    }
                  }}
                >
                  Download
                </button>
              </span>
            ))}
          </div>
        )}
      </article>
    ) : (
      <article className={`card mmsg out ${m.state}`} key={m.id}>
        <div className="mm-h">
          <span className="mchip mail">{m.origin === 'auto_ack' ? 'Auto-reply' : 'Reply'}</span>
          <div>
            <b>{m.sent_by || d.channel.display_name || d.channel.address}</b>{' '}
            <span className="muted small">
              to {m.to_list.join(', ')}
              {m.cc_list.length ? ` · cc ${m.cc_list.join(', ')}` : ''}
            </span>
            <div className="muted small">
              {
                {
                  pending_approval: 'Waiting for Confirm',
                  queued: `Sending ${shortDate(m.send_after)}`,
                  sending: 'Sending…',
                  sent: `Sent ${shortDate(m.sent_at)}`,
                  cancelled: 'Cancelled',
                  failed: `Not sent: ${m.error || ''}`,
                }[m.state || '']
              }
            </div>
          </div>
          {['queued', 'pending_approval'].includes(m.state || '') && can.work && (
            <button
              type="button"
              className="btn"
              data-undo={m.id}
              onClick={() => void act(() => api(`/maildesk/outbound/${m.id}/cancel`, { method: 'POST' }), 'Not sent')}
            >
              {m.state === 'queued' ? 'Undo' : 'Cancel'}
            </button>
          )}
        </div>
        <Text t={m.body_text} />
      </article>
    );
  const active = ['open', 'in_progress', 'hold'].includes(t.status);
  return (
    <div className="mthread">
      <div className="card">
        <div className="mt-h">
          <div>
            <div className="eyebrow">
              <span className="mono">{t.ref}</span> · {d.channel.address}
              {d.channel.mode !== 'live' ? ' · shadow mode: nothing is sent' : ''}
            </div>
            <h2 style={{ margin: '4px 0' }}>{t.subject || '(no subject)'}</h2>
            <div className="mbar">
              <StatusPill s={t.status} />
              <LaneChip l={t.lane} />
              <SlaChip w={t.sla_state} due={t.first_response_due_at} responded={!!t.first_responded_at} />
              <span className="muted small">
                {t.owner ? `Taken by ${t.owner}` : 'Not taken yet'}
                {t.category ? ` · ${t.category}` : ''}
                {t.first_response_due_at && !t.first_responded_at ? ` · reply by ${shortDate(t.first_response_due_at)}` : ''}
              </span>
            </div>
          </div>
        </div>
        {can.work && t.status !== 'forwarded' && (
          <div className="mbar" style={{ marginTop: 10 }}>
            {active && t.owner_user_id !== undefined && (
              <button
                type="button"
                className="btn"
                id="claim"
                onClick={() =>
                  void act(async () => {
                    try {
                      await api(`/maildesk/threads/${ref}/claim`, { method: 'POST' });
                    } catch (er) {
                      const m = (er as Error).message;
                      if (/already on this mail/.test(m) && confirm(`${m}. Take it over?`))
                        await api(`/maildesk/threads/${ref}/claim`, { method: 'POST', body: { take: true } });
                      else throw er;
                    }
                  }, 'It is yours')
                }
              >
                <Icon name="user" size={16} />
                Take it
              </button>
            )}
            <label className="small mbar">
              Lane{' '}
              <Sel
                key={t.lane}
                name="lane"
                opts={LANES.filter(([k]) => k !== 'review')}
                cur={t.lane === 'review' ? '' : t.lane}
                id="lane"
                onChange={e => void act(() => api(`/maildesk/threads/${ref}/lane`, { method: 'POST', body: { lane: e.target.value } }), 'Lane changed')}
              />
            </label>
            {['open', 'in_progress'].includes(t.status) && (
              <button type="button" className="btn" data-st="hold" onClick={() => setDlg('hold')}>
                Hold
              </button>
            )}
            {t.status === 'hold' && (
              <button
                type="button"
                className="btn"
                data-st="in_progress"
                onClick={() => void act(() => api(`/maildesk/threads/${ref}/status`, { method: 'POST', body: { status: 'in_progress' } }), STATUS.in_progress)}
              >
                Resume
              </button>
            )}
            {active ? (
              <>
                <button
                  type="button"
                  className="btn"
                  data-st="closed"
                  onClick={() => void act(() => api(`/maildesk/threads/${ref}/status`, { method: 'POST', body: { status: 'closed' } }), STATUS.closed)}
                >
                  Close
                </button>
                <button type="button" className="btn" data-st="rejected" onClick={() => setDlg('rejected')}>
                  Reject
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn"
                data-st="open"
                onClick={() => void act(() => api(`/maildesk/threads/${ref}/status`, { method: 'POST', body: { status: 'open' } }), STATUS.open)}
              >
                Open again
              </button>
            )}
            {can.forward && (
              <button type="button" className="btn primary" id="fwd" onClick={() => setDlg('fwd')}>
                <Icon name="swap" size={16} />
                Forward to service{d.suggested_service ? `: ${d.suggested_service.name}` : ''}
              </button>
            )}
          </div>
        )}
        {d.desk && (
          <div className="queuebar" style={{ marginTop: 10 }}>
            <Icon name="ticket" size={20} />
            <span>
              <b>
                Desk ticket #{d.desk.ticket_no} · {d.desk.service}
              </b>
              <span className="small">
                Status: {STATUS[d.desk.status] || d.desk.status} (from the desk, updated {shortDate(d.desk.updated_at)}). The desk handles it from here.
              </span>
            </span>
            <a className="btn" href={`#/c/t/${d.desk.id}`}>
              Open ticket
            </a>
          </div>
        )}
      </div>
      {d.messages.map(msg)}
      {can.reply && (
        <form
          className="card"
          id="rf"
          onSubmit={e => {
            e.preventDefault();
            setDlg('preview');
          }}
        >
          {who.length > 1 ? (
            <>
              <label htmlFor="rto" style={{ marginTop: 0 }}>
                Reply from {d.channel.address} to
              </label>
              <select id="rto" name="to" value={toNow} onChange={e => setTo(e.target.value)}>
                {who.map(x => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              <label htmlFor="rb">Reply</label>
            </>
          ) : (
            <label htmlFor="rb" style={{ marginTop: 0 }}>
              Reply from {d.channel.address} to {t.requester_email}
            </label>
          )}
          {!!d.templates.length && (
            <select
              id="tpl"
              name="tpl"
              aria-label="Quick answer"
              value=""
              onChange={e => {
                const x = d.templates.find(y => y.id === e.target.value);
                if (!x) return;
                setBody(
                  b =>
                    (b ? b + '\n\n' : '') +
                    x.body
                      .replace(/\{\{\s*first_name\s*\}\}/g, (t.requester_name || '').split(/\s+/)[0] || 'Sir/Madam')
                      .replace(/\{\{\s*ref\s*\}\}/g, t.ref)
                      .replace(/\{\{\s*\w+\s*\}\}/g, ''),
                );
              }}
            >
              <option value="">Quick answer…</option>
              {d.templates.map(x => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          )}
          <textarea
            id="rb"
            name="body"
            rows={7}
            required
            maxLength={20000}
            placeholder="Write the reply. The mailbox signature is added below it."
            value={body}
            onChange={e => setBody(e.target.value)}
          />
          <label htmlFor="rcc">
            Copy (cc) <small>(optional, comma-separated)</small>
          </label>
          <input id="rcc" name="cc" placeholder="name@smru.edu.in" value={cc} onChange={e => setCc(e.target.value)} />
          <p className="mbar">
            <button className="btn primary" value="preview">
              <Icon name="eye" size={16} />
              Preview and send
            </button>
            {d.ai?.draft && (
              <button
                type="button"
                className="btn"
                id="aidraft"
                disabled={busyAi}
                onClick={async () => {
                  if (body.trim() && !confirm('Replace what you wrote with a suggested reply?')) return;
                  setBusyAi(true);
                  try {
                    const r = await api<{ text: string; missing?: string[] }>(`/maildesk/threads/${ref}/draft`, { method: 'POST' });
                    setBody(r.text);
                    document.getElementById('rb')?.focus();
                    toast(r.missing?.length ? `Draft ready. Fill in: ${r.missing.join(', ')}` : 'Draft ready: read it and change what is needed');
                  } catch (er) {
                    toast((er as Error).message);
                  }
                  setBusyAi(false);
                }}
              >
                {busyAi ? (
                  'Writing…'
                ) : (
                  <>
                    <Icon name="idea" size={16} />
                    Suggest a reply
                  </>
                )}
              </button>
            )}
          </p>
          <p className="muted small">
            You see exactly what goes out (with a spelling check) before it is sent, then have 10 seconds to undo.
            {d.ai && !d.ai.draft && d.ai.why ? ` AI drafts are off: ${d.ai.why}.` : ''}
          </p>
        </form>
      )}
      <section className="card">
        <div className="chead">
          <Icon name="pencil" size={16} />
          <span>Internal notes</span>
          <span className="muted small">never mailed</span>
        </div>
        {d.notes.length ? (
          d.notes.map((n, i) => (
            <div className="mnote" key={i}>
              <b>{n.author || 'ONE Desk'}</b> <span className="muted small">{shortDate(n.created_at)}</span>
              <Text t={n.body} />
            </div>
          ))
        ) : (
          <p className="muted small">No notes yet.</p>
        )}
        {can.work && (
          <form
            id="nf"
            className="mbar"
            onSubmit={e => {
              e.preventDefault();
              const f = e.currentTarget,
                v = (f.elements.namedItem('body') as HTMLInputElement).value;
              void act(() => api(`/maildesk/threads/${ref}/notes`, { method: 'POST', body: { body: v } }), 'Note added').then(() => f.reset());
            }}
          >
            <input name="body" required maxLength={4000} placeholder="Add a note for the team" aria-label="Note" />
            <button className="btn">Add</button>
          </form>
        )}
      </section>
      {!!d.others.length && (
        <section className="card">
          <div className="chead">
            <Icon name="history" size={16} />
            <span>Earlier mail from this sender</span>
          </div>
          {d.others.map(o => (
            <p key={o.ref}>
              <a href={`#/c/mail/t/${o.ref}`}>
                <span className="mono">{o.ref}</span> {o.subject || '(no subject)'}
              </a>{' '}
              <span className="muted small">
                {STATUS[o.status] || o.status} · {shortDate(o.created_at)}
              </span>
            </p>
          ))}
        </section>
      )}
      {dlg === 'preview' && (
        <Preview
          mref={ref}
          body={{ body, to: who.length > 1 ? toNow : undefined, cc: cc.split(/[,;\s]+/).filter(Boolean) }}
          onClose={() => setDlg(null)}
          onSent={id => {
            setBody('');
            setUndo(id);
            reload();
          }}
        />
      )}
      {(dlg === 'hold' || dlg === 'rejected') && <StatusDialog s={dlg} mref={ref} onClose={() => (setDlg(null), reload())} />}
      {dlg === 'fwd' && <Forward d={d} onClose={() => setDlg(null)} />}
      {undo && <Undo id={undo} mref={ref} onDone={() => (setUndo(null), reload())} />}
    </div>
  );
}
function StatusDialog({ s, mref, onClose }: { s: 'hold' | 'rejected'; mref: string; onClose: () => void }) {
  const { api, toast } = useHost();
  const [err, setErr] = useState('');
  return (
    <Dialog
      onClose={onClose}
      ok="Save"
      error={err}
      onSubmit={async f => {
        try {
          await api(`/maildesk/threads/${mref}/status`, {
            method: 'POST',
            body: { status: s, note: (f.elements.namedItem('note') as HTMLTextAreaElement).value },
          });
          toast(STATUS[s]);
          (f.closest('dialog') as HTMLDialogElement).close();
        } catch (e) {
          setErr((e as Error).message);
        }
      }}
    >
      <h2>{s === 'hold' ? 'Put on hold' : 'Reject'}</h2>
      <label>
        Why? <small>(an internal note)</small>
      </label>
      <textarea name="note" rows={3} required={s === 'rejected'} maxLength={2000} />
    </Dialog>
  );
}
// Forward to service: the desk's own ticket form (the service's questions), filled from the mail; the desk makes the ticket
function Forward({ d, onClose }: { d: ThreadData; onClose: () => void }) {
  const { api, toast } = useHost();
  const q = useQuery<(Svc & { is_active?: boolean | number })[]>({ queryKey: ['services'], queryFn: () => api('/services') });
  const t = d.thread,
    first = d.messages.find(m => m.dir === 'in');
  const services = (q.data || []).filter(s => s.is_active);
  const [pick, setPick] = useState(''),
    [err, setErr] = useState('');
  if (!q.data) return null;
  if (!services.length) {
    toast('This campus has no services yet');
    onClose();
    return null;
  }
  const id = pick || d.suggested_service?.id || d.channel.default_service_id || services[0].id,
    svc = services.find(s => s.id === id) || services[0],
    gen = isGeneral(svc.form_schema || {});
  return (
    <Dialog
      onClose={onClose}
      ok="Forward"
      error={err}
      onSubmit={async f => {
        const el = f.elements as unknown as Record<string, HTMLInputElement>;
        try {
          const r = await api<{ ticket_no: number; ticket_id: string; files?: number; files_skipped?: string[] }>(`/maildesk/threads/${t.ref}/forward`, {
            method: 'POST',
            body: {
              service_id: svc.id,
              name: (f.elements.namedItem('name') as HTMLInputElement).value,
              subject: el.subject.value,
              location: el.location.value || undefined,
              description: el.description.value,
              form_data: collectForm(f, svc),
              attach_files: !!el.attach_files?.checked,
            },
          });
          toast(
            `Desk ticket #${r.ticket_no} made${r.files ? ` with ${r.files} file${r.files === 1 ? '' : 's'}` : ''}${r.files_skipped?.length ? ` (not sent: ${r.files_skipped.join(', ')})` : ''}`,
          );
          location.hash = '#/c/t/' + r.ticket_id;
        } catch (e) {
          setErr((e as Error).message);
        }
      }}
    >
      <h2>Forward to a service</h2>
      <p className="muted small">
        This makes a normal desk ticket for {t.requester_email}. The desk sends its usual mails and the service handles it from there. This mail leaves the mail
        list.
      </p>
      <label>Service</label>
      <select name="service_id" id="fsvc" value={svc.id} onChange={e => setPick(e.target.value)}>
        {services.map(s => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </select>
      <label>Name</label>
      <input name="name" defaultValue={t.requester_name || ''} required maxLength={120} />
      <label>Subject</label>
      <input name="subject" defaultValue={t.subject || ''} required maxLength={200} />
      <div id="floc" style={{ display: gen ? '' : 'none' }}>
        <label>Location</label>
        <input name="location" maxLength={200} required={gen} />
      </div>
      <div id="ftf" key={'t' + svc.id}>
        <TypeFields svc={svc} />
      </div>
      <div id="fcf" key={'c' + svc.id}>
        <CustomFields svc={svc} />
      </div>
      <label>Description</label>
      <textarea name="description" rows={5} maxLength={8000} defaultValue={first?.body_text || ''} />
      {d.messages.some(m => m.files?.length) && (
        <label className="small">
          <input type="checkbox" name="attach_files" defaultChecked /> Send the mail's photos and PDFs with the ticket (the desk takes up to 4, 5 MB each)
        </label>
      )}
    </Dialog>
  );
}
