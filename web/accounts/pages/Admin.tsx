// Heads & blocks, People (roles and the permission matrix), Set up (the voucher header and numbering) and History
import { useMemo, useState, type FormEvent } from 'react';
import { useChange, useHistory, useMasters, usePeople, useSetup } from '../api.ts';
import { useHost } from '../host.tsx';
import { inr, todayIso, when } from '../lib/format.ts';
import { printPage, vouchersPage } from '../lib/print.ts';
import type { Perm, VType } from '../lib/types.ts';
import { inWords } from '../lib/words.ts';
import { Button, Card, Dialog, ErrorLine, Field, Icon, IconButton, Loading, Select } from '../ui/index.tsx';
import { TypePill } from './Vouchers.tsx';

// ================= Heads & blocks =================
export function Masters() {
  const { heads, blocks } = useMasters(),
    { toast } = useHost();
  const add = useChange((api, a: { kind: string; name: string; type?: string }) => api(`/accounts/${a.kind}`, { method: 'POST', body: a }));
  const drop = useChange((api, a: { kind: string; id: string }) => api(`/accounts/${a.kind}/${a.id}`, { method: 'DELETE' }));
  const box = (kind: 'heads' | 'blocks', title: string, q: typeof heads) => (
    <Card title={title} icon={kind === 'heads' ? 'list' : 'building'}>
      <form
        className="acx-add"
        data-fast
        onSubmit={async (e: FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          const fm = e.currentTarget,
            o = Object.fromEntries(new FormData(fm)) as { name: string; type?: string };
          try {
            await add.mutateAsync({ kind, ...o });
            fm.reset();
          } catch (er) {
            toast((er as Error).message);
          }
        }}
      >
        <input name="name" maxLength={120} placeholder={kind === 'heads' ? 'New account head, e.g. Electrical' : 'New block, e.g. Girls Hostel'} required />
        {kind === 'heads' && (
          <Select
            name="type"
            aria-label="Used for"
            options={[
              ['common', 'Any voucher'],
              ['debit', 'Debit'],
              ['credit', 'Credit'],
              ['onaccount', 'On account'],
            ]}
          />
        )}
        <Button type="submit" icon="plus">
          Add
        </Button>
      </form>
      {q.isLoading ? (
        <Loading />
      ) : (
        <ul className="acx-mlist">
          {(q.data || [])
            .filter(r => r.active)
            .map(r => (
              <li key={r.id}>
                <span>
                  {r.name} {kind === 'heads' && r.type !== 'common' && <TypePill type={r.type as VType} />}
                </span>
                <IconButton
                  icon="xmark"
                  label={`Take ${r.name} off the list`}
                  onClick={() => drop.mutateAsync({ kind, id: r.id }).catch(e => toast(e.message))}
                />
              </li>
            ))}
          {!q.data?.some(r => r.active) && <li className="muted">None yet</li>}
        </ul>
      )}
    </Card>
  );
  return (
    <>
      <p className="muted">What the voucher form offers. Taking one off the list keeps it on the vouchers already saved.</p>
      <div className="acx-grid">
        {box('heads', 'Account heads', heads)}
        {box('blocks', 'Blocks', blocks)}
      </div>
    </>
  );
}

// ================= People: roles and the permission matrix =================
const SHORT: Record<Perm, string> = {
  dashboard: 'Dashboard',
  create: 'Create',
  view_all: 'See all',
  edit_own: 'Edit own',
  edit_all: 'Edit any',
  delete: 'Delete',
  print: 'Print',
  export: 'Excel',
  cash_book: 'Cash book',
  masters: 'Heads',
  vendors_view: 'Vendors',
  vendors_manage: 'Edit vendors',
  audit: 'History',
  people: 'People',
  setup: 'Set up',
};
interface PeopleData {
  members: { user_id: string; name: string; email: string; active: boolean; role: string; perms: Perm[] }[];
  candidates: { id: string; name: string; email: string; role: string }[];
  roles: { key: string; name: string; perms: Perm[] }[];
  perms: { key: Perm; label: string }[];
  me: string;
}
// what a person's ticks mean against their role: the permissions added, and those taken away
export const diffOf = (rolePerms: Perm[], ticked: Perm[]) => ({
  add: ticked.filter(k => !rolePerms.includes(k)),
  remove: rolePerms.filter(k => !ticked.includes(k)),
});

