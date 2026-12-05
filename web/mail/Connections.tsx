// Settings cards for the super admin: Microsoft 365 (the mailboxes), OneDrive (resumes, CVs and mail files), and
// connected apps (any API: WhatsApp, SMS, a CRM…) told about mail events.
import { useState } from 'react';
import { useHost } from '../shared/host.tsx';
import { Dialog } from '../shared/dialog.tsx';
import { Icon, shortDate } from '../shared/desk.tsx';
import { Sel } from './core.tsx';

interface Test {
  ok: boolean;
  at: string;
  steps: { ok: boolean; text: string }[];
}
export interface Cx {
  ms365: { connected: boolean; last_test?: Test | null; notify_url: string; source?: string; tenant_id: string; client_id: string; has_secret?: boolean };
  onedrive: { connected: boolean; last_test?: Test | null; account?: string; folder?: string; files_folder?: string; web_url?: string };
  permissions: { mail: string[]; onedrive: string[] };
}
const Steps = ({ t }: { t?: Test | null }) =>
  t ? (
    <>
      <ul className="msteps">
        {t.steps.map((x, i) => (
          <li key={i} className={x.ok ? 'ok' : 'bad'}>
            <Icon name={x.ok ? 'check' : 'x'} size={14} />
            <span>{x.text}</span>
          </li>
        ))}
      </ul>
      <div className="muted small">Tested {shortDate(t.at)}</div>
    </>
  ) : null;
const StateChip = ({ on, tested }: { on: boolean; tested?: Test | null }) =>
  !on ? (
    <span className="mchip">Not connected</span>
  ) : tested?.ok ? (
    <span className="mchip sla-closed">Connected · tested</span>
  ) : tested ? (
    <span className="mchip sla-overdue">Connected · test failed</span>
  ) : (
    <span className="mchip sla-hold">Saved · not tested yet</span>
  );
