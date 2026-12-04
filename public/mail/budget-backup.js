import { H, MODE, e, sel } from './core.js';

/* ================= AI budget (super admin): one monthly total, split across the mailboxes ================= */
const usd = n => (n == null ? '—' : `$${Number(n).toFixed(Number(n) < 1 ? 3 : 2)}`);
export function budgetCard(b) {
  const pct = (s2, l) => (l ? Math.min(100, Math.round((100 * s2) / l)) : null),
    bar = (s2, l) =>
      l
        ? `<span class="mbudget"><i style="width:${pct(s2, l)}%" class="${pct(s2, l) >= 100 ? 'full' : pct(s2, l) >= (b.warn_pct || 80) ? 'warn' : ''}"></i></span>`
        : '';
  const unpriced = b.providers.filter(x => x.active && !x.priced);
  const perMail = b.avg_cost.sort,
    left = b.monthly_usd > 0 && perMail ? Math.max(0, Math.floor((b.monthly_usd - b.spent) / perMail)) : null;
  return `<section class="card" id="aib"><div class="chead">${H.I('chart', 16)}<span>AI budget</span><span class="muted small">${e(b.month)}</span></div>
    <p class="muted small">One AI subscription serves every mailbox. Set the monthly total and how it is shared. When a mailbox's share (or the total) is used up, the AI pauses for it until next month: mail is still sorted by the rules (the rest waits in Review) and replies are written without drafts. Spelling checks in the preview are free (on this server).</p>
    ${unpriced.length ? `<p class="err small">Enter the prices of ${e(unpriced.map(x => x.name).join(', '))} (AI providers → Edit), or spending cannot be counted.</p>` : ''}
    <p><b>${usd(b.spent)}</b> used of ${b.monthly_usd > 0 ? `<b>$${b.monthly_usd}</b> this month ${bar(b.spent, b.monthly_usd)}` : 'no set total'}
      ${perMail ? `<span class="muted small"> · per 1,000: sorting ≈ ${usd(perMail * 1000)}${b.avg_cost.draft ? `, drafts ≈ ${usd(b.avg_cost.draft * 1000)}` : ''}${b.avg_cost.check ? `, checks ≈ ${usd(b.avg_cost.check * 1000)}` : ''}${left !== null ? ` · about ${left.toLocaleString('en-IN')} more mails can be sorted` : ''}</span>` : ''}</p>
    <form id="aibf"><div class="row"><div><label>Monthly total (US$; 0 = no limit)</label><input name="monthly_usd" type="number" min="0" step="0.01" value="${e(b.monthly_usd)}"></div>
      <div><label>Shared</label>${sel(
        'split',
        [
          ['equal', 'Equally between the mailboxes that are on'],
          ['custom', 'As set below for each mailbox'],
        ],
        b.split,
      )}</div>
      <div><label>Warn at (%)</label><input name="warn_pct" type="number" min="10" max="100" value="${e(b.warn_pct)}"></div></div>
      <label>Use the AI for</label><div class="mbar"><label class="small"><input type="checkbox" name="f_sort" ${b.features.sort !== false ? 'checked' : ''}> Sorting new mail</label>
        <label class="small"><input type="checkbox" name="f_draft" ${b.features.draft !== false ? 'checked' : ''}> Suggest a reply</label><label class="small"><input type="checkbox" name="f_check" ${b.features.check !== false ? 'checked' : ''}> Check with AI</label></div>
      <div class="tblbox keep"><table class="ttable"><thead><tr><th>Mailbox</th><th>Share (US$)</th><th>Used</th><th>Sorted · drafts · checks</th></tr></thead><tbody>
        ${b.mailboxes
          .map(
            m => `<tr><td><b>${e(m.address)}</b><div class="muted small">${e(m.campus)} · ${e(MODE[m.mode] || m.mode)}</div></td>
          <td>${b.split === 'custom' ? `<input name="share_${e(m.id)}" type="number" min="0" step="0.01" value="${e(b.shares[m.id] ?? '')}" placeholder="total only" style="max-width:120px">` : m.limit != null ? usd(m.limit) : '—'}</td>
          <td>${usd(m.spent)} ${bar(m.spent, m.limit)}</td><td class="small">${m.uses.sort} · ${m.uses.draft} · ${m.uses.check}</td></tr>`,
          )
          .join('')}</tbody></table></div>
      <p><button class="btn primary">Save budget</button></p></form></section>`;
}
export function wireBudget(main, b, redraw) {
  const f = main.querySelector('#aibf');
  if (!f) return;
  f.split.onchange = () => {
    b.split = f.split.value;
    main.querySelector('#aib').outerHTML = budgetCard(b);
    wireBudget(main, b, redraw);
  };
  f.onsubmit = async ev => {
    ev.preventDefault();
    const shares = Object.fromEntries([...f.querySelectorAll('[name^=share_]')].map(i => [i.name.slice(6), i.value]));
    try {
      await H.api('/maildesk/ai-budget', {
        method: 'PUT',
        body: {
          monthly_usd: f.monthly_usd.value,
          split: f.split.value,
          warn_pct: f.warn_pct.value,
          shares,
          features: { sort: f.f_sort.checked, draft: f.f_draft.checked, check: f.f_check.checked },
        },
      });
      H.toast('Budget saved');
      redraw();
    } catch (er) {
      H.toast(er.message);
    }
  };
}

