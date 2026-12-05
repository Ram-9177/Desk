// The mail list by lane (Important, Needs reply, Review, Auto, Noise) with reply-target chips; the first-run steps and
// the "AI Mail is off" page.
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useHost } from '../shared/host.tsx';
import { Avatar, EmptyState, Icon, shortDate } from '../shared/desk.tsx';
import { LANES, LaneChip, MODE, Sel, SlaChip, StatusPill, SubNav, type Me } from './core.tsx';

interface Row {
  ref: string;
  subject?: string;
  address: string;
  n_in: number;
  mode: string;
  preview: string;
  requester_name?: string;
  requester_email: string;
  lane: string;
  sla_state?: string;
  first_response_due_at?: string;
  first_responded_at?: string;
  status: string;
  created_at: string;
}
interface St {
  lane: string;
  status: string;
  q?: string;
  channel?: string;
}
const readSt = (): St => {
  let s: Partial<St> = {};
  try {
    s = JSON.parse(sessionStorage.getItem('mailf') || '{}');
  } catch {
    /* none */
  }
  return { ...s, lane: s.lane || 'needs_reply', status: s.status || 'active' };
};
export function MailList({ me }: { me: Me }) {
  const { api, tenant } = useHost();
  const [st, setSt] = useState<St>(readSt);
  const set = (k: keyof St, v: string) =>
    setSt(o => {
      const n = { ...o, [k]: v };
      sessionStorage.setItem('mailf', JSON.stringify(n));
      return n;
    });
  const qs = new URLSearchParams(Object.entries(st).filter(([, v]) => v) as [string, string][]).toString();
  const q = useQuery<{ threads: Row[]; counts?: Record<string, number> }>({
    queryKey: ['mail', tenant(), 'list', qs],
    queryFn: () => api(`/maildesk/threads?${qs}`),
    placeholderData: p => p,
    refetchInterval: 30000,
  });
  if (!me.channels.length) return <StartPage me={me} />; // nothing set up yet on this campus: the steps, not an empty list
  const d = q.data,
    c = d?.counts || {},
    rows = d?.threads || [];
  const shadow = me.channels.filter(x => x.mode !== 'live');
  const open = (href: string) => (location.hash = href);
  return (
    <>
      <SubNav me={me} />
      {!!shadow.length && me.role !== 'officer' && (
        <p className="muted small">
          {shadow.map(x => `${x.address}: ${MODE[x.mode]}`).join(' · ')}. Mail of a mailbox in shadow mode is read and sorted here, but no reply is sent and
          officers do not see it yet.
        </p>
      )}
      <div className="card mt">
        <div className="mt-h">
          <div className="mt-t">
            <h2>Mail</h2>
            <span className="mt-n">
              {rows.length} mail{rows.length === 1 ? '' : 's'}
            </span>
          </div>
          <div className="mt-tools">
            <label className="search">
              <Icon name="search" size={18} />
              <input
                id="mq"
                type="search"
                aria-label="Search mail"
                placeholder={`Search by ${rows[0] ? rows[0].ref.replace(/-\d+$/, '') + '-…' : 'mail number'}, subject or sender`}
                defaultValue={st.q || ''}
                onChange={e => !e.target.value && set('q', '')}
                onKeyDown={e => e.key === 'Enter' && set('q', e.currentTarget.value.trim())}
                onBlur={e => set('q', e.currentTarget.value.trim())}
              />
            </label>
            {me.channels.length > 1 && (
              <Sel
                name="channel"
                opts={[['', 'All mailboxes'], ...me.channels.map(x => [x.id, x.address] as [string, string])]}
                cur={st.channel}
                id="mch"
                aria-label="Mailbox"
                onChange={e => set('channel', e.target.value)}
              />
            )}
            <Sel
              name="status"
              opts={[
                ['active', 'Open, in progress, on hold'],
                ['closed', 'Closed'],
                ['rejected', 'Rejected'],
                ['forwarded', 'Forwarded to a service'],
                ['all', 'All'],
              ]}
              cur={st.status}
              id="mst"
              aria-label="Status"
              onChange={e => set('status', e.target.value)}
            />
          </div>
        </div>
        <div className="tabs mt-tabs">
          {[['', 'All lanes'] as [string, string], ...LANES].map(([k, l]) => (
            <button
              key={k || 'all'}
              className={'tab' + (st.lane === k || (!k && st.lane === 'all') ? ' on' : '')}
              data-lane={k || 'all'}
              onClick={() => set('lane', k || 'all')}
            >
              <span>{l}</span>
              {k && !!c[k] && <span className="cnt">{c[k]}</span>}
            </button>
          ))}
        </div>
        {rows.length ? (
          <>
            <div className="tblbox">
              <table className="ttable">
                <thead>
                  <tr>
                    <th>Mail</th>
                    <th>From</th>
                    <th>Lane</th>
                    <th>Reply target</th>
                    <th>Status</th>
                    <th>Received</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(t => {
                    const href = `#/c/mail/t/${t.ref}`;
                    return (
                      <tr key={t.ref} data-href={href} onClick={e => !(e.target as HTMLElement).closest('a') && open(href)}>
                        <td>
                          <a href={href} className="tt-main">
                            <span className="mono tt-no">{t.ref}</span>
                            <b>{t.subject || '(no subject)'}</b>
                            <span className="tt-svc">
                              {t.address}
                              {t.n_in > 1 ? ` · ${t.n_in} messages` : ''}
                              {t.mode !== 'live' ? ' · shadow' : ''}
                            </span>
                            <span className="muted small">{t.preview}</span>
                          </a>
                        </td>
                        <td>
                          <span className="tt-req">
                            <Avatar name={t.requester_name || t.requester_email} size={28} />
                            <span>{t.requester_name || t.requester_email}</span>
                          </span>
                        </td>
                        <td>
                          <LaneChip l={t.lane} />
                        </td>
                        <td>
                          <SlaChip w={t.sla_state} due={t.first_response_due_at} responded={!!t.first_responded_at} />
                        </td>
                        <td>
                          <StatusPill s={t.status} />
                        </td>
                        <td>
                          <span className="tt-when">{shortDate(t.created_at)}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="tcards">
              {rows.map(t => (
                <a key={t.ref} className="tcard" href={`#/c/mail/t/${t.ref}`}>
                  <span className="tc-r1">
                    <span className="mono tc-no">{t.ref}</span>
                    <LaneChip l={t.lane} />
                    <span className="sp"></span>
                    <SlaChip w={t.sla_state} due={t.first_response_due_at} responded={!!t.first_responded_at} />
                    <StatusPill s={t.status} />
                  </span>
                  <span className="tc-r2">
                    <b className="tc-title">{t.subject || '(no subject)'}</b>
                    <span className="tc-loc">
                      {t.requester_name || t.requester_email} · {t.address}
                    </span>
                  </span>
                </a>
              ))}
            </div>
          </>
        ) : d ? (
          <div className="mt-empty">
            <EmptyState title="No mail here" line="Nothing matches this lane and filter." />
          </div>
        ) : null}
      </div>
    </>
  );
}
// AI Mail off for this campus (a super admin can turn it on here)
export function OffPage({ me }: { me: Me }) {
  const { api, toast, tenant } = useHost();
  const [tn, setTn] = useState<{ name: string; code: string; features_on?: string } | null>(null),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ tenants: { id: string; name: string; code: string; features_on?: string }[] }>('/me').then(r =>
      setTn(r.tenants.find(t => t.id === tenant()) || null),
    );
  }, [api, tenant]);
  return (
    <div className="card mstart">
      <div className="chead">
        <Icon name="mail" size={18} />
        <span>AI Mail is off for {tn?.name || 'this campus'}</span>
      </div>
      <p>
        AI Mail answers the campus's shared mailboxes (admissions@, hr@, reach@ …) inside ONE Desk: mail is read and sorted by AI, the right officers reply from
        the same address, nothing is missed (reply targets and escalation), and resumes and attachments are kept in OneDrive.
      </p>
      {me.can_turn_on ? (
        <>
          <p className="muted small">
            Turning it on shows AI Mail to this campus's admins. Nothing is read or sent until you connect Microsoft 365 and add a mailbox (the steps follow).
            You can turn it off again at any time in Tenants → Features.
          </p>
          <p>
            <button
              type="button"
              className="btn primary"
              id="mon"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  let on: string[] = [];
                  try {
                    on = JSON.parse(tn?.features_on || '[]');
                  } catch {
                    on = [];
                  }
                  // the same switch as Tenants → Features; the others stay as they are
                  await api('/tenants/' + tenant(), { method: 'PATCH', body: { features_on: [...new Set([...on, 'mail'])] } });
                  toast('AI Mail is on for this campus');
                  setTimeout(() => location.reload(), 400);
                } catch (er) {
                  toast((er as Error).message);
                  setBusy(false);
                }
              }}
            >
              <Icon name="check" size={16} />
              Turn on AI Mail for {tn?.code || 'this campus'}
            </button>
          </p>
        </>
      ) : (
        <p className="muted small">The super admin turns AI Mail on for a campus.</p>
      )}
    </div>
  );
}
// Get started: the steps until the first mailbox is live
function StartPage({ me }: { me: Me }) {
  const { api, tenant } = useHost();
  const cx = useQuery<{ ms365?: { connected: boolean }; onedrive?: { connected: boolean } } | null>({
    queryKey: ['mail', tenant(), 'connections'],
    queryFn: () => (me.admin ? api('/maildesk/connections').catch(() => null) : Promise.resolve(null)),
  }).data;
  const step = (done: boolean, title: string, text: string, link?: React.ReactNode) => (
    <li className={done ? 'done' : ''}>
      <span className="mst-n">{done && <Icon name="check" size={16} />}</span>
      <div>
        <b>{title}</b>
        <p className="muted small">{text}</p>
        {link}
      </div>
    </li>
  );
  const go = (href: string, label: string) => (
    <a className="btn" href={href}>
      {label}
    </a>
  );
  return (
    <>
      <SubNav me={me} />
      <div className="card mstart">
        <div className="chead">
          <Icon name="mail" size={18} />
          <span>Get started with AI Mail</span>
        </div>
        {me.admin ? (
          <ol className="mst">
            {step(true, 'AI Mail is on for this campus', 'Its admins can see AI Mail now. Turn it off any time in Tenants → Features.')}
            {step(
              !!cx?.ms365?.connected,
              'Connect Microsoft 365',
              "Paste the ONE Desk app's three values from Entra and press Save and test. The steps are on the card.",
              go('#/c/mail/settings', 'Open Settings'),
            )}
            {step(
              false,
              'Add the first mailbox',
              'e.g. admissions@ or reach@. It starts Off, so nothing happens until you switch it on.',
              go('#/c/mail/settings', 'Add a mailbox'),
            )}
            {step(
              false,
              'Pick its officers and reply targets',
              'Any number of nodal officers (they get the mail on their Home) and escalation officers, each with a backup.',
            )}
            {step(false, 'Shadow for a week, then Live', 'In Shadow, mail is read and sorted but nothing is sent: check the sorting, then switch to Live.')}
            {step(
              !!cx?.onedrive?.connected,
              'Optional: OneDrive, AI and apps',
              'OneDrive for resumes, attachments and backups; an AI provider with a monthly budget; connected apps.',
              go('#/c/mail/settings', 'Settings'),
            )}
          </ol>
        ) : (
          <>
            <p>AI Mail is on for this campus, but no mailbox is set up yet.</p>
            <p className="muted small">
              The super admin connects Microsoft 365 and adds this campus's mailboxes
              {me.setup ? ". Then you pick each mailbox's officers and reply targets in Settings." : '.'}
            </p>
            {me.setup && go('#/c/mail/settings', 'Open Settings')}
          </>
        )}
      </div>
    </>
  );
}