export function People() {
  const d = usePeople(),
    { toast } = useHost();
  const [removing, setRemoving] = useState<PeopleData['members'][number] | null>(null);
  const save = useChange((api, a: { user: string; role: string; add?: Perm[]; remove?: Perm[] }) =>
    api(`/accounts/people/${a.user}`, { method: 'PUT', body: { role: a.role, add: a.add || [], remove: a.remove || [] } }),
  );
  const drop = useChange((api, user: string) => api(`/accounts/people/${user}`, { method: 'DELETE' }));
  const send = (a: Parameters<typeof save.mutateAsync>[0]) =>
    save
      .mutateAsync(a)
      .then(() => toast('Saved'))
      .catch(e => toast(e.message));
  if (d.isLoading) return <Loading />;
  if (!d.data) return <ErrorLine error={d.error} />;
  const p = d.data as PeopleData;
  const roleOf = (k: string) => p.roles.find(r => r.key === k)!;
  return (
    <>
      <p className="muted">
        Pick a role for each person; a tick that differs from their role is a permission added (<b className="text-[#067647]">+</b>) or taken away (
        <b className="text-[#b42318]">−</b>) for that person only. The super admin is an Admin everywhere.
      </p>
      <section className="card !p-0">
        <div className="overflow-x-auto">
          <table className="acx-matrix" data-testid="matrix">
            <thead>
              <tr>
                <th>Person</th>
                <th>Role</th>
                {p.perms.map(x => (
                  <th key={x.key} title={x.label}>
                    <span>{SHORT[x.key]}</span>
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {p.members.length ? (
                p.members.map(m => {
                  const self = m.user_id === p.me,
                    rp = roleOf(m.role).perms;
                  return (
                    <tr key={m.user_id} data-u={m.user_id} className={m.active ? '' : 'muted'}>
                      <th>
                        <b>{m.name}</b>
                        <small>
                          {m.email}
                          {!m.active && ' · switched off'}
                        </small>
                      </th>
                      <td>
                        <Select
                          aria-label={`Role of ${m.name}`}
                          disabled={self}
                          value={m.role}
                          onChange={e => send({ user: m.user_id, role: e.target.value })}
                          options={p.roles.map(r => [r.key, r.name])}
                        />
                      </td>
                      {p.perms.map(x => {
                        const on = m.perms.includes(x.key),
                          inRole = rp.includes(x.key);
                        return (
                          <td key={x.key}>
                            <label className={`acx-tick ${on !== inRole ? (on ? 'plus' : 'minus') : ''}`}>
                              <input
                                type="checkbox"
                                checked={on}
                                disabled={self}
                                aria-label={`${x.label} — ${m.name}`}
                                onChange={e =>
                                  send({
                                    user: m.user_id,
                                    role: m.role,
                                    ...diffOf(rp, e.target.checked ? [...m.perms, x.key] : m.perms.filter(k => k !== x.key)),
                                  })
                                }
                              />
                            </label>
                          </td>
                        );
                      })}
                      <td>
                        {self ? (
                          <small className="muted">you</small>
                        ) : (
                          <IconButton icon="xmark" label={`Take away ${m.name}’s Accounts role`} onClick={() => setRemoving(m)} />
                        )}
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={p.perms.length + 3} className="muted">
                    Nobody yet. Add the accounts staff below.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      <Card title="Give someone an Accounts role" icon="plus">
        {p.candidates.length ? (
          <>
            <form
              className="acx-add"
              data-fast
              onSubmit={e => {
                e.preventDefault();
                const o = Object.fromEntries(new FormData(e.currentTarget)) as { user: string; role: string };
                void send(o);
              }}
            >
              <Select
                name="user"
                required
                aria-label="Person"
                options={[
                  ['', 'Pick a person…'],
                  ...p.candidates.map(c => [c.id, `${c.name} — ${c.email}${c.role === 'tenant_admin' ? ' (campus admin)' : ''}`] as [string, string]),
                ]}
              />
              <Select name="role" aria-label="Role" defaultValue="clerk" options={p.roles.map(r => [r.key, r.name])} />
              <Button type="submit" variant="primary">
                Add
              </Button>
            </form>
            <p className="muted small">Not in the list? Add them first in People (as a service provider of this campus), then here.</p>
          </>
        ) : (
          <p className="muted">Everyone on this campus already has a role. Add people in People first.</p>
        )}
      </Card>
      <Card title="What each role can do" icon="shield">
        <table className="rtable">
          <thead>
            <tr>
              <th />
              {p.roles.map(r => (
                <th key={r.key}>{r.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {p.perms.map(x => (
              <tr key={x.key}>
                <td>{x.label}</td>
                {p.roles.map(r => (
                  <td key={r.key} className="text-center text-[#067647]">
                    {r.perms.includes(x.key) && <Icon name="check" size={15} />}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {removing && (
        <Dialog
          title={`Take away ${removing.name}’s Accounts role?`}
          ok="Take away"
          onClose={() => setRemoving(null)}
          onSubmit={async () => {
            await drop.mutateAsync(removing.user_id).catch(e => toast(e.message));
            setRemoving(null);
          }}
        >
          <p>They will no longer see Accounts on this campus. Their vouchers stay.</p>
        </Dialog>
      )}
    </>
  );
}

// ================= Set up: the voucher header and numbering =================
export function Setup() {
  const d = useSetup(),
    { toast } = useHost();
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [err, setErr] = useState('');
  const save = useChange((api, body: Record<string, string>) => api('/accounts/setup', { method: 'PUT', body }));
  const st = form || (d.data ? { ...d.data.settings } : null);
  const sample = useMemo(
    () =>
      st && {
        voucher_no: `${(st.voucher_code || 'CODE').toUpperCase()}-DV-${todayIso().slice(0, 4)}-${String((d.data?.settings.last_no || 0) + 1).padStart(5, '0')}`,
        type: 'debit' as const,
        date: todayIso(),
        head: 'Electrical',
        paid_to: 'Sample Electricals',
        towards: 'Sample: tube lights for the library',
        block: 'Main block',
        amount: 2450,
        amt_words: inWords(2450),
        mode: 'Cash',
      },
    [st, d.data],
  );
  if (d.isLoading || !st) return d.error ? <ErrorLine error={d.error} /> : <Loading />;
  const set = (k: string) => (e: { target: { value: string } }) => setForm({ ...st, [k]: e.target.value });
  const preview = vouchersPage([sample!], st, 'a5')
    .replace(/^[\s\S]*<body>/, '')
    .replace(/<\/body>[\s\S]*$/, '');
  return (
    <div className="acx-grid">
      <form
        className="card m-0 flex flex-col gap-3"
        id="stf"
        data-fast
        onSubmit={async e => {
          e.preventDefault();
          setErr('');
          try {
            await save.mutateAsync({ voucher_code: st.voucher_code, inst_name: st.inst_name, inst_lines: st.inst_lines, logo: st.logo });
            setForm(null);
            toast('Saved');
          } catch (er) {
            setErr((er as Error).message);
          }
        }}
      >
        <div className="chead flex items-center gap-2">
          <Icon name="settings" /> <span>The printed voucher</span>
        </div>
        <Field label="Institution name (top line)">
          <input name="inst_name" value={st.inst_name} onChange={set('inst_name')} maxLength={120} required />
        </Field>
        <Field label="Lines under it (address, approvals) — up to 4">
          <textarea name="inst_lines" rows={4} maxLength={640} value={st.inst_lines} onChange={set('inst_lines')} />
        </Field>
        <Field label="Logo">
          <Select name="logo" value={st.logo} onChange={set('logo')} options={Object.entries(d.data.logos as Record<string, string>)} />
        </Field>
        <Field
          label="Voucher code (starts every voucher number)"
          hint={
            <>
              Next number: <b>{sample!.voucher_no}</b>. Numbers never repeat; {d.data.settings.last_no} given so far on this campus.
            </>
          }
        >
          <input name="voucher_code" value={st.voucher_code} onChange={set('voucher_code')} maxLength={10} pattern="[A-Za-z0-9]{2,10}" required />
        </Field>
        <div className="err" role="alert">
          {err}
        </div>
        <p className="row">
          <Button type="submit" variant="primary">
            Save
          </Button>
        </p>
      </form>
      <Card title="Preview" icon="eye">
        <div className="acx-preview" dangerouslySetInnerHTML={{ __html: preview }} />
        <p className="row">
          <Button icon="printer" onClick={() => printPage(vouchersPage([sample!], st, 'a4_single'))}>
            Print a sample
          </Button>
        </p>
      </Card>
    </div>
  );
}

// ================= History =================
const ACTION: Record<string, string> = {
  'voucher.create': 'created voucher',
  'voucher.edit': 'edited voucher',
  'voucher.delete': 'deleted voucher',
  'voucher.clear': 'cleared on-account voucher',
  'voucher.unclear': 'took the cleared date off',
  'vendor.create': 'added vendor',
  'vendor.edit': 'edited vendor',
  'vendor.delete': 'removed vendor',
  'vendor.file_add': 'added a file to vendor',
  'vendor.file_remove': 'removed a file of vendor',
  'heads.add': 'added head',
  'heads.remove': 'took off head',
  'blocks.add': 'added block',
  'blocks.remove': 'took off block',
  'people.add': 'gave an Accounts role to',
  'people.change': 'changed the Accounts role of',
  'people.remove': 'took the Accounts role from',
  setup: 'changed the set up',
  import: 'imported from the old system',
};
export function History() {
  const h = useHistory();
  if (h.isLoading) return <Loading />;
  if (!h.data) return <ErrorLine error={h.error} />;
  const what = (r: { action: string; entity_id: string; meta: Record<string, any> }) => {
    const m = r.meta || {};
    if (r.action.startsWith('legacy.'))
      return (
        <>
          {r.action.slice(7).replace(/_/g, ' ')} <b>{r.entity_id}</b> <small className="muted">(old system)</small>
        </>
      );
    const extra =
      r.action === 'voucher.edit' && m.changed?.length
        ? ` (${m.changed.join(', ')}${m.amount_was != null ? `: ${inr(m.amount_was)} → ${inr(m.amount)}` : ''})`
        : r.action === 'voucher.delete' && m.reason
          ? ` — “${m.reason}”`
          : r.action === 'voucher.create' && m.amount
            ? ` · ${inr(m.amount)}`
            : m.role
              ? ` as ${m.role}`
              : '';
    return (
      <>
        {ACTION[r.action] || r.action} <b>{m.voucher_no || m.vendor_code || m.name || ''}</b>
        {extra}
      </>
    );
  };
  return (
    <section className="card">
      <ul className="acx-hist">
        {h.data.length ? (
          h.data.map(r => (
            <li key={r.id}>
              <time>{when(r.created_at)}</time>
              <span>
                <b>{r.actor || 'Someone'}</b> {what(r)}
              </span>
            </li>
          ))
        ) : (
          <li className="muted">Nothing yet</li>
        )}
      </ul>
    </section>
  );
}