/* ================= Backups to OneDrive (super admin): the database and the desk's photos, every night ================= */
export function backupCard(b) {
  const l = b.last;
  return `<section class="card" id="bkc"><div class="mt-h"><div class="chead">${H.I('download', 16)}<span>Backups to OneDrive</span></div>${!b.on ? '<span class="mchip">Off</span>' : l?.ok ? '<span class="mchip sla-closed">On · last one fine</span>' : l ? '<span class="mchip sla-overdue">On · last one failed</span>' : '<span class="mchip sla-hold">On · none yet</span>'}</div>
    <p class="muted small">Every night a copy of the whole ONE Desk database (tickets, mail, settings) and the desk's photos go to the connected OneDrive, off this server, so a lost server loses nothing. Database copies are kept for the days set below; each photo is sent once.${b.drive ? '' : ' Connect OneDrive first (the card above).'}</p>
    <form id="bkf"><div class="row"><div><label>Every night at (India time)</label><input name="at" type="time" value="${e(b.at)}"></div><div><label>Keep copies (days)</label><input name="keep_days" type="number" min="1" max="365" value="${e(b.keep_days)}"></div>
      <div><label>Folder in OneDrive</label><input name="folder" value="${e(b.folder)}" maxlength="100"></div></div>
      <div class="mbar"><label class="small"><input type="checkbox" name="on" ${b.on ? 'checked' : ''} ${b.drive ? '' : 'disabled'}> On</label><label class="small"><input type="checkbox" name="photos" ${b.photos ? 'checked' : ''}> Include the photos</label></div>
      <p class="mbar"><button class="btn primary">Save</button><button type="button" class="btn" id="bknow" ${b.drive && !b.running ? '' : 'disabled'}>${b.running ? 'Backing up…' : 'Back up now'}</button></p></form>
    ${l ? `<ul class="msteps">${l.steps.map(x => `<li class="${x.ok ? 'ok' : 'bad'}">${H.I(x.ok ? 'check' : 'x', 14)}<span>${e(x.text)}</span></li>`).join('')}</ul><div class="muted small">Last: ${H.shortDate(l.at)} (${e(l.reason)})</div>` : ''}
    <details><summary class="small">How to bring a copy back</summary><p class="small">Download <span class="mono">onedesk-YYYY-MM-DD.dump</span> from OneDrive to the server, then: <span class="mono">pg_restore --clean -d "$DATABASE_URL" onedesk-YYYY-MM-DD.dump</span>, and copy the <span class="mono">uploads</span> folder back to <span class="mono">data/uploads</span>. Then <span class="mono">pm2 restart one-desk</span>.</p></details></section>`;
}
export function wireBackup(main, b, redraw) {
  const f = main.querySelector('#bkf');
  if (!f) return;
  f.onsubmit = async ev => {
    ev.preventDefault();
    try {
      await H.api('/maildesk/backup', {
        method: 'PUT',
        body: { on: f.on.checked, at: f.at.value, keep_days: Number(f.keep_days.value), photos: f.photos.checked, folder: f.folder.value },
      });
      H.toast('Backups saved');
      redraw();
    } catch (er) {
      H.toast(er.message);
    }
  };
  main.querySelector('#bknow')?.addEventListener('click', async ev => {
    ev.target.disabled = true;
    ev.target.textContent = 'Backing up…';
    try {
      await H.api('/maildesk/backup/run', { method: 'POST' });
      for (let i = 0; i < 120; i++) {
        await new Promise(r => setTimeout(r, 2000));
        const x = await H.api('/maildesk/backup');
        if (!x.running) {
          H.toast(x.last?.ok ? 'Backup done' : 'Backup failed: see the steps');
          break;
        }
      }
      redraw();
    } catch (er) {
      H.toast(er.message);
      ev.target.disabled = false;
    }
  });
}
