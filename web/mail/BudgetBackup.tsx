// Super admin cards: the AI budget (one monthly total, shared across the mailboxes) and the nightly backups to OneDrive.
import { useState } from 'react';
import { useHost } from '../shared/host.tsx';
import { Icon, shortDate } from '../shared/desk.tsx';
import { MODE } from './core.tsx';

const usd = (n: number | null | undefined) => (n == null ? '—' : `$${Number(n).toFixed(Number(n) < 1 ? 3 : 2)}`);
export interface Budget {
  month: string;
  monthly_usd: number;
  spent: number;
  split: string;
  warn_pct: number;
  shares: Record<string, number | string>;
  features: { sort?: boolean; draft?: boolean; check?: boolean };
  avg_cost: { sort?: number; draft?: number; check?: number };
  providers: { name: string; active: boolean | number; priced: boolean }[];
  mailboxes: {
    id: string;
    address: string;
    campus: string;
    mode: string;
    limit: number | null;
    spent: number;
    uses: { sort: number; draft: number; check: number };
  }[];
}
type F = Record<string, HTMLInputElement>;
export function BudgetCard({ b, reload }: { b: Budget; reload: () => void }) {
  const { api, toast } = useHost();
  const [split, setSplit] = useState(b.split);
  const pct = (s: number, l: number | null) => (l ? Math.min(100, Math.round((100 * s) / l)) : null);
  const Bar = ({ s, l }: { s: number; l: number | null }) => {
    const p = pct(s, l);
    return l ? (
      <span className="mbudget">
        <i style={{ width: `${p}%` }} className={p! >= 100 ? 'full' : p! >= (b.warn_pct || 80) ? 'warn' : ''}></i>
      </span>
    ) : null;
  };
  const unpriced = b.providers.filter(x => x.active && !x.priced),
    perMail = b.avg_cost.sort,
    left = b.monthly_usd > 0 && perMail ? Math.max(0, Math.floor((b.monthly_usd - b.spent) / perMail)) : null;
  return (
    <section className="card" id="aib">
      <div className="chead">
        <Icon name="chart" size={16} />
        <span>AI budget</span>
        <span className="muted small">{b.month}</span>
      </div>
      <p className="muted small">
        One AI subscription serves every mailbox. Set the monthly total and how it is shared. When a mailbox's share (or the total) is used up, the AI pauses
        for it until next month: mail is still sorted by the rules (the rest waits in Review) and replies are written without drafts. Spelling checks in the
        preview are free (on this server).
      </p>
      {!!unpriced.length && (
        <p className="err small">Enter the prices of {unpriced.map(x => x.name).join(', ')} (AI providers → Edit), or spending cannot be counted.</p>
      )}
      <p>
        <b>{usd(b.spent)}</b> used of{' '}
        {b.monthly_usd > 0 ? (
          <>
            <b>${b.monthly_usd}</b> this month <Bar s={b.spent} l={b.monthly_usd} />
          </>
        ) : (
          'no set total'
        )}
        {!!perMail && (
          <span className="muted small">
            {' '}
            · per 1,000: sorting ≈ {usd(perMail * 1000)}
            {b.avg_cost.draft ? `, drafts ≈ ${usd(b.avg_cost.draft * 1000)}` : ''}
            {b.avg_cost.check ? `, checks ≈ ${usd(b.avg_cost.check * 1000)}` : ''}
            {left !== null ? ` · about ${left.toLocaleString('en-IN')} more mails can be sorted` : ''}
          </span>
        )}
      </p>
      <form
        id="aibf"
        onSubmit={async e => {
          e.preventDefault();
          const form = e.currentTarget,
            f = form.elements as unknown as F;
          const shares = Object.fromEntries([...form.querySelectorAll<HTMLInputElement>('[name^=share_]')].map(i => [i.name.slice(6), i.value]));
          try {
            await api('/maildesk/ai-budget', {
              method: 'PUT',
              body: {
                monthly_usd: f.monthly_usd.value,
                split,
                warn_pct: f.warn_pct.value,
                shares,
                features: { sort: f.f_sort.checked, draft: f.f_draft.checked, check: f.f_check.checked },
              },
            });
            toast('Budget saved');
            reload();
          } catch (er) {
            toast((er as Error).message);
          }
        }}
      >
        <div className="row">
          <div>
            <label>Monthly total (US$; 0 = no limit)</label>
            <input name="monthly_usd" type="number" min="0" step="0.01" defaultValue={b.monthly_usd} />
          </div>
          <div>
            <label>Shared</label>
            <select name="split" value={split} onChange={e => setSplit(e.target.value)}>
              <option value="equal">Equally between the mailboxes that are on</option>
              <option value="custom">As set below for each mailbox</option>
            </select>
          </div>
          <div>
            <label>Warn at (%)</label>
            <input name="warn_pct" type="number" min="10" max="100" defaultValue={b.warn_pct} />
          </div>
        </div>
        <label>Use the AI for</label>
        <div className="mbar">
          <label className="small">
            <input type="checkbox" name="f_sort" defaultChecked={b.features.sort !== false} /> Sorting new mail
          </label>
          <label className="small">
            <input type="checkbox" name="f_draft" defaultChecked={b.features.draft !== false} /> Suggest a reply
          </label>
          <label className="small">
            <input type="checkbox" name="f_check" defaultChecked={b.features.check !== false} /> Check with AI
          </label>
        </div>
        <div className="tblbox keep">
          <table className="ttable">
            <thead>
              <tr>
                <th>Mailbox</th>
                <th>Share (US$)</th>
                <th>Used</th>
                <th>Sorted · drafts · checks</th>
              </tr>
            </thead>
            <tbody>
              {b.mailboxes.map(m => (
                <tr key={m.id}>
                  <td>
                    <b>{m.address}</b>
                    <div className="muted small">
                      {m.campus} · {MODE[m.mode] || m.mode}
                    </div>
                  </td>
                  <td>
                    {split === 'custom' ? (
                      <input
                        name={`share_${m.id}`}
                        type="number"
                        min="0"
                        step="0.01"
                        defaultValue={b.shares[m.id] ?? ''}
                        placeholder="total only"
                        style={{ maxWidth: 120 }}
                      />
                    ) : m.limit != null ? (
                      usd(m.limit)
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    {usd(m.spent)} <Bar s={m.spent} l={m.limit} />
                  </td>
                  <td className="small">
                    {m.uses.sort} · {m.uses.draft} · {m.uses.check}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          <button className="btn primary">Save budget</button>
        </p>
      </form>
    </section>
  );
}
export interface Backup {
  on: boolean;
  drive: boolean;
  running?: boolean;
  at: string;
  keep_days: number;
  folder: string;
  photos: boolean;
  last?: { ok: boolean; at: string; reason: string; steps: { ok: boolean; text: string }[] } | null;
}
export function BackupCard({ b, reload }: { b: Backup; reload: () => void }) {
  const { api, toast } = useHost();
  const [running, setRunning] = useState(!!b.running);
  const l = b.last;
  return (
    <section className="card" id="bkc">
      <div className="mt-h">
        <div className="chead">
          <Icon name="download" size={16} />
          <span>Backups to OneDrive</span>
        </div>
        {!b.on ? (
          <span className="mchip">Off</span>
        ) : l?.ok ? (
          <span className="mchip sla-closed">On · last one fine</span>
        ) : l ? (
          <span className="mchip sla-overdue">On · last one failed</span>
        ) : (
          <span className="mchip sla-hold">On · none yet</span>
        )}
      </div>
      <p className="muted small">
        Every night a copy of the whole ONE Desk database (tickets, mail, settings) and the desk's photos go to the connected OneDrive, off this server, so a
        lost server loses nothing. Database copies are kept for the days set below; each photo is sent once.
        {b.drive ? '' : ' Connect OneDrive first (the card above).'}
      </p>
      <form
        id="bkf"
        onSubmit={async e => {
          e.preventDefault();
          const f = e.currentTarget.elements as unknown as F;
          try {
            await api('/maildesk/backup', {
              method: 'PUT',
              body: { on: f.on.checked, at: f.at.value, keep_days: Number(f.keep_days.value), photos: f.photos.checked, folder: f.folder.value },
            });
            toast('Backups saved');
            reload();
          } catch (er) {
            toast((er as Error).message);
          }
        }}
      >
        <div className="row">
          <div>
            <label>Every night at (India time)</label>
            <input name="at" type="time" defaultValue={b.at} />
          </div>
          <div>
            <label>Keep copies (days)</label>
            <input name="keep_days" type="number" min="1" max="365" defaultValue={b.keep_days} />
          </div>
          <div>
            <label>Folder in OneDrive</label>
            <input name="folder" defaultValue={b.folder} maxLength={100} />
          </div>
        </div>
        <div className="mbar">
          <label className="small">
            <input type="checkbox" name="on" defaultChecked={b.on} disabled={!b.drive} /> On
          </label>
          <label className="small">
            <input type="checkbox" name="photos" defaultChecked={b.photos} /> Include the photos
          </label>
        </div>
        <p className="mbar">
          <button className="btn primary">Save</button>
          <button
            type="button"
            className="btn"
            id="bknow"
            disabled={!b.drive || running}
            onClick={async () => {
              setRunning(true);
              try {
                await api('/maildesk/backup/run', { method: 'POST' });
                for (let i = 0; i < 120; i++) {
                  await new Promise(r => setTimeout(r, 2000));
                  const x = await api<Backup>('/maildesk/backup');
                  if (!x.running) {
                    toast(x.last?.ok ? 'Backup done' : 'Backup failed: see the steps');
                    break;
                  }
                }
                reload();
              } catch (er) {
                toast((er as Error).message);
              }
              setRunning(false);
            }}
          >
            {running ? 'Backing up…' : 'Back up now'}
          </button>
        </p>
      </form>
      {l && (
        <>
          <ul className="msteps">
            {l.steps.map((x, i) => (
              <li key={i} className={x.ok ? 'ok' : 'bad'}>
                <Icon name={x.ok ? 'check' : 'x'} size={14} />
                <span>{x.text}</span>
              </li>
            ))}
          </ul>
          <div className="muted small">
            Last: {shortDate(l.at)} ({l.reason})
          </div>
        </>
      )}
      <details>
        <summary className="small">How to bring a copy back</summary>
        <p className="small">
          Download <span className="mono">onedesk-YYYY-MM-DD.dump</span> from OneDrive to the server, then:{' '}
          <span className="mono">pg_restore --clean -d "$DATABASE_URL" onedesk-YYYY-MM-DD.dump</span>, and copy the <span className="mono">uploads</span> folder
          back to <span className="mono">data/uploads</span>. Then <span className="mono">pm2 restart one-desk</span>.
        </p>
      </details>
    </section>
  );
}
