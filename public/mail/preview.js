import { esc2 } from './hr.js';
import { H, e } from './core.js';
import { undoToast } from './thread.js';

const bodyHtml = (text, sig) =>
  `${String(text || '')
    .trim()
    .split(/\n{2,}/)
    .map(p => `<p>${esc2(p).replace(/\n/g, '<br>')}</p>`)
    .join('')}${sig ? `<p class="muted">${esc2(sig).replace(/\n/g, '<br>')}</p>` : ''}`;
export async function previewDlg(ref, rf, d, redraw) {
  const body = { body: rf.body.value, to: rf.to?.value || undefined, cc: rf.cc.value.split(/[,;\s]+/).filter(Boolean) };
  let p;
  try {
    p = await H.api(`/maildesk/threads/${ref}/preview`, { method: 'POST', body });
  } catch (er) {
    return H.toast(er.message);
  }
  const fixes = p.changes.filter(c => c.from !== 'sentences');
  const dl = H.dlg(
    `<h2>Check before sending</h2>
    <table class="mprev small"><tr><th>From</th><td>${e(p.from)}</td></tr><tr><th>To</th><td>${e(p.to)}</td></tr>${p.cc.length ? `<tr><th>Cc</th><td>${e(p.cc.join(', '))}</td></tr>` : ''}<tr><th>Subject</th><td>${e(p.subject)}</td></tr></table>
    ${
      p.corrected !== p.text
        ? `<div class="queuebar small" style="margin:8px 0">${H.I('check', 16)}<span><b>Spelling checked${fixes.length ? ':' : ''}</b>${
            fixes.length
              ? ` ${fixes
                  .slice(0, 6)
                  .map(c => `${e(c.from)} → ${e(c.to)}`)
                  .join(', ')}${fixes.length > 6 ? ' …' : ''}`
              : ' sentences tidied'
          }</span>
      <button type="button" class="btn" id="pkeep">Use mine as written</button></div>`
        : ''
    }
    <label for="ptext">Text <small>(change it here if needed)</small></label><textarea id="ptext" name="text" rows="9" maxlength="20000">${e(p.corrected)}</textarea>
    ${p.ai?.check ? `<p class="mbar"><button type="button" class="btn" id="pai">${H.I('idea', 16)}Check with AI</button><span class="muted small" id="pnotes"></span></p>` : ''}
    <label>How it will look</label><div class="mprevbody" id="pbody">${bodyHtml(p.corrected, p.signature)}</div>
    <label class="small"><input type="checkbox" name="close"> Close the mail after sending</label>`,
    async f => {
      const r = await H.api(`/maildesk/threads/${ref}/reply`, { method: 'POST', body: { ...body, body: f.text.value, close: f.close.checked } });
      rf.body.value = '';
      undoToast(r.id, redraw);
      redraw();
    },
  );
  const okb = dl.querySelector('button[value=ok]');
  okb.innerHTML = `${H.I('send', 16)}Send`;
  const ta = dl.querySelector('#ptext'),
    show = () => {
      dl.querySelector('#pbody').innerHTML = bodyHtml(ta.value, p.signature);
    };
  ta.oninput = show;
  dl.querySelector('#pkeep')?.addEventListener('click', ev => {
    ta.value = p.text;
    show();
    ev.currentTarget.closest('.queuebar').remove();
  });
  dl.querySelector('#pai')?.addEventListener('click', async ev => {
    const b = ev.currentTarget;
    b.disabled = true;
    b.textContent = 'Checking…';
    try {
      const r = await H.api(`/maildesk/threads/${ref}/check`, { method: 'POST', body: { body: ta.value } });
      if (r.changed) {
        ta.value = r.text;
        show();
      }
      dl.querySelector('#pnotes').textContent = r.changed ? `Changed: ${r.notes.join('; ') || 'wording'}` : r.notes.join('; ') || 'Nothing to change';
    } catch (er) {
      dl.querySelector('#pnotes').textContent = er.message;
    } finally {
      b.disabled = false;
      b.innerHTML = `${H.I('idea', 16)}Check with AI`;
    }
  });
}
