// One ticket (#/c/t/<id>): its details, the activity timeline, the update form (status, hold reason, ready-made
// sentences, notices and policies to share, photos, internal), the SLA, my reminders, the people, priority; transfer,
// join, split, the answer to a reopen request, extend the due time. Phones get an app bar, three sections and the update
// form as a bottom sheet. Keys: h hold, c close, r reject, t transfer.
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { ACTIVE, MEAL_NAMES, PRIORITIES, STATUSES, STATUS_INFO, allowedTargets, campusOn, fieldsOf } from '../../public/shared.js';
import { useHost } from '../shared/host.tsx';
import { Avatar, CardHead, Icon, Pill, PriorityTag, RtBadge, Tile, cap, cx, fmt, fmtLeft, shortDate, ticketStatus, type TicketRow } from '../shared/desk.tsx';
import { Thumbs, readFiles, useFileCount, type Att } from '../shared/files.tsx';
import { ActionSheet, type SheetRow } from '../shared/sheet.tsx';
import { usePreview } from './preview.tsx';
import { ExtendDialog, JoinDialog, RemindDialog, ReopenDialog, SharePicker, SplitDialog, TransferDialog, type Shareable } from './dialogs.tsx';

interface Ev {
  id: string;
  event_type: string;
  from_value?: string;
  to_value?: string;
  meta?: string;
  body?: string;
  is_internal?: number | boolean;
  created_at: string;
  actor_name?: string;
  actor_type?: string;
}
interface Requestor {
  id: string;
  name: string;
  is_first?: boolean;
  ticket_no?: string;
  description?: string;
  department?: string;
  identifier?: string;
  contact: string;
  raised_at: string;
  event_id?: string;
  detached_at?: string;
  detached_to?: string;
}
interface T extends Omit<TicketRow, 'service' | 'requestor'> {
  service_id: string;
  service: { id: string; name: string; form_schema?: string } & Record<string, unknown>;
  description?: string;
  channel: string;
  form_data?: Record<string, unknown>;
  requestor: { name: string; requestor_type?: string; department?: string; identifier?: string; email?: string; phone?: string };
  requestor_history?: { id: string; ticket_no: string; status: string }[];
  requestors?: Requestor[];
  providers: { name: string; phone?: string }[];
  events: Ev[];
  attachments: Att[];
  reminders?: { id: string; note: string; remind_at: string; fired_at?: string }[];
  hold_reasons: { key: string; label: string; hours: number }[];
  hold_label?: string;
  hold_over?: boolean;
  sla_left_min: number;
  held_minutes?: number;
  queue?: { queue_no: number; waiting: number; lands_on: string } | null;
  joined_into?: string;
  joined_into_no?: string;
  tracking_url: string;
  location_key?: string;
  problem_key?: string;
  reopen_request?: { by?: string; at: string; note?: string; can_decide: boolean; deciders: string[] } | null;
}
const meta = (e: Ev) => {
  try {
    return JSON.parse(e.meta || '{}');
  } catch {
    return {};
  }
};
const ST_VAR: Record<string, string> = { open: 'open', in_progress: 'progress', hold: 'hold', closed: 'closed', overdue: 'overdue' };
const stName = (v?: string) => ((STATUS_INFO as Record<string, string[]>)[v || ''] || [v])[0];
const evLabel = (e: Ev) =>
  ({
    notice_seen: 'Read a team notice before raising',
    escalated: `Escalated to ${e.to_value}`,
    created: `Created in ${e.to_value}${meta(e).split_from ? ` · split out of #${meta(e).split_from}` : ''}`,
    transferred: `Transferred ${e.from_value} → ${e.to_value}`,
    status_changed: (m =>
      `${stName(e.from_value)} → ${stName(e.to_value)}${m.hold_reason ? ' · ' + m.hold_reason : ''}${m.points != null ? ` · ${m.points > 0 ? '+' : ''}${m.points} pts` : ''}`)(
      meta(e),
    ),
    note: 'Note',
    reopened: 'Reopened',
    reopen_requested: 'Reopen requested',
    reopen_declined: 'Reopen declined',
    landed: 'Reached the team from the daily queue',
    due_extended: `Due extended to ${fmt(e.to_value)}`,
    merged: 'Also reported (same problem, same day)',
    joined: 'Joined another ticket into this one',
    joined_into: `Joined into #${e.to_value}`,
    split_out: 'Split a student out as their own ticket',
    split_back: 'Split a student back to their own ticket',
    separated: 'Split back out of a shared ticket',
    priority_changed: `Priority ${cap(e.from_value)} → ${cap(e.to_value)}${meta(e).reason ? ' · ' + meta(e).reason : ''}`,
  })[e.event_type] || e.event_type;
