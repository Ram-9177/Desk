// Mail → Settings: connections (super admin), background work, each mailbox (mode, reply, signature, office hours,
// officers, reply targets, other people), new mailboxes, templates, sorting rules, suggested services, leave, mail
// managers, backups, the AI budget, AI providers and connected apps.
import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useHost } from '../shared/host.tsx';
import { Dialog } from '../shared/dialog.tsx';
import { Icon, shortDate } from '../shared/desk.tsx';
import { DAYS, MODE, ROLE, Sel, SubNav, type Me } from './core.tsx';
import { AppsCard, ConnCards, type Apps, type Cx } from './Connections.tsx';
import { BackupCard, BudgetCard, type Backup, type Budget } from './BudgetBackup.tsx';

type Opt = [string, string];
interface Officer {
  user_id: string;
  name?: string;
  role: string;
  backup_user_id?: string | null;
  backup_name?: string;
  is_active?: number;
}
interface Policy {
  lane: string | null;
  first_response_mins?: number;
  warn_at_pct?: number;
  escalate_at_pct?: number;
  second_escalate_at_pct?: number | null;
}
interface Channel {
  id: string;
  address: string;
  display_name?: string;
  mode: string;
  ack_mode: string;
  subscribed?: boolean;
  last_synced_at?: string;
  last_error?: string;
  default_service_id?: string;
  signature?: string;
  is_files?: boolean | number;
  is_hr?: boolean | number;
  office_hours?: { days: number[]; from: string; to: string } | null;
  officers: Officer[];
  members: { user_id: string; role: string }[];
  sla: Policy[];
}
interface Tpl {
  id?: string;
  name?: string;
  kind: string;
  channel_id?: string | null;
  category?: string | null;
  body?: string;
  active?: boolean | number;
  tenant_id?: string | null;
}
interface Integration {
  id?: string;
  name?: string;
  priority: number;
  active?: boolean | number;
  has_key?: boolean;
  last_test_result?: string;
  config: {
    provider?: string;
    baseURL?: string;
    model?: string;
    reasoningEffort?: string;
    noTemperature?: boolean;
    priceIn?: number | string;
    priceOut?: number | string;
  };
}
interface SettingsData {
  admin: boolean;
  people: { id: string; name: string; email: string }[];
  services: { id: string; name: string }[];
  channels: Channel[];
  graph: { ready: boolean };
  jobs?: { queued: number; failed: number };
  ai_today: { provider: string; calls: number; failures: number }[];
  auto_reply_paused?: boolean;
  templates: Tpl[];
  rules: { id: string; match: string; value: string; action: string; channel_id?: string }[];
  routes: { id: string; category: string; service: string }[];
  leave: { id: string; name: string; from_day: string; to_day: string }[];
  roles: { user_id: string; name: string }[];
  integrations: Integration[];
}
interface All {
  d: SettingsData;
  cx: Cx | null;
  apps: Apps | null;
  bk: Backup | null;
  aib: Budget | null;
}
type F = Record<string, HTMLInputElement>;
const hoursTxt = (h?: Channel['office_hours']) => (h ? `${h.days.map(x => DAYS[x]).join(', ')} · ${h.from}–${h.to}` : 'Same as the campus');

