// Printers: kitchen sections, each with its network printer; a paid order's KOT prints as one slip per section (the
// counter keeps the full bill).
import { useState } from 'react';
import { Dialog } from '../../shared/dialog.tsx';
import { Icon, Loading } from '../../shared/desk.tsx';
import { useCanteen } from '../App.tsx';
import { useAct, useTab } from '../data.ts';
import { TabError, usePoll } from '../ui.tsx';

interface Section {
  id: string;
  name: string;
  is_default?: boolean | number;
  active?: boolean | number;
  printer_ip?: string | null;
  printer_port?: number | null;
  paper?: string | null;
  last_status?: string | null;
  last_error?: string | null;
  failed?: number;
  waiting?: number;
}
interface PrintersData {
  on: boolean;
  has_key: boolean;
  helper: { online: boolean; seen_at?: string | null };
  sections: Section[];
  categories: { id: string; name: string; section_id?: string | null }[];
}
type Dlg = { kind: 'sec'; x?: Section } | { kind: 'key' } | { kind: 'shown'; cmd: string; key: string } | null;

export function Printers() {
  const { head } = useCanteen();
  const { api, toast, refresh } = useAct();
  const q = useTab<PrintersData>('printers', '/canteen/printers');
  const [dlg, setDlg] = useState<Dlg>(null),
    [err, setErr] = useState(''),
    [testing, setTesting] = useState<string | null>(null);
  usePoll(
    () => void q.refetch(),
    15000,
    () => !!document.querySelector('dialog'),
  );
  if (q.isLoading) return <Loading />;
  if (!q.data)
    return (
      <>
        {head}
        <TabError error={q.error} />
      </>
    );
  const d = q.data,
    secs = d.sections,
    deskUrl = location.origin;
  const open = (x: Dlg) => {
    setErr('');
    setDlg(x);
  };
  const close = () => {
    setDlg(null);
    void refresh();
  };
  const secBody = (f: HTMLFormElement) => {
    const e = f.elements as unknown as Record<string, HTMLInputElement>;
    return {
      name: e.name.value,
      printer_ip: e.printer_ip.value.trim(),
      printer_port: e.printer_port.value,
      paper: e.paper.value,
      ...(e.active ? { active: e.active.checked } : {}),
      ...(e.is_default?.checked ? { is_default: true } : {}),
    };
  };
  return (
    <>
      {head}
      <div className="card cn-prt">
        <div className="cn-prth">
          <div>
            <b>Kitchen printers</b>
            <div className="muted small">
              Each section (Tea, Biryani, Pizza &amp; Burger…) has its own printer. A paid order's KOT prints as one slip per section with only that section's
              items; the counter still prints the full bill.
            </div>
          </div>
          <label className="cfrow" style={{ margin: 0 }}>
            <span>
              <b>Section printers</b>
              <small>{d.on ? 'On: KOTs print on the section printers' : 'Off: KOTs print as before'}</small>
            </span>
            <input
              type="checkbox"
              className="tgl"
              id="pon"
              role="switch"
              defaultChecked={d.on}
              onChange={async e => {
                const on = e.target.checked;
                try {
                  await api('/canteen/printers', { method: 'PUT', body: { on } });
                  toast(on ? 'Section printers on' : 'Section printers off');
                } catch (er) {
                  toast((er as Error).message);
                }
                void refresh();
              }}
            />
          </label>
        </div>
        <div className={`cn-helper ${d.helper.online ? 'on' : ''}`}>
          <Icon name={d.helper.online ? 'ccheck' : 'alert'} size={16} />{' '}
          <span>
            <b>Print helper {d.helper.online ? 'online' : 'not running'}</b>{' '}
            <span className="muted small">
              {d.helper.seen_at
                ? `last seen ${new Date(d.helper.seen_at).toLocaleString('en-IN', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}`
                : 'never seen'}
            </span>
            <span className="muted small" style={{ display: 'block' }}>
              The desk is on the internet and cannot reach the kitchen printers by itself: one computer in the kitchen (on the printers' network) runs the print
              helper and sends every slip to its printer.
            </span>
          </span>
          <button type="button" className="btn soft" id="pkey" onClick={() => open({ kind: 'key' })}>
            {d.has_key ? 'Replace key' : 'Set up the print helper'}
          </button>
        </div>
      </div>
      <div className="card">
        <div className="cn-prth">
          <b>Sections</b>
          <button type="button" className="btn primary" id="padd" onClick={() => open({ kind: 'sec' })}>
            <Icon name="plus" size={16} /> Add section
          </button>
        </div>
        {secs.length ? (
          <div className="tblbox keep">
            <table className="cn-itab">
              <thead>
                <tr>
                  <th>Section</th>
                  <th>Printer (IP:port)</th>
                  <th>Paper</th>
                  <th>Last print</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {secs.map(x => (
                  <tr key={x.id}>
                    <td>
                      <b>{x.name}</b>
                      {!!x.is_default && (
                        <>
                          {' '}
                          <span className="pill p-low">Default</span>
                        </>
                      )}
                      {!x.active && (
                        <>
                          {' '}
                          <span className="pill s-closed">Off</span>
                        </>
                      )}
                    </td>
                    <td className="mono">
                      {x.printer_ip ? (
                        `${x.printer_ip}:${x.printer_port || 9100}`
                      ) : (
                        <span className="muted">{x.is_default ? 'no printer yet' : 'prints on the default'}</span>
                      )}
                    </td>
                    <td>{x.paper || '80'} mm</td>
                    <td>
                      {x.last_status === 'ok' ? (
                        <span className="cn-slip printed">
                          <Icon name="check" size={12} /> printed
                        </span>
                      ) : x.last_status === 'error' ? (
                        <span className="cn-slip failed" title={x.last_error || ''}>
                          <Icon name="alert" size={12} /> {x.last_error || 'failed'}
                        </span>
                      ) : (
                        <span className="muted small">—</span>
                      )}
                      {!!x.failed && <span className="cn-slip failed"> {x.failed} failed</span>}
                      {!!x.waiting && <span className="muted small"> {x.waiting} waiting</span>}
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <button
                        type="button"
                        className="btn soft"
                        data-ptest={x.id}
                        disabled={testing === x.id}
                        onClick={async () => {
                          setTesting(x.id);
                          try {
                            await api(`/canteen/sections/${x.id}/test`, { method: 'POST' });
                            toast(d.helper.online ? 'Test print sent' : 'Test print waiting: start the print helper on the kitchen computer');
                          } catch (e) {
                            toast((e as Error).message);
                          }
                          setTimeout(() => {
                            setTesting(null);
                            void refresh();
                          }, 2500);
                        }}
                      >
                        Test print
                      </button>{' '}
                      <button type="button" className="btn" data-pedit={x.id} onClick={() => open({ kind: 'sec', x })}>
                        Edit
                      </button>{' '}
                      <button
                        type="button"
                        className="iconbtn"
                        data-pdel={x.id}
                        aria-label={`Delete ${x.name}`}
                        onClick={async () => {
                          if (!confirm(`Delete the ${x.name} section? Its categories go to the default section.`)) return;
                          try {
                            await api('/canteen/sections/' + x.id, { method: 'DELETE' });
                            toast('Section deleted');
                          } catch (e) {
                            toast((e as Error).message);
                          }
                          void refresh();
                        }}
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted small">
            No sections yet. Add one per kitchen counter that has its own printer (Tea, Biryani, Pizza &amp; Burger…). The first one is the default: it prints
            the items of any section without a printer.
          </p>
        )}
      </div>
      {!!secs.length && (
        <div className="card">
          <b>Which section makes what</b>
          <div className="muted small">Each menu category goes to one section. A category with no section goes to the default section.</div>
          <div className="cn-catsec">
            {d.categories.length ? (
              d.categories.map(c => (
                <label key={c.id}>
                  <span>{c.name}</span>
                  <select
                    data-csec={c.id}
                    defaultValue={c.section_id || ''}
                    onChange={async e => {
                      try {
                        await api(`/canteen/categories/${c.id}/section`, { method: 'PUT', body: { section_id: e.target.value || null } });
                        toast('Saved');
                      } catch (er) {
                        toast((er as Error).message);
                        void refresh();
                      }
                    }}
                  >
                    <option value="">Default ({secs.find(x => x.is_default)?.name || ''})</option>
                    {secs.map(x => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))
            ) : (
              <p className="muted small">Add menu categories on the Menu tab.</p>
            )}
          </div>
        </div>
      )}
      {dlg?.kind === 'sec' && (
        <Dialog
          onClose={close}
          ok={dlg.x ? 'Save' : 'Add section'}
          error={err}
          onSubmit={async f => {
            try {
              if (dlg.x) await api('/canteen/sections/' + dlg.x.id, { method: 'PATCH', body: secBody(f) });
              else await api('/canteen/sections', { method: 'POST', body: secBody(f) });
              toast(dlg.x ? 'Saved' : 'Section added');
              (f.closest('dialog') as HTMLDialogElement).close();
            } catch (e) {
              setErr((e as Error).message);
            }
          }}
        >
          <SecForm x={dlg.x} />
        </Dialog>
      )}
      {dlg?.kind === 'key' && (
        <Dialog
          onClose={() => setDlg(null)}
          ok={d.has_key ? 'Replace key' : 'Make the key'}
          error={err}
          onSubmit={async () => {
            try {
              const { key } = await api<{ key: string }>('/canteen/printers/key', { method: 'POST' });
              setDlg({ kind: 'shown', key, cmd: `DESK_URL=${deskUrl} PRINT_KEY=${key} node tools/print-agent.mjs` });
            } catch (e) {
              setErr((e as Error).message);
            }
          }}
        >
          <h3>Print helper</h3>
          <p className="muted small" style={{ marginTop: 0 }}>
            {d.has_key
              ? 'A new key stops the old one: update the kitchen computer with it.'
              : "Makes the key the kitchen computer uses to take this campus's prints."}{' '}
            The key is shown only once.
          </p>
        </Dialog>
      )}
      {dlg?.kind === 'shown' && (
        <Dialog onClose={close} ok="Done" onSubmit={async f => (f.closest('dialog') as HTMLDialogElement).close()}>
          <h3>Print helper key</h3>
          <p>
            On the kitchen computer (it needs <b>Node.js</b> and the <span className="mono">tools/print-agent.mjs</span> file from ONE Desk), run:
          </p>
          <pre className="cn-cmd">{dlg.cmd}</pre>
          <p className="muted small">
            Windows (Command Prompt):{' '}
            <span className="mono">
              set DESK_URL={deskUrl} &amp;&amp; set PRINT_KEY={dlg.key} &amp;&amp; node tools\print-agent.mjs
            </span>
          </p>
          <p className="muted small">Keep it running during service. This key is not shown again: copy it now.</p>
          <p>
            <button
              type="button"
              className="btn soft"
              id="kcopy"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(dlg.cmd);
                  toast('Copied');
                } catch {
                  toast('Select the command and copy it');
                }
              }}
            >
              <Icon name="copy" size={16} /> Copy the command
            </button>
          </p>
        </Dialog>
      )}
    </>
  );
}
function SecForm({ x }: { x?: Section }) {
  return (
    <>
      <h3>{x ? 'Edit section' : 'New section'}</h3>
      <label>Name</label>
      <input name="name" required maxLength={40} defaultValue={x?.name || ''} placeholder="e.g. Biryani" />
      <label>
        Printer IP address <span className="muted small">(on the kitchen network, e.g. 192.168.1.50; empty: prints on the default section's printer)</span>
      </label>
      <input name="printer_ip" maxLength={120} defaultValue={x?.printer_ip || ''} placeholder="192.168.1.50" autoComplete="off" inputMode="decimal" />
      <div className="cn-hgrid2">
        <div>
          <label>Port</label>
          <input name="printer_port" inputMode="numeric" defaultValue={x?.printer_port || 9100} />
        </div>
        <div>
          <label>Paper</label>
          <select name="paper" defaultValue={x?.paper === '58' ? '58' : '80'}>
            <option value="80">80 mm</option>
            <option value="58">58 mm</option>
          </select>
        </div>
      </div>
      {x && (
        <>
          <label className="chk">
            <input type="checkbox" name="active" defaultChecked={x.active !== false && x.active !== 0} /> On
          </label>
          {!x.is_default && (
            <label className="chk">
              <input type="checkbox" name="is_default" /> Make this the default section
            </label>
          )}
        </>
      )}
      <p className="muted small">
        Most kitchen thermal printers with a network port take prints on port 9100. The printer's IP is on its self-test page (hold the feed button while
        switching it on).
      </p>
    </>
  );
}