// timeline dot: a status change takes the new status's colour; reopened = Open; priority = red; created = accent; the rest grey
const evDot = (e: Ev) =>
  e.event_type === 'status_changed'
    ? `var(--st-${ST_VAR[e.to_value || ''] || 'neutral'})`
    : e.event_type === 'reopened'
      ? 'var(--st-open)'
      : e.event_type === 'priority_changed'
        ? 'var(--st-overdue)'
        : e.event_type === 'created'
          ? 'var(--accent)'
          : e.event_type === 'reopen_requested'
            ? 'var(--st-hold)'
            : 'var(--st-neutral)';
type Dlg = { k: 'remind' | 'transfer' | 'extend' | 'join' | 'share' } | { k: 'split'; q: Requestor } | { k: 'reopen'; accept: boolean } | { k: 'sheet' } | null;

export function Ticket({ id }: { id: string }) {
  const { api, toast, desk, role, bell, tenant } = useHost();
  const admin = role?.() !== 'provider';
  const q = useQuery<{ t: T; services: { id: string; name: string; is_active?: number | boolean }[]; phr: { phrases?: Record<string, string[]> } }>({
    queryKey: ['ticket', tenant(), id],
    queryFn: async () => {
      const [t, services] = await Promise.all([api<T>('/tickets/' + id), api('/services')]);
      const phr = await api('/reply-phrases?service=' + t.service.id).catch(() => ({ phrases: {} }));
      return { t, services, phr };
    },
  });
  useEffect(() => {
    document.body.classList.add('on-ticket'); // phones: this page has its own app bar and bottom action bar
    return () => document.body.classList.remove('on-ticket');
  }, []);
  const pv = usePreview();
  const [dlg, setDlg] = useState<Dlg>(null),
    [seg, setSeg] = useState(() => sessionStorage.getItem('tkseg') || 'activity'),
    [sheet, setSheet] = useState(false),
    [to, setTo] = useState(''),
    [internal, setInternal] = useState(false),
    [note, setNote] = useState(''),
    [shared, setShared] = useState<Shareable[]>([]),
    [shareList, setShareList] = useState<Shareable[]>([]),
    [busy, setBusy] = useState(false);
  const files = useFileCount();
  const toSel = useRef<HTMLSelectElement>(null),
    noteBox = useRef<HTMLTextAreaElement>(null),
    form = useRef<HTMLFormElement>(null);
  const t = q.data?.t;
  const toNow = to || t?.status || '';
  // the status box: a change sent by a script (or a test) does not bubble; it is read here all the same
  useEffect(() => {
    const el = toSel.current;
    if (!el) return;
    const on = () => flushSync(() => setTo(el.value));
    el.addEventListener('change', on);
    return () => el.removeEventListener('change', on);
  }, [t?.id]);
  // keys: h hold, c close, r reject, t transfer (never while typing or with a window open)
  useEffect(() => {
    if (!t) return;
    const targets = allowedTargets(t.status) as string[],
      live = [...ACTIVE, 'hold'].includes(t.status);
    const onKey = (e: KeyboardEvent) => {
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        !location.hash.startsWith('#/c/t/') ||
        /INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName) ||
        document.querySelector('dialog')
      )
        return;
      const m = ({ h: 'hold', c: 'closed', r: 'rejected' } as Record<string, string>)[e.key];
      if (m && targets.includes(m)) {
        setTo(m);
        noteBox.current?.focus();
      }
      if (e.key === 't' && live) setDlg({ k: 'transfer' });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [t]);
  if (q.error) return <p className="err">{(q.error as Error).message}</p>;
  if (!t || !q.data) return null;
  const S = desk!(),
    tn = S.me.tenants.find(x => x.id === S.tenant);
  const reload = () => {
    setTo('');
    setNote('');
    setShared([]);
    setInternal(false);
    form.current?.reset();
    void q.refetch();
  };
  const targets = allowedTargets(t.status) as string[];
  const HINT: Record<string, string> = {
    same: 'Keeps the status and adds a note.',
    open: 'Reopens the ticket with a fresh target; the service providers are emailed.',
    in_progress: t.status === 'hold' ? 'Resumes work. The target moves forward by the time spent on hold.' : 'Tells the requester that work has started.',
    hold: 'Pauses the target clock. Pick a reason below; each has its own time limit, and going past it costs points.',
    closed: `The requester can reopen within ${tn?.reopen_window_days ?? 7} days. Add a proof photo if you can.`,
    rejected: 'Write the reason. The requester is told and can raise a new ticket.',
  };
  const schema = t.service.form_schema ? (fieldsOf(JSON.parse(t.service.form_schema)) as { key: string; label: string }[]) : [];
  const fdRaw = t.form_data || {};
  const fd = Object.entries(fdRaw)
    .filter(([k, v]) => v !== '' && v != null && !/_label$/.test(k) && k !== 'food_location')
    .map(([k, v]) => [
      schema.find(f => f.key === k)?.label || cap(k.replace(/^(loc|stu|food)_/, '').replace(/_/g, ' ')),
      k === 'food_category'
        ? String(fdRaw.food_category_label || v)
        : k === 'meal'
          ? String(fdRaw.meal_label || (MEAL_NAMES as Record<string, string>)[String(v)] || v)
          : Array.isArray(v)
            ? v.join(', ')
            : String(v),
    ]);
  const live = [...ACTIVE, 'hold'].includes(t.status),
    r = t.requestor,
    shown = ticketStatus(t as unknown as TicketRow);
  const work = live && !t.joined_into_no; // a joined ticket is worked on the one it went into: its banner stays, the form, Join and Transfer go
  // SLA: the tag, the big value, and how much of the window is used (by the clock, from when the ticket reached the team)
  const start = new Date(t.lands_at || t.created_at).getTime(),
    due = new Date(t.due_at || 0).getTime(),
    used = Math.max(0, Math.min(100, Math.round((100 * (Date.now() - start)) / Math.max(1, due - start))));
  const dayOf = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d),
    dd = Math.round((+new Date(dayOf(new Date(due))) - +new Date(dayOf(new Date()))) / 864e5);
  const act = ACTIVE.includes(t.status);
  const slaTag = !act ? null : t.sla_left_min < 0 ? (
    <span className="tag danger">Overdue</span>
  ) : t.sla_left_min <= 24 * 60 ? (
    <span className="tag warn">{dd <= 0 ? 'Due today' : dd === 1 ? 'Due tomorrow' : 'Due soon'}</span>
  ) : null;
  const sug = t.kind === 'suggestion';
  const slaBig = sug
    ? 'Suggestion'
    : t.queue
      ? `Queue no. ${t.queue.queue_no}`
      : act
        ? fmtLeft(t.sla_left_min) + (t.sla_left_min < 0 ? ' late' : '')
        : t.status === 'hold'
          ? 'On hold'
          : stName(t.status);
  const slaSub = sug
    ? 'An idea from the requester: no target time, never overdue.'
    : t.queue
      ? `of ${t.queue.waiting} waiting · reaches the team on ${t.queue.lands_on}`
      : act
        ? `${t.sla_left_min < 0 ? 'Past the SLA' : 'Working time left'} · due ${shortDate(t.due_at)}`
        : t.status === 'hold'
          ? `${t.hold_label || ''} · ${t.hold_over ? 'hold limit passed' : 'resume by'} ${shortDate(t.hold_due_at)} · SLA clock paused`
          : t.closed_at
            ? shortDate(t.closed_at)
            : '';
  const same = toNow === t.status;
  const step = same ? 'note' : toNow === 'in_progress' && t.status === 'hold' ? 'open' : toNow,
    phrases = (q.data.phr.phrases || {})[step] || [];
  const shareOn = campusOn(tn, 'notices') || campusOn(tn, 'policies');
  const evs = t.events,
    last = evs.length - 1;
  const pickSeg = (k: string) => {
    setSeg(k);
    sessionStorage.setItem('tkseg', k);
  };
  const back = (e: React.MouseEvent) => {
    e.preventDefault();
    if (history.length > 1) history.back();
    else location.hash = '#/c';
  };
  const doneRem = async (mid: string, wasDue: boolean) => {
    try {
      await api(`/reminders/${mid}/done`, { method: 'POST' });
      toast(wasDue ? 'Reminder done' : 'Reminder removed');
      bell?.();
      reload();
    } catch (er) {
      toast((er as Error).message);
    }
  };
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = e.currentTarget,
      n = note.trim(),
      hold = (f.elements.namedItem('hold_reason') as HTMLSelectElement | null)?.value || '',
      closeEarlier = !!(f.elements.namedItem('close_earlier') as HTMLInputElement | null)?.checked;
    if (!n) return toast('Write a note first');
    if (toNow === 'hold' && !hold) return toast('Pick a hold reason');
    setBusy(true);
    try {
      let final = n,
        approved = false;
      const shareIds = internal ? [] : shared.map(x => x.id);
      const inputs = f.querySelectorAll<HTMLInputElement>('.f-act');
      if (!internal) {
        const p = await pv.ask(
          id,
          { to: toNow, note: n, hold_reason: hold, shared: shareIds, close_earlier: toNow === 'closed' && closeEarlier },
          r?.name || '',
          [...inputs].reduce((k, i) => k + (i.files?.length || 0), 0),
        );
        if (p == null) return setBusy(false);
        final = p;
        approved = true;
      }
      const body = { note: final, body: final, approved, typed: n, is_internal: internal, shared: shareIds, files: await readFiles(inputs) };
      if (same) {
        await api(`/tickets/${id}/notes`, { method: 'POST', body });
        toast('Note added');
      } else {
        const res = await api<{ points?: number; closed_earlier?: number }>(`/tickets/${id}/status`, {
          method: 'POST',
          body: { ...body, to: toNow, hold_reason: hold, close_earlier: closeEarlier },
        });
        toast(
          (res.points != null
            ? `Closed · ${res.points > 0 ? '+' : ''}${res.points} points`
            : `Status: ${(STATUS_INFO as Record<string, string[]>)[toNow][0]}`) + (res.closed_earlier ? ` · ${res.closed_earlier} earlier closed too` : ''),
        );
      }
      sessionStorage.setItem('tkseg', 'activity');
      setSheet(false);
      reload();
    } catch (er) {
      toast((er as Error).message);
      if ((er as { status?: number }).status === 409) reload();
    }
    setBusy(false);
  };
  const flags = (
    <>
      {sug && (
        <span className="pill sugg">
          <Icon name="idea" size={12} />
          Suggestion
        </span>
      )}
      {!!t.is_internal && <span className="pill">Internal</span>}
      {t.escalated_name && live && <span className="pill">Escalated</span>}
      {t.queue && <span className="pill">In queue</span>}
    </>
  );
  const rems = t.reminders || [],
    prev = t.requestor_history || [];
  const checked = (k: string, n: string, more?: Record<string, unknown>) => pv.checked(id, r?.name || '', k, n, more);
  const moreRows: SheetRow[] = [
    ['alarm', 'Remind me later', () => setDlg({ k: 'remind' })],
    ...(live
      ? ([
          ['swap', 'Transfer to another service', () => setDlg({ k: 'transfer' })],
          ['users', 'Join another ticket into this one', () => setDlg({ k: 'join' })],
        ] as SheetRow[])
      : []),
    ...(admin && live ? ([['clock', 'Extend due time', () => setDlg({ k: 'extend' })]] as SheetRow[]) : []),
    ['eye', "Open the requester's view", () => window.open(t.tracking_url, '_blank', 'noopener')],
    ['copy', 'Copy the ticket number', () => navigator.clipboard?.writeText(t.ticket_no).then(() => toast('Number copied'))],
  ];
  const close = () => setDlg(null);
  return (
    <div className="tkp" data-seg={seg}>
      <div className="tk-appbar m-only">
        <button type="button" className="ibtn" data-back aria-label="Back to my tickets" onClick={back}>
          <Icon name="back" size={22} />
        </button>
        <div className="tk-abt">
          <b>Ticket</b>
          <span className="mono">#{t.ticket_no}</span>
        </div>
        <a className="ibtn" href={t.tracking_url} target="_blank" rel="noopener" aria-label="Requester's view">
          <Icon name="eye" size={20} />
        </a>
        <button type="button" className="ibtn" id="tkmore" aria-label="More actions" aria-haspopup="dialog" onClick={() => setDlg({ k: 'sheet' })}>
          <Icon name="more" size={20} />
        </button>
      </div>
      <a href="#/c" className="backlink d-only" data-back onClick={back}>
        <Icon name="back" size={16} />
        Back to my tickets
      </a>
      <div className="tk-title">
        <div>
          <div className="tk-ids">
            <span className="mono d-only">#{t.ticket_no}</span>
            <Pill s={shown} />
            <PriorityTag p={t.priority} asPill />
            {flags}
          </div>
          <h1>{t.subject}</h1>
          <div className="tk-sub">
            <span>{t.service.name}</span>
            <span className="d-only"> · Raised via {String(t.channel).replace('_', ' ')} by</span>
            <span className="m-only"> ·</span> <span>{r.name}</span>
          </div>
        </div>
        <div className="tk-acts d-only">
          <a className="btn" href={t.tracking_url} target="_blank" rel="noopener">
            <Icon name="eye" size={16} />
            Requester's view
          </a>
          {work && (
            <>
              <button type="button" className="btn" id="joinbtn" onClick={() => setDlg({ k: 'join' })}>
                <Icon name="users" size={16} />
                Join ticket…
              </button>
              <button type="button" className="btn" id="tr" onClick={() => setDlg({ k: 'transfer' })}>
                <Icon name="swap" size={16} />
                Transfer
              </button>
            </>
          )}
        </div>
      </div>
      {t.joined_into_no && (
        <div className="helper joinedto">
          <Icon name="users" size={14} />
          <span>
            Joined into <a href={`#/c/t/${t.joined_into}`}>#{t.joined_into_no}</a>. Its students and updates are there now.
          </span>
        </div>
      )}
      <div className="tk-cols">
        <div className="segs m-only" role="tablist" aria-label="Ticket sections">
          {[
            ['activity', 'Activity'],
            ['details', 'Details'],
            ['people', 'People'],
          ].map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={seg === k} data-seg={k} onClick={() => pickSeg(k)}>
              {l}
              {k === 'activity' && (
                <>
                  {' '}
                  <span className="cnt">{evs.length}</span>
                </>
              )}
            </button>
          ))}
        </div>
        {t.reopen_request && (
          <section className="card reoreq">
            <div className="reo-h">
              <Tile icon="history" />
              <div>
                <b>Reopen requested</b>
                <div className="psub">
                  {t.reopen_request.by || r.name} · {shortDate(t.reopen_request.at)}
                </div>
              </div>
            </div>
            {t.reopen_request.note && <div className="bubble">{t.reopen_request.note}</div>}
            {t.reopen_request.can_decide ? (
              <>
                <div className="psub">
                  Reply with a note below if you need more detail first. Accepting reopens the ticket with a fresh target; the requester is emailed either way.
                </div>
                <div className="reo-acts">
                  <button type="button" className="btn primary" data-reo="accept" onClick={() => setDlg({ k: 'reopen', accept: true })}>
                    <Icon name="history" size={16} />
                    Accept and reopen
                  </button>
                  <button type="button" className="btn" data-reo="decline" onClick={() => setDlg({ k: 'reopen', accept: false })}>
                    Decline
                  </button>
                </div>
              </>
            ) : (
              <div className="psub">Waiting for {t.reopen_request.deciders.join(' or ') || 'the provider who closed it'} to accept or decline.</div>
            )}
          </section>
        )}
        <div className="tk-main">
          <section className="card sec-details">
            <div className="issue">
              <div className="eyebrow up ic">
                <Tile icon="file" size={14} />
                Issue
              </div>
              <p>{t.description || t.subject}</p>
            </div>
            {t.location && (
              <div className="locrow m-only">
                <Icon name="pin" size={16} />
                <div>
                  <dt>Location</dt>
                  <dd>{t.location}</dd>
                </div>
              </div>
            )}
            <dl className="dlist">
              {t.location && (
                <div className="dli dli-loc">
                  <dt>Location</dt>
                  <dd>{t.location}</dd>
                </div>
              )}
              {[
                ...fd,
                ['Created', fmt(t.created_at)],
                ['Channel', cap(String(t.channel).replace('_', ' '))],
                ...(t.is_internal ? [['Kind', 'Internal request']] : []),
              ].map(([k, v], i) => (
                <div className="dli" key={i}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section className="card sec-activity">
            <div className="act-h">
              <CardHead icon="history">Activity</CardHead>
              <span className="act-n">
                {evs.length} event{evs.length === 1 ? '' : 's'}
                <span className="m-only"> · Newest first</span>
              </span>
            </div>
            <ol className="tl">
              {evs.map((e, i) => (
                <li key={e.id} className={i === last ? 'latest' : ''}>
                  <span className="rail">
                    <i style={{ background: evDot(e) }}></i>
                  </span>
                  <div className="tlc">
                    <div className="tlt">
                      <b>{evLabel(e)}</b>
                      {!!e.is_internal && <span className="tag">Internal</span>}
                    </div>
                    <div className="tlm">
                      {shortDate(e.created_at)} · {e.actor_name || e.actor_type || ''}
                    </div>
                    {e.body && <div className="bubble evtext">{e.body}</div>}
                    {(meta(e).shared || []).map((x: { kind: string; team: string; title: string }, k: number) => (
                      <div className="shrd" key={k}>
                        <Icon name={x.kind === 'policy' ? 'file' : 'notice'} size={15} />
                        <span>
                          <small>
                            Shared {x.kind === 'policy' ? 'policy' : 'notice'} · {x.team}
                          </small>
                          <b>{x.title}</b>
                        </span>
                      </div>
                    ))}
                    {meta(e).original && (
                      <div className="typed muted small" title="Only staff see this">
                        Typed as: “{meta(e).original}” · tidied for the requester
                      </div>
                    )}
                    <Thumbs files={t.attachments.filter(a => a.event_id === e.id)} />
                  </div>
                </li>
              ))}
            </ol>
            <form id="act" className={cx('upd', sheet && 'open')} aria-labelledby="updT" hidden={!!t.joined_into_no} ref={form} onSubmit={e => void submit(e)}>
              <div className="upd-h">
                <div className="chead" id="updT">
                  <Tile icon="pencil" />
                  <span>Update this ticket</span>
                </div>
                <button type="button" className="msheet-x m-only" id="updX" aria-label="Close" onClick={() => setSheet(false)}>
                  <Icon name="x" size={20} />
                </button>
              </div>
              <label htmlFor="to">
                Status<span className="m-only"> · now {stName(t.status)}</span>
              </label>
              <select name="to" id="to" ref={toSel} value={toNow} onChange={e => setTo(e.target.value)} autoFocus={sheet}>
                {(STATUSES as string[]).map(s2 => (
                  <option key={s2} value={s2} disabled={s2 !== t.status && !targets.includes(s2)}>
                    {(STATUS_INFO as Record<string, string[]>)[s2][0]}
                    {s2 === t.status ? ' (current)' : ''}
                  </option>
                ))}
              </select>
              <div className="helper" id="tohint">
                {HINT[same ? 'same' : toNow]}
              </div>
              <div id="holdrow" hidden={toNow !== 'hold'}>
                <label>Why is it on hold?</label>
                <select name="hold_reason">
                  {t.hold_reasons.map(x => (
                    <option key={x.key} value={x.key}>
                      {x.label} — {x.hours}h limit
                    </option>
                  ))}
                </select>
              </div>
              <label htmlFor="unote">Note</label>
              <div className="phr" id="phr" aria-label="Ready-made sentences">
                {phrases.map((x, i) => (
                  <button
                    key={i}
                    type="button"
                    className="phc"
                    data-ph={i}
                    onClick={() => {
                      const v = note.trim();
                      setNote((v ? v + (/[.!?]$/.test(v) ? ' ' : '. ') : '') + x);
                      noteBox.current?.focus();
                    }}
                  >
                    {x}
                  </button>
                ))}
              </div>
              <textarea
                name="note"
                id="unote"
                ref={noteBox}
                required
                rows={4}
                placeholder="What did you do, or why this change? Tap a sentence above, or type your own."
                value={note}
                onChange={e => setNote(e.target.value)}
              />
              <div id="shrow" data-off={shareOn ? undefined : ''} hidden={internal || !shareOn}>
                <div id="shsel">
                  {shared.map((x, i) => (
                    <div className="shrd" key={x.id}>
                      <Icon name={x.kind === 'policy' ? 'file' : 'notice'} size={15} />
                      <span>
                        <small>
                          {x.kind === 'policy' ? 'Policy' : 'Notice'} · {x.team}
                        </small>
                        <b>{x.title}</b>
                      </span>
                      <button
                        type="button"
                        className="msheet-x"
                        data-shx={i}
                        aria-label={`Remove ${x.title}`}
                        onClick={() => setShared(s => s.filter(y => y.id !== x.id))}
                      >
                        <Icon name="x" size={16} />
                      </button>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn soft"
                  id="shadd"
                  onClick={async () => {
                    try {
                      setShareList(await api<Shareable[]>(`/tickets/${id}/shareable`));
                      setDlg({ k: 'share' });
                    } catch (er) {
                      toast((er as Error).message);
                    }
                  }}
                >
                  <Icon name="file" size={16} /> Add {[campusOn(tn, 'notices') && 'notice', campusOn(tn, 'policies') && 'policy'].filter(Boolean).join(' / ')}
                </button>
              </div>
              {t.location_key && t.problem_key && (
                <label id="earlyrow" className="chk" hidden={toNow !== 'closed'}>
                  <input type="checkbox" name="close_earlier" /> Also close earlier open tickets for the same problem and location
                </label>
              )}
              <div className="upd-row">
                <label className="iconbtn" aria-label="Attach a photo from camera">
                  <Icon name="camera" size={18} />
                  <input hidden type="file" accept="image/*" capture="environment" multiple data-source="camera" className="f-act" onChange={files.onChange} />
                </label>
                <label className="iconbtn" aria-label="Attach from gallery">
                  <Icon name="image" size={18} />
                  <input hidden type="file" accept="image/*,application/pdf" multiple data-source="gallery" className="f-act" onChange={files.onChange} />
                </label>
                <label className="chk">
                  <input type="checkbox" name="is_internal" checked={internal} onChange={e => setInternal(e.target.checked)} /> Internal — hide from requester
                </label>
                <span className="sp"></span>
                <button className="btn primary" id="go" disabled={busy}>
                  <Icon name="check" size={16} />
                  <span className="d-only">Update ticket</span>
                  <span className="m-only">Save update</span>
                </button>
              </div>
              <div className={cx('muted f-act-n', files.bad && 'err')} style={{ fontSize: 12 }}>
                {files.line}
              </div>
              <div className="helper" id="mailhint">
                {internal
                  ? 'Saved as an internal note. The requester will not be emailed.'
                  : "Before it goes out you'll see it corrected, inside the email the requester gets."}
              </div>
            </form>
          </section>
        </div>
        <aside className="tk-side">
          <div className="card side sla">
            <div className="chead">
              <Tile icon="clock" />
              <span>SLA</span>
              <span className="sp"></span>
              {slaTag}
            </div>
            <div className="sla-row">
              <span className="sla-tile m-only">
                <Icon name="clock" size={20} />
              </span>
              <div>
                <div className="sla-big">{slaBig}</div>
                <div className="sla-sub">{slaSub}</div>
              </div>
            </div>
            {act && !sug && (
              <div className="pbar" role="progressbar" aria-label="Share of the SLA window used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={used}>
                <i style={{ width: `${used}%`, ...(t.sla_left_min < 0 ? { background: 'var(--danger)' } : {}) }}></i>
              </div>
            )}
            {t.escalated_name && live && (
              <div className="sla-note danger">
                <Icon name="calert" size={15} />
                <span>
                  Escalated to {t.escalated_name} · {shortDate(t.escalated_at)}
                </span>
              </div>
            )}
            {!sug && (
              <div className="sla-foot">
                <span>Time on hold: {t.held_minutes ? fmtLeft(t.held_minutes) : '0m'}</span>
                {admin && live && (
                  <button type="button" className="linkbtn" id="ext" onClick={() => setDlg({ k: 'extend' })}>
                    Extend due time
                  </button>
                )}
              </div>
            )}
          </div>
          <div className="card side rem">
            <CardHead icon="alarm">My reminders</CardHead>
            {rems.length ? (
              rems.map(m => (
                <div className={cx('remrow', m.fired_at && 'due')} key={m.id}>
                  <div>
                    <b>{m.note}</b>
                    <div className="psub">
                      {m.fired_at ? 'Due since' : 'On'} {shortDate(m.remind_at)}
                    </div>
                  </div>
                  <button type="button" className="linkbtn" data-remdone={m.id} onClick={() => void doneRem(m.id, !!m.fired_at)}>
                    {m.fired_at ? 'Done' : 'Remove'}
                  </button>
                </div>
              ))
            ) : (
              <div className="psub">Need to check on this later? Set a reminder. The ticket stays as it is.</div>
            )}
            <button type="button" className="btn remadd" data-remadd onClick={() => setDlg({ k: 'remind' })}>
              <Icon name="alarm" size={16} />
              Remind me
            </button>
          </div>
          <div className="sec-people">
            <div className="card side">
              <CardHead icon="user">Requester</CardHead>
              <div className="person">
                <Avatar name={r.name} size={40} variant="accent" />
                <div>
                  <b>{r.name}</b> <RtBadge t={r.requestor_type || 'student'} />
                  <div className="psub">{[r.department, r.identifier].filter(Boolean).join(' · ')}</div>
                </div>
              </div>
              {r.email && (
                <a className="crow" href={`mailto:${r.email}`}>
                  <Icon name="mail" size={15} />
                  <span>{r.email}</span>
                </a>
              )}
              {r.phone && (
                <a className="crow" href={`tel:${r.phone}`}>
                  <Icon name="phone" size={15} />
                  <span>{r.phone}</span>
                </a>
              )}
              {!!prev.length && (
                <>
                  <div className="sdiv"></div>
                  <div className="slabel">Previous tickets</div>
                  {prev.map(h => (
                    <a key={h.id} className="prow" href={`#/c/t/${h.id}`}>
                      <span className="mono">#{h.ticket_no}</span>
                      <Pill s={h.status} />
                    </a>
                  ))}
                </>
              )}
            </div>
            {!!t.requestors?.length && (
              <div className="card side">
                <CardHead icon="users">Requesters ({t.requestors.filter(x => !x.detached_at).length})</CardHead>
                {t.requestors.map(x => {
                  const no = x.ticket_no || (x.is_first ? t.ticket_no : ''),
                    said = x.description || (x.is_first ? t.description : '');
                  const evId = x.is_first ? t.events.find(e => e.event_type === 'created')?.id : x.event_id;
                  return (
                    <div className="rqrow" key={x.id}>
                      {no && (
                        <>
                          <span className="mono">#{no}</span>{' '}
                        </>
                      )}
                      <b>{x.name}</b>
                      {x.is_first && (
                        <>
                          {' '}
                          <span className="tag">First</span>
                        </>
                      )}
                      {[x.department, x.identifier]
                        .filter(Boolean)
                        .map(v => ' · ' + v)
                        .join('')}
                      <div className="psub">
                        {x.contact} · {shortDate(x.raised_at)}
                      </div>
                      {said && <div className="rqsaid">{said}</div>}
                      <Thumbs files={t.attachments.filter(a => a.event_id === evId)} />
                      {x.detached_at ? (
                        x.detached_to && (
                          <a className="small" href={`#/c/t/${x.detached_to}`}>
                            Split out → #{no}
                          </a>
                        )
                      ) : !x.is_first && live ? (
                        <button type="button" className="btn sm" data-split={x.id} onClick={() => setDlg({ k: 'split', q: x })}>
                          Split out
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
            <div className="card side">
              <CardHead icon="users">Assigned to</CardHead>
              {t.providers.length ? (
                t.providers.map((p, i) => (
                  <div className="person" key={i}>
                    <Avatar name={p.name} size={40} variant="dark" />
                    <div>
                      <b>{p.name}</b>
                      <div className="psub">Provider{p.phone ? ' · ' + p.phone : ''}</div>
                    </div>
                  </div>
                ))
              ) : (
                <div className="psub">No provider is mapped to this service.</div>
              )}
            </div>
            {live && (
              <div className="card side">
                <CardHead icon="flag">Priority</CardHead>
                <select
                  id="pri"
                  aria-label="Priority"
                  value={t.priority}
                  onChange={async e => {
                    try {
                      await api(`/tickets/${id}/priority`, { method: 'POST', body: { priority: e.target.value } });
                      reload();
                    } catch (er) {
                      toast((er as Error).message);
                    }
                  }}
                >
                  {(PRIORITIES as string[]).map(p => (
                    <option key={p} value={p}>
                      {cap(p)}
                    </option>
                  ))}
                </select>
                <div className="helper">
                  <Icon name="eyeoff" size={14} />
                  <span>Set by your team. The requester never sees it.</span>
                </div>
              </div>
            )}
          </div>
        </aside>
      </div>
      <div className="tk-bar m-only">
        {work && (
          <>
            <button type="button" className="btn" id="joinbtnm" onClick={() => setDlg({ k: 'join' })}>
              <Icon name="users" size={16} />
              Join
            </button>
            <button type="button" className="btn" id="trm" onClick={() => setDlg({ k: 'transfer' })}>
              <Icon name="swap" size={16} />
              Transfer
            </button>
          </>
        )}
        <button
          type="button"
          className="btn primary"
          id="updOpen"
          hidden={!!t.joined_into_no}
          onClick={() => {
            pickSeg('activity');
            setSheet(true);
          }}
        >
          <Icon name="pencil" size={16} />
          Update ticket
        </button>
      </div>
      <div className="msheet-back upd-back" hidden={!sheet} onClick={() => setSheet(false)}></div>
      {dlg?.k === 'sheet' && <ActionSheet title="More actions" rows={moreRows} onClose={close} />}
      {dlg?.k === 'remind' && <RemindDialog id={id} onClose={close} onDone={reload} />}
      {dlg?.k === 'transfer' && (
        <TransferDialog id={id} services={q.data.services.filter(s => s.id !== t.service_id && s.is_active)} onClose={close} checked={checked} />
      )}
      {dlg?.k === 'extend' && <ExtendDialog id={id} onClose={close} onDone={reload} />}
      {dlg?.k === 'join' && <JoinDialog id={id} onClose={close} onDone={reload} />}
      {dlg?.k === 'split' && <SplitDialog id={id} no={t.ticket_no} q={dlg.q} onClose={close} onDone={reload} />}
      {dlg?.k === 'reopen' && <ReopenDialog id={id} accept={dlg.accept} onClose={close} onDone={reload} checked={checked} />}
      {dlg?.k === 'share' && (
        <SharePicker
          list={shareList}
          picked={shared}
          onClose={close}
          onPick={x => {
            if (shared.length >= 5) return toast('At most 5 in one reply');
            setShared(s => [...s, x]);
            close();
          }}
        />
      )}
      {pv.node}
    </div>
  );
}