export function Settings({ me }: { me: Me }) {
  const { api, toast, tenant } = useHost();
  const q = useQuery<All>({
    queryKey: ['mail', tenant(), 'settings'],
    queryFn: async () => {
      const d = await api<SettingsData>('/maildesk/settings');
      return {
        d,
        cx: d.admin ? await api<Cx>('/maildesk/connections') : null,
        apps: d.admin ? await api<Apps>('/maildesk/apps').catch(() => null) : null,
        bk: d.admin ? await api<Backup>('/maildesk/backup').catch(() => null) : null,
        aib: d.admin ? await api<Budget>('/maildesk/ai-budget').catch(() => null) : null,
      };
    },
  });
  const [tpl, setTpl] = useState<Tpl | null>(null),
    [ai, setAi] = useState<Integration | null>(null),
    [addr, setAddr] = useState<Channel | null>(null),
    [testing, setTesting] = useState('');
  if (q.error) return <p className="err">{(q.error as Error).message}</p>;
  if (!q.data) return <SubNav me={me} />;
  const { d, cx, apps, bk, aib } = q.data,
    people = d.people,
    pOpts: Opt[] = [['', '—'], ...people.map(p => [p.id, `${p.name} (${p.email})`] as Opt)];
  const reload = () => void q.refetch();
  const go = async (fn: () => Promise<unknown>, m: string) => {
    try {
      await fn();
      toast(m);
      reload();
    } catch (er) {
      toast((er as Error).message);
    }
  };
  const submit = (fn: (f: F, form: HTMLFormElement) => Promise<unknown>, m: string) => (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    void go(() => fn(form.elements as unknown as F, form), m).then(() => form.reset());
  };
  const chAddr = (id?: string | null) => (id ? d.channels.find(c => c.id === id)?.address || '' : 'all mailboxes');
  return (
    <>
      <SubNav me={me} />
      {cx ? (
        <ConnCards cx={cx} reload={reload} go={go} />
      ) : (
        <section className="card">
          <div className="chead">
            <Icon name="settings" size={16} />
            <span>Connections</span>
          </div>
          <p className="small">
            Microsoft 365: <b>{d.graph.ready ? 'connected' : 'not connected yet'}</b>. A super admin connects Microsoft 365 and OneDrive here.
          </p>
        </section>
      )}
      <section className="card">
        <div className="chead">
          <Icon name="clock" size={16} />
          <span>Work in the background</span>
        </div>
        <p className="small">
          Jobs waiting: {d.jobs?.queued || 0} · failed: {d.jobs?.failed || 0}
          {d.ai_today.length
            ? ` · AI today: ${d.ai_today.map(a => `${a.provider} ${a.calls} calls${a.failures ? `, ${a.failures} failed` : ''}`).join('; ')}`
            : ''}
        </p>
        {d.admin && (
          <label className="small">
            <input
              type="checkbox"
              id="kill"
              defaultChecked={!!d.auto_reply_paused}
              onChange={e => {
                const on = e.target.checked;
                void go(() => api('/maildesk/switches', { method: 'PUT', body: { auto_reply_paused: on } }), on ? 'Auto-replies paused' : 'Auto-replies on');
              }}
            />{' '}
            Pause every auto-reply (all mailboxes)
          </label>
        )}
      </section>
      {d.channels.map(c => (
        <Mailbox key={c.id + JSON.stringify(c)} c={c} d={d} pOpts={pOpts} go={go} onAddr={() => setAddr(c)} />
      ))}
      {d.admin ? (
        <form
          className="card"
          id="newch"
          onSubmit={submit(
            f => api('/maildesk/channels', { method: 'POST', body: { address: f.address.value, display_name: f.display_name.value } }),
            'Mailbox added',
          )}
        >
          <div className="chead">
            <Icon name="plus" size={16} />
            <span>Add a mailbox</span>
          </div>
          <div className="row">
            <div>
              <label>Address</label>
              <input name="address" type="email" required placeholder="reach@smru.edu.in" />
            </div>
            <div>
              <label>Display name</label>
              <input name="display_name" maxLength={120} />
            </div>
          </div>
          <p className="muted small">
            A new mailbox starts Off. Pick the officers, then switch it to Shadow for a week (mail is read and sorted, nothing is sent), then Live.
          </p>
          <p>
            <button className="btn primary">Add mailbox</button>
          </p>
        </form>
      ) : (
        <p className="muted small card">
          A super admin adds mailboxes (the Microsoft app can open any mailbox of the organisation, so that choice stays with them).
        </p>
      )}
      <section className="card">
        <div className="chead">
          <Icon name="mail" size={16} />
          <span>Reply templates</span>
        </div>
        <p className="muted small">
          Fill-ins: {'{{first_name}}, {{name}}, {{ref}}, {{campus}}, {{team}}, {{eta}}, {{mailbox_name}}, {{post}}, {{subject}}'}. "Received" templates are the
          auto-reply; "Quick answer" templates appear in the reply box.
        </p>
        {d.templates.map(t => (
          <div className="mbar mtpl" key={t.id}>
            <b>{t.name}</b>
            <span className="mchip">{({ auto_ack: 'Received', status: 'Status', manual: 'Quick answer' } as Record<string, string>)[t.kind]}</span>
            <span className="muted small">
              {chAddr(t.channel_id)}
              {t.category ? ` · ${t.category}` : ''}
              {t.active ? '' : ' · off'}
              {t.tenant_id ? '' : ' · default'}
            </span>
            <span className="sp"></span>
            {(t.tenant_id || d.admin) && (
              <button type="button" className="btn" data-tpl={t.id} onClick={() => setTpl(t)}>
                Edit
              </button>
            )}
          </div>
        ))}
        <p>
          <button type="button" className="btn" data-tpl="" onClick={() => setTpl({ kind: 'manual', active: 1 })}>
            Add template
          </button>
        </p>
      </section>
      <section className="card">
        <div className="chead">
          <Icon name="filter" size={16} />
          <span>Sorting rules</span>
        </div>
        <p className="muted small">Checked before the AI. Noise wins over Important, Important over Auto.</p>
        {d.rules.length ? (
          d.rules.map(r => (
            <div className="mbar" key={r.id}>
              <span>
                {({ sender: 'Sender is', domain: 'Domain is', subject_contains: 'Subject has', header: 'Header' } as Record<string, string>)[r.match]}{' '}
                <b>{r.value}</b> →{' '}
                {({ noise: 'Noise', important: 'Important', auto: 'Auto-handled', skip_ai: 'Do not send to the AI' } as Record<string, string>)[r.action]}
              </span>
              <span className="muted small">{chAddr(r.channel_id)}</span>
              <span className="sp"></span>
              <button
                type="button"
                className="btn"
                data-delrule={r.id}
                onClick={() => void go(() => api('/maildesk/rules/' + r.id, { method: 'DELETE' }), 'Rule removed')}
              >
                Remove
              </button>
            </div>
          ))
        ) : (
          <p className="muted small">No rules yet.</p>
        )}
        <form
          id="newrule"
          className="mbar"
          onSubmit={submit(
            f =>
              api('/maildesk/rules', {
                method: 'POST',
                body: { match: f.match.value, value: f.value.value, action: f.action.value, channel_id: f.channel_id.value || null },
              }),
            'Rule added',
          )}
        >
          <Sel
            name="match"
            opts={[
              ['sender', 'Sender is'],
              ['domain', 'Domain is'],
              ['subject_contains', 'Subject has'],
              ['header', 'Header (name:value)'],
            ]}
            cur="domain"
          />
          <input name="value" required maxLength={255} placeholder="e.g. newsletter.com" />
          <Sel
            name="action"
            opts={[
              ['noise', 'Noise'],
              ['important', 'Important'],
              ['auto', 'Auto-handled'],
              ['skip_ai', 'Do not send to the AI'],
            ]}
            cur="noise"
          />
          <Sel name="channel_id" opts={[['', 'All mailboxes'], ...d.channels.map(c => [c.id, c.address] as Opt)]} cur="" />
          <button className="btn">Add rule</button>
        </form>
      </section>
      <section className="card">
        <div className="chead">
          <Icon name="swap" size={16} />
          <span>Suggested service by category</span>
        </div>
        <p className="muted small">When the AI reads a mail's category, Forward suggests this service. An officer always presses Forward.</p>
        {d.routes.map(r => (
          <div className="mbar" key={r.id}>
            <span>
              <b>{r.category}</b> → {r.service}
            </span>
            <span className="sp"></span>
            <button
              type="button"
              className="btn"
              data-delroute={r.id}
              onClick={() => void go(() => api('/maildesk/routes/' + r.id, { method: 'DELETE' }), 'Removed')}
            >
              Remove
            </button>
          </div>
        ))}
        <form
          id="newroute"
          className="mbar"
          onSubmit={submit(f => api('/maildesk/routes', { method: 'POST', body: { category: f.category.value, service_id: f.service_id.value } }), 'Saved')}
        >
          <input name="category" required maxLength={80} placeholder="e.g. Hostel" />
          <Sel name="service_id" opts={d.services.map(s => [s.id, s.name] as Opt)} cur="" />
          <button className="btn">Add</button>
        </form>
      </section>
      <section className="card">
        <div className="chead">
          <Icon name="clock" size={16} />
          <span>Officers on leave</span>
        </div>
        <p className="muted small">While on leave, an officer's backup gets the mail and the alerts.</p>
        {d.leave.map(l => (
          <div className="mbar" key={l.id}>
            <span>
              <b>{l.name}</b> {l.from_day} to {l.to_day}
            </span>
            <span className="sp"></span>
            <button
              type="button"
              className="btn"
              data-delleave={l.id}
              onClick={() => void go(() => api('/maildesk/leave/' + l.id, { method: 'DELETE' }), 'Removed')}
            >
              Remove
            </button>
          </div>
        ))}
        <form
          id="newleave"
          className="mbar"
          onSubmit={submit(
            f => api('/maildesk/leave', { method: 'POST', body: { user_id: f.user_id.value, from_day: f.from_day.value, to_day: f.to_day.value } }),
            'Leave added',
          )}
        >
          <Sel name="user_id" opts={pOpts} cur="" />
          <input type="date" name="from_day" required aria-label="From" />
          <input type="date" name="to_day" required aria-label="To" />
          <button className="btn">Add leave</button>
        </form>
      </section>
      <section className="card">
        <div className="chead">
          <Icon name="users" size={16} />
          <span>Mail managers</span>
        </div>
        <p className="muted small">See every mailbox of the campus and get the second escalation. Campus admins are managers already.</p>
        {d.roles.map(r => (
          <div className="mbar" key={r.user_id}>
            <b>{r.name}</b>
            <span className="sp"></span>
            <button
              type="button"
              className="btn"
              data-delrole={r.user_id}
              onClick={() => void go(() => api('/maildesk/roles', { method: 'PUT', body: { user_id: r.user_id, role: null } }), 'Removed')}
            >
              Remove
            </button>
          </div>
        ))}
        <form
          id="newrole"
          className="mbar"
          onSubmit={submit(f => api('/maildesk/roles', { method: 'PUT', body: { user_id: f.user_id.value, role: 'manager' } }), 'Manager added')}
        >
          <Sel name="user_id" opts={pOpts} cur="" />
          <button className="btn">Add manager</button>
        </form>
      </section>
      {bk && <BackupCard key={JSON.stringify(bk)} b={bk} reload={reload} />}
      {aib && <BudgetCard key={JSON.stringify(aib)} b={aib} reload={reload} />}
      {d.admin && (
        <section className="card">
          <div className="chead">
            <Icon name="bolt" size={16} />
            <span>AI providers</span>
          </div>
          <p className="muted small">
            Tried in order; if one fails (no credit, too busy, a bad answer) the next one is tried, and with none the rules decide or the mail waits in Review.
            Names, phone numbers and emails are masked before any text is sent. Keys are stored encrypted and never shown again.
          </p>
          {d.integrations.length ? (
            d.integrations.map(i => (
              <div className="mbar" key={i.id}>
                <b>
                  {i.priority}. {i.name}
                </b>
                <span className="muted small">
                  {i.config.model || ''} · {i.config.baseURL || ''}
                  {i.config.priceIn != null ? ` · $${i.config.priceIn} / $${i.config.priceOut} per 1M` : ' · no prices'} · {i.active ? 'on' : 'off'}
                  {i.has_key ? '' : ' · no key'}
                  {i.last_test_result ? ` · ${i.last_test_result}` : ''}
                </span>
                <span className="sp"></span>
                <button type="button" className="btn" data-ai={i.id} onClick={() => setAi(i)}>
                  Edit
                </button>
                <button
                  type="button"
                  className="btn"
                  data-aitest={i.id}
                  disabled={testing === i.id}
                  onClick={async () => {
                    setTesting(i.id!);
                    try {
                      toast((await api<{ message: string }>(`/maildesk/integrations/${i.id}/test`, { method: 'POST' })).message);
                      reload();
                    } catch (er) {
                      toast((er as Error).message);
                    }
                    setTesting('');
                  }}
                >
                  Test
                </button>
              </div>
            ))
          ) : (
            <p className="muted small">None yet: every mail goes by the rules, else to Review.</p>
          )}
          <p>
            <button type="button" className="btn" data-ai="" onClick={() => setAi({ config: {}, priority: d.integrations.length + 1 })}>
              Add AI provider
            </button>
          </p>
        </section>
      )}
      {apps && <AppsCard a={apps} reload={reload} />}
      {tpl && <TplDialog t={tpl} d={d} onClose={() => (setTpl(null), reload())} />}
      {ai && <AiDialog i={ai} onClose={() => (setAi(null), reload())} />}
      {addr && <AddrDialog c={addr} onClose={() => (setAddr(null), reload())} />}
    </>
  );
}
function Mailbox({
  c,
  d,
  pOpts,
  go,
  onAddr,
}: {
  c: Channel;
  d: SettingsData;
  pOpts: Opt[];
  go: (fn: () => Promise<unknown>, m: string) => Promise<void>;
  onAddr: () => void;
}) {
  const { api, toast } = useHost();
  const key = useRef(0);
  // a deactivated officer or backup is no longer in the staff list: kept in their own row (marked) so a save does not drop them
  const withPerson = (id?: string | null, name?: string): Opt[] =>
    id && !d.people.some(p => p.id === id) ? [...pOpts, [id, `${name || 'Someone'} (deactivated)`]] : pOpts;
  const [offs, setOffs] = useState(() => c.officers.map(o => ({ ...o, k: key.current++ })));
  const [mems, setMems] = useState(() => c.members.map(m => ({ ...m, k: key.current++ })));
  const def = c.sla.find(p => !p.lane),
    imp = c.sla.find(p => p.lane === 'important');
  const id = c.id;
  return (
    <section className="card mset" data-ch={id}>
      <div className="mt-h">
        <div>
          <h2 style={{ margin: 0 }}>{c.address}</h2>
          <div className="muted small">
            {c.display_name || ''} · {MODE[c.mode]}
            {c.subscribed ? ' · receiving mail' : c.mode !== 'off' ? ' · not subscribed yet' : ''}
            {c.last_synced_at ? ` · last sync ${shortDate(c.last_synced_at)}` : ''}
          </div>
          {c.last_error && <div className="err small">{c.last_error}</div>}
        </div>
        <div className="mbar">
          <button
            type="button"
            className="btn"
            data-test
            onClick={async () => {
              try {
                toast((await api<{ message: string }>(`/maildesk/channels/${id}/test`, { method: 'POST' })).message);
              } catch (er) {
                toast((er as Error).message);
              }
            }}
          >
            Test connection
          </button>
          {c.mode !== 'off' && (
            <button
              type="button"
              className="btn"
              data-sync
              onClick={() => void go(() => api(`/maildesk/channels/${id}/sync`, { method: 'POST' }), 'Checking the inbox')}
            >
              Check for new mail
            </button>
          )}
          {d.admin && (
            <>
              <button
                type="button"
                className="btn"
                data-addr
                disabled={c.mode !== 'off'}
                title={c.mode !== 'off' ? 'Switch the mailbox off first' : undefined}
                onClick={onAddr}
              >
                Change address
              </button>
              <button
                type="button"
                className="btn"
                data-del
                onClick={() =>
                  confirm(`Delete ${c.address} from ONE Desk? The mailbox itself stays in Outlook.`) &&
                  void go(() => api(`/maildesk/channels/${id}`, { method: 'DELETE' }), 'Mailbox deleted')
                }
              >
                Delete
              </button>
            </>
          )}
        </div>
      </div>
      <form
        data-f="box"
        onSubmit={e => {
          e.preventDefault();
          const f = e.currentTarget.elements as unknown as F,
            days = DAYS.map((_, i) => i).filter(i => f['d' + i].checked);
          void go(
            () =>
              api(`/maildesk/channels/${id}`, {
                method: 'PATCH',
                body: {
                  mode: f.mode.value,
                  ack_mode: f.ack_mode.value,
                  display_name: f.display_name.value,
                  signature: f.signature.value,
                  default_service_id: f.default_service_id.value,
                  is_hr: f.is_hr.checked,
                  is_files: f.is_files.checked,
                  office_hours: f.own_hours.checked ? { days, from: f.from.value, to: f.to.value } : null,
                },
              }),
            'Mailbox saved',
          );
        }}
      >
        <div className="row">
          <div>
            <label>Mode</label>
            <Sel name="mode" opts={Object.entries(MODE)} cur={c.mode} />
          </div>
          <div>
            <label>"We received it" reply</label>
            <Sel
              name="ack_mode"
              opts={[
                ['approve', 'Wait for Confirm (recommended)'],
                ['auto', 'Send by itself'],
              ]}
              cur={c.ack_mode}
            />
          </div>
        </div>
        <div className="row">
          <div>
            <label>Display name</label>
            <input name="display_name" defaultValue={c.display_name || ''} maxLength={120} placeholder="Admissions, St. Mary's" />
          </div>
          <div>
            <label>Usual service for Forward</label>
            <Sel name="default_service_id" opts={[['', '—'], ...d.services.map(s => [s.id, s.name] as Opt)]} cur={c.default_service_id} />
          </div>
        </div>
        <label>
          Signature <small>(added under every reply)</small>
        </label>
        <textarea name="signature" rows={3} maxLength={1000} defaultValue={c.signature || ''} />
        <label className="small">
          <input type="checkbox" name="is_files" defaultChecked={!!c.is_files} /> Keep this mailbox's attachments in OneDrive (they open from the mail page)
        </label>
        <label className="small">
          <input type="checkbox" name="is_hr" defaultChecked={!!c.is_hr} /> Job applications mailbox: each sender becomes an HR candidate, and resumes/CVs are
          saved to OneDrive
        </label>
        <label>
          Office hours <small>(the reply clock counts only these)</small>
        </label>
        <div className="muted small">{hoursTxt(c.office_hours)}</div>
        <div className="mbar">
          <label className="small">
            <input type="checkbox" name="own_hours" defaultChecked={!!c.office_hours} /> Own hours:
          </label>
          {DAYS.map((x, i) => (
            <label className="small" key={x}>
              <input type="checkbox" name={'d' + i} defaultChecked={(c.office_hours?.days || [1, 2, 3, 4, 5, 6]).includes(i)} />
              {x}
            </label>
          ))}
          <input type="time" name="from" defaultValue={c.office_hours?.from || '09:30'} aria-label="From" />
          <input type="time" name="to" defaultValue={c.office_hours?.to || '17:00'} aria-label="To" />
        </div>
        <p>
          <button className="btn primary">Save mailbox</button>
        </p>
      </form>
      <form
        data-f="off"
        onSubmit={e => {
          e.preventDefault();
          const officers = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-o]')]
            .map(r => ({
              user_id: r.querySelector<HTMLSelectElement>('[name=u]')!.value,
              role: r.querySelector<HTMLSelectElement>('[name=r]')!.value,
              backup_user_id: r.querySelector<HTMLSelectElement>('[name=b]')!.value || null,
            }))
            .filter(o => o.user_id);
          void go(() => api(`/maildesk/channels/${id}/officers`, { method: 'PUT', body: { officers } }), 'Officers saved');
        }}
      >
        <b>Officers</b>{' '}
        <span className="muted small">
          ({c.officers.filter(o => o.role === 'nodal').length} nodal, {c.officers.filter(o => o.role === 'escalation').length} escalation)
        </span>
        <div className="muted small">
          Every nodal officer gets this mailbox's mail on their Home and its reminders. No reply in time: the escalation officers, then the campus mail
          managers. A backup takes over while the officer is on leave.
        </div>
        <div data-olist>
          {offs.map(o => (
            <div data-o key={o.k}>
              <div className="row">
                <div>
                  <label>Person</label>
                  <Sel name="u" opts={withPerson(o.user_id, o.name)} cur={o.user_id} />
                </div>
                <div>
                  <label>Role</label>
                  <Sel name="r" opts={Object.entries(ROLE)} cur={o.role || 'nodal'} />
                </div>
                <div>
                  <label>Backup while on leave</label>
                  <Sel name="b" opts={withPerson(o.backup_user_id, o.backup_name)} cur={o.backup_user_id} />
                </div>
                <div style={{ flex: 'none', alignSelf: 'flex-end' }}>
                  <button type="button" className="btn" data-rmo aria-label="Remove officer" onClick={() => setOffs(x => x.filter(y => y.k !== o.k))}>
                    Remove
                  </button>
                </div>
              </div>
              {o.is_active === 0 && (
                <div className="err small">This person is deactivated: their backup covers for them. Remove them, or pick someone else.</div>
              )}
            </div>
          ))}
        </div>
        <p className="mbar">
          {(['nodal', 'escalation'] as const).map(r => (
            <button key={r} type="button" className="btn" data-addo={r} onClick={() => setOffs(x => [...x, { user_id: '', role: r, k: key.current++ }])}>
              <Icon name="plus" size={16} />
              {r === 'nodal' ? 'Nodal officer' : 'Escalation officer'}
            </button>
          ))}
          <button className="btn primary">Save officers</button>
        </p>
      </form>
      <form
        data-f="sla"
        onSubmit={e => {
          e.preventDefault();
          const policies = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-lane]')].map(r => {
            const v = (n: string) => r.querySelector<HTMLInputElement>(`[name=${n}]`)!.value;
            return {
              lane: r.dataset.lane || null,
              first_response_mins: Number(v('m')),
              warn_at_pct: Number(v('w')),
              escalate_at_pct: Number(v('x')),
              second_escalate_at_pct: v('x2') ? Number(v('x2')) : null,
            };
          });
          void go(() => api(`/maildesk/channels/${id}/sla`, { method: 'PUT', body: { policies } }), 'Targets saved');
        }}
      >
        <b>Reply targets</b> <span className="muted small">(working minutes; 450 = one office day of 7½ h)</span>
        {(
          [
            ['', 'Needs reply / Review', def],
            ['important', 'Important', imp],
          ] as [string, string, Policy | undefined][]
        ).map(([lane, l, p]) => (
          <div className="row" data-lane={lane} key={lane || 'def'}>
            <div>
              <label>{l}: reply within (min)</label>
              <input type="number" name="m" min="5" max="20000" defaultValue={p?.first_response_mins || (lane ? 240 : 450)} />
            </div>
            <div>
              <label>Reminder at %</label>
              <input type="number" name="w" min="10" max="99" defaultValue={p?.warn_at_pct || 75} />
            </div>
            <div>
              <label>Escalate at %</label>
              <input type="number" name="x" min="50" max="500" defaultValue={p?.escalate_at_pct || 100} />
            </div>
            <div>
              <label>
                Again at % <small>(empty: no)</small>
              </label>
              <input type="number" name="x2" min="101" max="1000" defaultValue={p?.second_escalate_at_pct || ''} />
            </div>
          </div>
        ))}
        <p>
          <button className="btn primary">Save targets</button>
        </p>
      </form>
      <form
        data-f="mem"
        onSubmit={e => {
          e.preventDefault();
          const members = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-m]')]
            .map(r => ({ user_id: r.querySelector<HTMLSelectElement>('[name=u]')!.value, role: r.querySelector<HTMLSelectElement>('[name=r]')!.value }))
            .filter(m => m.user_id);
          void go(() => api(`/maildesk/channels/${id}/members`, { method: 'PUT', body: { members } }), 'People saved');
        }}
      >
        <b>Other people on this mailbox</b> <span className="muted small">(e.g. the HR team on hr@)</span>
        <div data-list>
          {mems.map(m => (
            <div className="row" data-m key={m.k}>
              <div>
                <Sel name="u" opts={pOpts} cur={m.user_id} />
              </div>
              <div>
                <Sel
                  name="r"
                  opts={[
                    ['replier', 'Can reply'],
                    ['viewer', 'Can read'],
                    ['hr', 'HR'],
                  ]}
                  cur={m.role}
                />
              </div>
              <button type="button" className="btn" data-rm onClick={() => setMems(x => x.filter(y => y.k !== m.k))}>
                Remove
              </button>
            </div>
          ))}
        </div>
        <p className="mbar">
          <button type="button" className="btn" data-addm onClick={() => setMems(x => [...x, { user_id: '', role: 'replier', k: key.current++ }])}>
            Add person
          </button>
          <button className="btn primary">Save people</button>
        </p>
      </form>
    </section>
  );
}
function AddrDialog({ c, onClose }: { c: Channel; onClose: () => void }) {
  const { api, toast } = useHost();
  const [err, setErr] = useState('');
  return (
    <Dialog
      onClose={onClose}
      ok="Save"
      error={err}
      onSubmit={async f => {
        try {
          await api(`/maildesk/channels/${c.id}`, { method: 'PATCH', body: { address: (f.elements as unknown as F).address.value } });
          toast('Address changed');
          (f.closest('dialog') as HTMLDialogElement).close();
        } catch (e) {
          setErr((e as Error).message);
        }
      }}
    >
      <h2>Change the address</h2>
      <label>New address</label>
      <input name="address" type="email" required defaultValue={c.address} />
    </Dialog>
  );
}
function TplDialog({ t, d, onClose }: { t: Tpl; d: SettingsData; onClose: () => void }) {
  const { api, toast } = useHost();
  const [err, setErr] = useState('');
  return (
    <Dialog
      onClose={onClose}
      ok="Save"
      error={err}
      onSubmit={async form => {
        const f = form.elements as unknown as F;
        try {
          const body = {
            kind: f.kind.value,
            name: (form.elements.namedItem('name') as HTMLInputElement).value,
            channel_id: f.channel_id.value || null,
            category: f.category.value || null,
            body: f.body.value,
            active: f.active.checked,
          };
          await api(t.id ? '/maildesk/templates/' + t.id : '/maildesk/templates', { method: t.id ? 'PATCH' : 'POST', body });
          toast('Template saved');
          (form.closest('dialog') as HTMLDialogElement).close();
        } catch (e) {
          setErr((e as Error).message);
        }
      }}
    >
      <h2>{t.id ? 'Edit template' : 'New template'}</h2>
      <label>Kind</label>
      <Sel
        name="kind"
        opts={[
          ['auto_ack', 'Received (auto-reply)'],
          ['manual', 'Quick answer'],
          ['status', 'Status'],
        ]}
        cur={t.kind}
      />
      <label>Name</label>
      <input name="name" required maxLength={120} defaultValue={t.name || ''} />
      <label>Mailbox</label>
      <Sel name="channel_id" opts={[['', 'All mailboxes'], ...d.channels.map(c => [c.id, c.address] as Opt)]} cur={t.channel_id} />
      <label>
        Only for category <small>(optional, as the AI names it)</small>
      </label>
      <input name="category" maxLength={80} defaultValue={t.category || ''} />
      <label>Text</label>
      <textarea name="body" rows={9} required maxLength={8000} defaultValue={t.body || ''} />
      <label className="small">
        <input type="checkbox" name="active" defaultChecked={!!t.active} /> On
      </label>
      {t.id && (
        <p>
          <button
            type="button"
            className="btn"
            id="tdel"
            onClick={async e => {
              if (!confirm('Delete this template?')) return;
              const dl = e.currentTarget.closest('dialog') as HTMLDialogElement;
              try {
                await api('/maildesk/templates/' + t.id, { method: 'DELETE' });
                dl.close();
                toast('Deleted');
              } catch (er) {
                toast((er as Error).message);
              }
            }}
          >
            Delete template
          </button>
        </p>
      )}
    </Dialog>
  );
}
// the provider decides the address, the model names and what "effort" means; Claude's are filled in when it is picked
function AiDialog({ i, onClose }: { i: Integration; onClose: () => void }) {
  const { api, toast } = useHost();
  const [err, setErr] = useState(''),
    [prov, setProv] = useState(i.config.provider === 'anthropic' ? 'anthropic' : 'openai');
  const claude = prov === 'anthropic';
  const fr = useRef<HTMLFormElement | null>(null);
  return (
    <Dialog
      onClose={onClose}
      ok="Save"
      error={err}
      onSubmit={async form => {
        const f = form.elements as unknown as F;
        try {
          const body = {
            name: (form.elements.namedItem('name') as HTMLInputElement).value,
            provider: prov,
            baseURL: f.baseURL.value,
            model: f.model.value,
            priority: Number(f.priority.value),
            reasoningEffort: f.reasoningEffort.value,
            noTemperature: f.noTemperature.checked,
            priceIn: f.priceIn.value,
            priceOut: f.priceOut.value,
            active: f.active.checked,
            ...(f.apiKey.value ? { apiKey: f.apiKey.value } : {}),
          };
          await api(i.id ? '/maildesk/integrations/' + i.id : '/maildesk/integrations', { method: i.id ? 'PATCH' : 'POST', body });
          toast('Saved');
          (form.closest('dialog') as HTMLDialogElement).close();
        } catch (e) {
          setErr((e as Error).message);
        }
      }}
    >
      <h2>{i.id ? 'Edit AI provider' : 'Add AI provider'}</h2>
      <label>Provider</label>
      <select
        name="provider"
        value={prov}
        ref={el => void (fr.current = el?.form || null)}
        onChange={e => {
          setProv(e.target.value);
          const form = e.target.form;
          if (e.target.value !== 'anthropic' || !form) return;
          const f = form.elements as unknown as F,
            nm = form.elements.namedItem('name') as HTMLInputElement;
          if (!nm.value) nm.value = 'Claude';
          if (!f.baseURL.value || /openai|groq|x\.ai|ollama|\/v1\/?$/i.test(f.baseURL.value)) f.baseURL.value = 'https://api.anthropic.com';
          if (!f.model.value || !/^claude-/.test(f.model.value)) f.model.value = 'claude-opus-5-5';
          if (!f.reasoningEffort.value || f.reasoningEffort.value === 'minimal') f.reasoningEffort.value = 'low';
          if (!f.priceIn.value) f.priceIn.value = '4';
          if (!f.priceOut.value) f.priceOut.value = '20';
        }}
      >
        <option value="openai">OpenAI-compatible (OpenAI, Groq, xAI, a local Ollama…)</option>
        <option value="anthropic">Anthropic (Claude)</option>
      </select>
      <p className="muted small" id="aihint">
        {claude ? (
          <>
            Claude, with the key from <b>platform.claude.com → API keys</b>. Paste the key below: it is stored encrypted and never shown again. Then press{' '}
            <b>Test</b>.
          </>
        ) : (
          'Any OpenAI-compatible API: the address ends in /v1 (e.g. https://api.openai.com/v1).'
        )}
      </p>
      <label>Name</label>
      <input name="name" required maxLength={120} defaultValue={i.name || ''} placeholder="OpenAI nano" />
      <label>API address</label>
      <input name="baseURL" required defaultValue={i.config.baseURL || ''} placeholder={claude ? 'https://api.anthropic.com' : 'https://api.openai.com/v1'} />
      <label>Model</label>
      <input name="model" required defaultValue={i.config.model || ''} placeholder={claude ? 'claude-opus-5-5' : 'gpt-5-nano'} />
      <label>Key {i.has_key && <small>(leave empty to keep the saved key)</small>}</label>
      <input name="apiKey" type="password" autoComplete="off" required={!i.id} />
      <div className="row">
        <div>
          <label>Order</label>
          <input name="priority" type="number" min="1" max="99" defaultValue={i.priority} />
        </div>
        <div>
          <label>
            {claude ? (
              <>
                Effort <small>(low, medium, high, xhigh or max; low suits mail)</small>
              </>
            ) : (
              <>
                Reasoning effort <small>(optional)</small>
              </>
            )}
          </label>
          <input name="reasoningEffort" defaultValue={i.config.reasoningEffort || ''} placeholder={claude ? 'low' : 'minimal'} />
        </div>
      </div>
      <div className="row">
        <div>
          <label>
            Price in <small>(US$ per 1 million input tokens)</small>
          </label>
          <input name="priceIn" type="number" min="0" step="0.001" defaultValue={i.config.priceIn ?? ''} placeholder="from the provider's price list" />
        </div>
        <div>
          <label>
            Price out <small>(US$ per 1 million output tokens)</small>
          </label>
          <input name="priceOut" type="number" min="0" step="0.001" defaultValue={i.config.priceOut ?? ''} />
        </div>
      </div>
      <p className="muted small">
        The prices let ONE Desk count spending against the monthly AI budget. Copy them from the provider's pricing page for this model.
      </p>
      <label className="small" hidden={claude}>
        <input type="checkbox" name="noTemperature" defaultChecked={!!i.config.noTemperature} /> The model takes no temperature setting
      </label>
      <label className="small">
        <input type="checkbox" name="active" defaultChecked={!!i.active || !i.id} /> On
      </label>
      {i.id && (
        <p>
          <button
            type="button"
            className="btn"
            id="aidel"
            onClick={async e => {
              if (!confirm('Delete this AI provider?')) return;
              const dl = e.currentTarget.closest('dialog') as HTMLDialogElement;
              try {
                await api('/maildesk/integrations/' + i.id, { method: 'DELETE' });
                dl.close();
              } catch (er) {
                toast((er as Error).message);
              }
            }}
          >
            Delete provider
          </button>
        </p>
      )}
    </Dialog>
  );
}
