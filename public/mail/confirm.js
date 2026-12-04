import { H, e } from './core.js';
import { subnav } from './home.js';

/* ================= Confirm queue ================= */
export async function confirmPage(main, me) {
  const rows = await H.api('/maildesk/confirm');
  main.innerHTML = `${subnav(me, 'confirm')}<div class="card"><div class="mt-h"><div class="mt-t"><h2>Auto-replies waiting for you</h2><span class="mt-n">${rows.length}</span></div>
    ${rows.length > 1 ? '<button type="button" class="btn primary" id="call">Confirm all ticked</button>' : ''}</div>
    <p class="muted small">Each new mail gets a "we received it" reply. Check it, change the words if needed, then Confirm. Nothing goes out without a click. Red: waiting over a day.</p>
    ${
      rows
        .map(
          r => `<div class="card mconf ${r.stale ? 'stale' : ''}" data-id="${r.id}"><div class="mbar"><input type="checkbox" aria-label="Tick ${e(r.ref)}" checked>
      <a href="#/c/mail/t/${e(r.ref)}"><span class="mono">${e(r.ref)}</span> ${e(r.subject || '(no subject)')}</a><span class="muted small">to ${e(r.requester_name || r.requester_email)} · ${e(r.address)} · ${H.shortDate(r.created_at)}</span></div>
      <details><summary class="small">Their mail</summary><div class="mm-b small">${e(r.their_text || '').replace(/\n/g, '<br>')}</div></details>
      <textarea rows="6" aria-label="Reply for ${e(r.ref)}">${e(r.body_text)}</textarea>
      <p class="mbar"><button type="button" class="btn primary" data-ok>Confirm</button><button type="button" class="btn" data-no>Don't send</button></p></div>`,
        )
        .join('') || H.emptyState('All clear', 'No auto-reply is waiting.')
    }</div>`;
  const redraw = () => confirmPage(main, { ...me, confirm: Math.max(0, me.confirm - 1) });
  main.querySelectorAll('.mconf').forEach(c => {
    const id = c.dataset.id,
      orig = rows.find(r => r.id === id).body_text,
      ta = c.querySelector('textarea');
    c.querySelector('[data-ok]').onclick = async () => {
      try {
        await H.api(`/maildesk/outbound/${id}/confirm`, { method: 'POST', body: ta.value !== orig ? { body: ta.value } : {} });
        H.toast('Confirmed: sending');
        redraw();
      } catch (er) {
        H.toast(er.message);
      }
    };
    c.querySelector('[data-no]').onclick = async () => {
      try {
        await H.api(`/maildesk/outbound/${id}/cancel`, { method: 'POST' });
        H.toast('Not sent');
        redraw();
      } catch (er) {
        H.toast(er.message);
      }
    };
  });
  main.querySelector('#call')?.addEventListener('click', async () => {
    const ids = [...main.querySelectorAll('.mconf')]
      .filter(c => c.querySelector('input[type=checkbox]').checked && c.querySelector('textarea').value === rows.find(r => r.id === c.dataset.id).body_text)
      .map(c => c.dataset.id);
    if (!ids.length) return H.toast('Tick the replies to send (an edited reply is confirmed on its own)');
    try {
      const r = await H.api('/maildesk/confirm-bulk', { method: 'POST', body: { ids } });
      H.toast(`${r.confirmed} confirmed${r.skipped?.length ? `; ${r.skipped.length} could not go: ${r.skipped[0].why}` : ''}`);
      redraw();
    } catch (er) {
      H.toast(er.message);
    }
  });
}
