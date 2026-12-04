import { H, e } from './core.js';
import { subnav } from './home.js';

/* ================= AI Mail off for this campus (a super admin can turn it on here) ================= */
export async function offPage(main, me) {
  const tid = localStorage.getItem('tid') || '',
    all = (await H.api('/me')).tenants || [],
    tn = all.find(t => t.id === tid);
  main.innerHTML = `<div class="card mstart"><div class="chead">${H.I('mail', 18)}<span>AI Mail is off for ${e(tn?.name || 'this campus')}</span></div>
    <p>AI Mail answers the campus's shared mailboxes (admissions@, hr@, reach@ …) inside ONE Desk: mail is read and sorted by AI, the right officers reply from the same address, nothing is missed (reply targets and escalation), and resumes and attachments are kept in OneDrive.</p>
    ${
      me.can_turn_on
        ? `<p class="muted small">Turning it on shows AI Mail to this campus's admins. Nothing is read or sent until you connect Microsoft 365 and add a mailbox (the steps follow). You can turn it off again at any time in Tenants → Features.</p>
      <p><button type="button" class="btn primary" id="mon">${H.I('check', 16)}Turn on AI Mail for ${e(tn?.code || 'this campus')}</button></p>`
        : '<p class="muted small">The super admin turns AI Mail on for a campus.</p>'
    }</div>`;
  main.querySelector('#mon')?.addEventListener('click', async ev => {
    ev.target.disabled = true;
    try {
      let on = [];
      try {
        on = JSON.parse(tn?.features_on || '[]');
      } catch {
        on = [];
      }
      await H.api('/tenants/' + tid, { method: 'PATCH', body: { features_on: [...new Set([...on, 'mail'])] } }); // the same switch as Tenants → Features; the others stay as they are
      H.toast('AI Mail is on for this campus');
      setTimeout(() => location.reload(), 400);
    } catch (er) {
      H.toast(er.message);
      ev.target.disabled = false;
    }
  });
}
/* ================= Get started: the steps until the first mailbox is live ================= */
export async function startPage(main, me) {
  const cx = me.admin ? await H.api('/maildesk/connections').catch(() => null) : null;
  const step = (done, title, text, link) =>
    `<li class="${done ? 'done' : ''}"><span class="mst-n">${done ? H.I('check', 16) : ''}</span><div><b>${title}</b><p class="muted small">${text}</p>${link || ''}</div></li>`;
  const go = (href, label) => `<a class="btn" href="${href}">${label}</a>`;
  main.innerHTML = `${subnav(me, 'list')}<div class="card mstart"><div class="chead">${H.I('mail', 18)}<span>Get started with AI Mail</span></div>
    ${
      me.admin
        ? `<ol class="mst">
      ${step(true, 'AI Mail is on for this campus', 'Its admins can see AI Mail now. Turn it off any time in Tenants → Features.')}
      ${step(!!cx?.ms365?.connected, 'Connect Microsoft 365', "Paste the ONE Desk app's three values from Entra and press Save and test. The steps are on the card.", go('#/c/mail/settings', 'Open Settings'))}
      ${step(false, 'Add the first mailbox', 'e.g. admissions@ or reach@. It starts Off, so nothing happens until you switch it on.', go('#/c/mail/settings', 'Add a mailbox'))}
      ${step(false, 'Pick its officers and reply targets', 'Any number of nodal officers (they get the mail on their Home) and escalation officers, each with a backup.')}
      ${step(false, 'Shadow for a week, then Live', 'In Shadow, mail is read and sorted but nothing is sent: check the sorting, then switch to Live.')}
      ${step(!!cx?.onedrive?.connected, 'Optional: OneDrive, AI and apps', 'OneDrive for resumes, attachments and backups; an AI provider with a monthly budget; connected apps.', go('#/c/mail/settings', 'Settings'))}</ol>`
        : `<p>AI Mail is on for this campus, but no mailbox is set up yet.</p><p class="muted small">The super admin connects Microsoft 365 and adds this campus's mailboxes${me.setup ? ". Then you pick each mailbox's officers and reply targets in Settings." : '.'}</p>${me.setup ? go('#/c/mail/settings', 'Open Settings') : ''}`
    }</div>`;
}