type F = Record<string, HTMLInputElement>;
export function ConnCards({ cx, reload, go }: { cx: Cx; reload: () => void; go: (fn: () => Promise<unknown>, m: string) => void }) {
  const { api, toast } = useHost();
  const m = cx.ms365,
    o = cx.onedrive;
  const [r365, setR365] = useState<Test | null | undefined>(m.last_test),
    [rod, setRod] = useState<Test | null | undefined>(o.last_test),
    [busy, setBusy] = useState('');
  const test365 = async (mailbox: string) => {
    const r = await api<Test>('/maildesk/connections/ms365/test', { method: 'POST', body: { mailbox } });
    toast(r.ok ? 'Microsoft 365 works' : 'Test failed: see the steps');
    return r;
  };
  const testOd = async () => {
    const r = await api<Test>('/maildesk/connections/onedrive/test', { method: 'POST' });
    toast(r.ok ? 'OneDrive works' : 'Test failed: see the steps');
    return r;
  };
  const run = async (k: string, fn: () => Promise<void>) => {
    setBusy(k);
    try {
      await fn();
    } catch (er) {
      toast((er as Error).message);
    }
    setBusy('');
  };
  const appSecret = m.has_secret && m.source === 'app';
  return (
    <>
      <section className="card mconn" id="c365">
        <div className="mt-h">
          <div className="chead">
            <Icon name="mail" size={16} />
            <span>Microsoft 365 (the mailboxes)</span>
          </div>
          <StateChip on={m.connected} tested={m.last_test} />
        </div>
        <details open={!m.connected}>
          <summary className="small">How to get these (Entra admin centre, once)</summary>
          <ol className="small">
            <li>
              entra.microsoft.com → App registrations → New registration → name it <b>ONE Desk</b> → Register.
            </li>
            <li>
              Copy the <b>Application (client) ID</b> and <b>Directory (tenant) ID</b> from its Overview page.
            </li>
            <li>
              Certificates &amp; secrets → New client secret → copy its <b>Value</b> (shown once).
            </li>
            <li>
              API permissions → Add → Microsoft Graph → <b>Application permissions</b> →{' '}
              {cx.permissions.mail.map((x, i) => (
                <span key={x}>
                  {i ? ', ' : ''}
                  <b>{x}</b>
                </span>
              ))}
              , and for OneDrive <b>{cx.permissions.onedrive.join(', ')}</b> → <b>Grant admin consent</b>.
            </li>
            <li>
              Microsoft sends new-mail notices to <span className="mono">{m.notify_url}</span> (must be the site's https address).
            </li>
          </ol>
        </details>
        {m.source === 'env' && <p className="muted small">Now using the keys in the server's .env file. Saving here replaces them.</p>}
        <form
          id="f365"
          onSubmit={e => {
            e.preventDefault();
            const f = e.currentTarget.elements as unknown as F;
            void run('s365', async () => {
              await api('/maildesk/connections/ms365', {
                method: 'PUT',
                body: { tenant_id: f.tenant_id.value.trim(), client_id: f.client_id.value.trim(), client_secret: f.client_secret.value.trim() || undefined },
              });
              setR365(await test365(f.mailbox.value.trim()));
              reload();
            });
          }}
        >
          <div className="row">
            <div>
              <label>Directory (tenant) ID</label>
              <input name="tenant_id" required defaultValue={m.tenant_id} placeholder="0206568c-1515-49fd-90d4-f6dad0784500" autoComplete="off" />
            </div>
            <div>
              <label>Application (client) ID</label>
              <input name="client_id" required defaultValue={m.client_id} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" autoComplete="off" />
            </div>
          </div>
          <label>Client secret {appSecret && <small>(saved; leave empty to keep it)</small>}</label>
          <input name="client_secret" type="password" autoComplete="new-password" required={!appSecret} />
          <label>
            Mailbox to test with <small>(optional)</small>
          </label>
          <input name="mailbox" type="email" placeholder="reach@smru.edu.in" />
          <p className="mbar">
            <button className="btn primary" disabled={busy === 's365'}>
              Save and test
            </button>
            {m.connected && (
              <button
                type="button"
                className="btn"
                id="t365"
                disabled={busy === 't365'}
                onClick={e => {
                  const mb = ((e.currentTarget.form as HTMLFormElement).elements as unknown as F).mailbox.value.trim();
                  void run('t365', async () => setR365(await test365(mb)));
                }}
              >
                Test again
              </button>
            )}
            {m.source === 'app' && (
              <button
                type="button"
                className="btn"
                id="d365"
                onClick={() =>
                  confirm('Disconnect Microsoft 365? Mail stops coming in until it is connected again.') &&
                  go(() => api('/maildesk/connections/ms365', { method: 'DELETE' }), 'Disconnected')
                }
              >
                Disconnect
              </button>
            )}
          </p>
        </form>
        <div id="r365">
          <Steps t={r365} />
        </div>
      </section>
      <section className="card mconn" id="cod">
        <div className="mt-h">
          <div className="chead">
            <Icon name="file" size={16} />
            <span>OneDrive (resumes and CVs)</span>
          </div>
          <StateChip on={o.connected} tested={o.last_test} />
        </div>
        <p className="muted small">
          Resumes and CVs that arrive by mail are kept in one account's OneDrive, in this folder. Use a shared account such as hr@, not a person's own, so the
          files stay when people move on. Files open only through ONE Desk; no public link is made.
          {m.connected ? '' : ' Connect Microsoft 365 first: OneDrive uses the same app.'}
        </p>
        <form
          id="fod"
          onSubmit={e => {
            e.preventDefault();
            const f = e.currentTarget.elements as unknown as F;
            void run('sod', async () => {
              await api('/maildesk/connections/onedrive', {
                method: 'PUT',
                body: { account: f.account.value.trim(), folder: f.folder.value.trim(), files_folder: f.files_folder.value.trim() },
              });
              setRod(await testOd());
              reload();
            });
          }}
        >
          <div className="row">
            <div>
              <label>OneDrive of</label>
              <input name="account" type="email" required defaultValue={o.account || ''} placeholder="hr@smru.edu.in" />
            </div>
            <div>
              <label>Resumes folder</label>
              <input name="folder" defaultValue={o.folder || 'Resumes'} maxLength={200} />
            </div>
            <div>
              <label>Mail files folder</label>
              <input name="files_folder" defaultValue={o.files_folder || 'Mail files'} maxLength={200} />
            </div>
          </div>
          <p className="mbar">
            <button className="btn primary" disabled={!m.connected || busy === 'sod'}>
              Save and test
            </button>
            {o.connected && (
              <>
                <button type="button" className="btn" id="tod" disabled={busy === 'tod'} onClick={() => void run('tod', async () => setRod(await testOd()))}>
                  Test again
                </button>
                <button
                  type="button"
                  className="btn"
                  id="dod"
                  onClick={() =>
                    confirm('Disconnect OneDrive? Files already saved stay in OneDrive.') &&
                    go(() => api('/maildesk/connections/onedrive', { method: 'DELETE' }), 'Disconnected')
                  }
                >
                  Disconnect
                </button>
              </>
            )}
            {o.web_url && (
              <a className="btn" href={o.web_url} target="_blank" rel="noopener">
                Open the folder
              </a>
            )}
          </p>
        </form>
        <div id="rod">
          <Steps t={rod} />
        </div>
      </section>
    </>
  );
}
/* ---------- Connected apps: plug in any API you buy (super admin) ---------- */
interface App {
  id?: string;
  name?: string;
  url?: string;
  method?: string;
  auth_header?: string;
  has_key?: boolean;
  events: string[];
  tenant_id?: string | null;
  format?: string;
  content_type?: string;
  template?: string;
  active?: boolean | number;
  last_result?: string;
  last_at?: string;
}
export interface Apps {
  apps: App[];
  campuses: { id: string; code: string; name: string }[];
  events: Record<string, string>;
  fill_ins: string[];
  sample: string;
}
const EXAMPLES: Record<string, Partial<App>> = {
  whatsapp: {
    name: 'WhatsApp: escalations to the manager',
    events: ['mail.escalated'],
    content_type: 'json',
    auth_header: 'Authorization',
    template:
      '{\n  "to": "91XXXXXXXXXX",\n  "type": "text",\n  "text": { "body": "{{ref}} escalated ({{mailbox}}): {{subject}} from {{from_name}}. Open: {{link}}" }\n}',
  },
  sms: {
    name: 'SMS: new important mail',
    events: ['mail.received'],
    content_type: 'form',
    auth_header: 'Authorization',
    template: 'to=91XXXXXXXXXX&message=New mail {{ref}} in {{mailbox}}: {{subject}}',
  },
  crm: { name: 'CRM / lead sheet: every new mail', events: ['mail.received'], format: 'standard' },
};
export function AppsCard({ a, reload }: { a: Apps; reload: () => void }) {
  const { api, toast } = useHost();
  const [edit, setEdit] = useState<App | null>(null),
    [secret, setSecret] = useState(''),
    [testing, setTesting] = useState('');
  return (
    <section className="card">
      <div className="chead">
        <Icon name="swap" size={16} />
        <span>Connected apps</span>
      </div>
      <p className="muted small">
        Plug in any API you buy (WhatsApp, SMS, CRM, a lead sheet…): it is told about mail events, with its own key. Nothing to code: set the address, the key
        and what it should receive. Each call is signed (header X-OneDesk-Signature) and tried again if the app is down.
      </p>
      {a.apps.length ? (
        a.apps.map(x => (
          <div className="mbar mapp" key={x.id}>
            <b>{x.name}</b>
            <span className={'mchip' + (x.active ? ' sla-closed' : '')}>{x.active ? 'On' : 'Off'}</span>
            <span className="muted small">
              {x.events.map(v => v.replace('mail.', '')).join(', ')} · {x.tenant_id ? a.campuses.find(c => c.id === x.tenant_id)?.code || '' : 'all campuses'}
              {x.has_key ? ' · key saved' : ''}
            </span>
            <span className="sp"></span>
            <button
              type="button"
              className="btn"
              data-apptest={x.id}
              disabled={testing === x.id}
              onClick={async () => {
                setTesting(x.id!);
                try {
                  toast((await api<{ message: string }>(`/maildesk/apps/${x.id}/test`, { method: 'POST' })).message);
                  reload();
                } catch (er) {
                  toast((er as Error).message);
                }
                setTesting('');
              }}
            >
              Test
            </button>
            <button type="button" className="btn" data-app={x.id} onClick={() => setEdit({ ...x, format: x.format || 'template' })}>
              Edit
            </button>
            {x.last_result && (
              <div className={'small ' + (/^Delivered/.test(x.last_result) ? 'muted' : 'err')} style={{ flexBasis: '100%' }}>
                {x.last_result} · {shortDate(x.last_at)}
              </div>
            )}
          </div>
        ))
      ) : (
        <p className="muted small">No app connected yet.</p>
      )}
      <p className="mbar">
        <button type="button" className="btn" data-app="" onClick={() => setEdit(blank())}>
          <Icon name="plus" size={16} />
          Connect an app
        </button>
        {Object.entries(EXAMPLES).map(([k, x]) => (
          <button key={k} type="button" className="btn" data-app="" data-ex={k} onClick={() => setEdit({ ...blank(), ...x })}>
            {x.name!.split(':')[0]} example
          </button>
        ))}
      </p>
      {edit && (
        <AppDialog
          x={edit}
          a={a}
          onClose={() => setEdit(null)}
          onSaved={s => {
            if (s) setSecret(s);
            toast('App saved: press Test to try it');
            reload();
          }}
        />
      )}
      {secret && (
        <Dialog onClose={() => setSecret('')} ok="Done" onSubmit={async f => (f.closest('dialog') as HTMLDialogElement).close()}>
          <h2>Signing secret</h2>
          <p className="small">
            Give this to whoever set up the app, if it checks the X-OneDesk-Signature header (HMAC-SHA256 of "timestamp.body"). It is shown only now.
          </p>
          <input className="mono" readOnly value={secret} onClick={e => e.currentTarget.select()} />
        </Dialog>
      )}
    </section>
  );
}
const blank = (): App => ({ format: 'template', content_type: 'json', method: 'POST', auth_header: 'Authorization', active: true, events: [] });
function AppDialog({ x, a, onClose, onSaved }: { x: App; a: Apps; onClose: () => void; onSaved: (secret?: string) => void }) {
  const { api, toast } = useHost();
  const [fmt, setFmt] = useState(x.format || 'template'),
    [err, setErr] = useState('');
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
            url: f.url.value.trim(),
            method: f.method.value,
            auth_header: f.auth_header.value.trim(),
            events: [...form.querySelectorAll<HTMLInputElement>('[name=ev]:checked')].map(i => i.value),
            tenant_id: f.tenant_id.value || null,
            format: fmt,
            content_type: f.content_type.value,
            template: f.template.value,
            active: f.active.checked,
            ...(f.auth_value.value ? { auth_value: f.auth_value.value } : {}),
            ...(f.newsig?.checked ? { new_signing_secret: true } : {}),
          };
          const r = await api<{ signing_secret?: string }>(x.id ? '/maildesk/apps/' + x.id : '/maildesk/apps', { method: x.id ? 'PATCH' : 'POST', body });
          (form.closest('dialog') as HTMLDialogElement).close();
          onSaved(r.signing_secret);
        } catch (e) {
          setErr((e as Error).message);
        }
      }}
    >
      <h2>{x.id ? 'Edit app' : 'Connect an app'}</h2>
      <label>Name</label>
      <input name="name" required maxLength={120} defaultValue={x.name || ''} placeholder="WhatsApp alerts" />
      <div className="row">
        <div>
          <label>Address (from the app's API guide)</label>
          <input name="url" required defaultValue={x.url || ''} placeholder="https://api.provider.com/v1/messages" />
        </div>
        <div style={{ flex: '0 0 110px' }}>
          <label>Method</label>
          <Sel
            name="method"
            opts={[
              ['POST', 'POST'],
              ['PUT', 'PUT'],
            ]}
            cur={x.method}
          />
        </div>
      </div>
      <div className="row">
        <div>
          <label>Key header</label>
          <input name="auth_header" defaultValue={x.auth_header || 'Authorization'} placeholder="Authorization or X-Api-Key" />
        </div>
        <div>
          <label>Key {x.has_key ? <small>(saved; empty keeps it)</small> : <small>(e.g. Bearer abc123, as the app wants it)</small>}</label>
          <input name="auth_value" type="password" autoComplete="new-password" />
        </div>
      </div>
      <label>Send it when</label>
      <div className="mbar">
        {Object.entries(a.events).map(([k, l]) => (
          <label className="small" key={k}>
            <input type="checkbox" name="ev" value={k} defaultChecked={x.events.includes(k)} /> {l}
          </label>
        ))}
      </div>
      <label>For</label>
      <Sel name="tenant_id" opts={[['', 'All campuses'], ...a.campuses.map(c => [c.id, `${c.code}: ${c.name}`] as [string, string])]} cur={x.tenant_id} />
      <label>What to send</label>
      <select name="format" id="afmt" value={fmt} onChange={e => setFmt(e.target.value)}>
        <option value="template">The app's own format (write it below)</option>
        <option value="standard">ONE Desk's standard JSON (for apps built for it)</option>
      </select>
      <div id="atpl" hidden={fmt !== 'template'}>
        <div className="row">
          <div>
            <label>Body type</label>
            <Sel
              name="content_type"
              opts={[
                ['json', 'JSON'],
                ['form', 'Form (a=1&b=2)'],
                ['text', 'Plain text'],
              ]}
              cur={x.content_type}
            />
          </div>
        </div>
        <label>
          Body <small>(fill-ins: {a.fill_ins.map(v => `{{${v}}}`).join(' ')})</small>
        </label>
        <textarea name="template" rows={7} className="mono" defaultValue={x.template || ''} />
      </div>
      <details id="astd" open={fmt !== 'template'}>
        <summary className="small">What the standard JSON looks like</summary>
        <pre className="small mono" style={{ whiteSpace: 'pre-wrap' }}>
          {JSON.stringify(JSON.parse(a.sample), null, 2)}
        </pre>
      </details>
      <label className="small">
        <input type="checkbox" name="active" defaultChecked={!!x.active} /> On
      </label>
      {x.id && (
        <p className="mbar">
          <label className="small">
            <input type="checkbox" name="newsig" /> Make a new signing secret
          </label>
          <button
            type="button"
            className="btn"
            id="appdel"
            onClick={async e => {
              if (!confirm('Delete this app? It stops getting events.')) return;
              const d = e.currentTarget.closest('dialog') as HTMLDialogElement;
              try {
                await api('/maildesk/apps/' + x.id, { method: 'DELETE' });
                d.close();
                toast('App deleted');
                onSaved();
              } catch (er) {
                toast((er as Error).message);
              }
            }}
          >
            Delete app
          </button>
        </p>
      )}
    </Dialog>
  );
}
