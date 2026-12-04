import { every } from '../core.js';

// Printers: kitchen sections, each with its network printer; a paid order's KOT prints as one slip per section (the counter keeps the full bill)
export async function printers(pg) {
  const { I, api, dlg, draw, esc, hash, head, main, toast, wire } = pg;
  const d = await api('/canteen/printers'),
    secs = d.sections,
    deskUrl = location.origin;
  const secRow =
    x => `<tr><td><b>${esc(x.name)}</b>${x.is_default ? ' <span class="pill p-low">Default</span>' : ''}${x.active ? '' : ' <span class="pill s-closed">Off</span>'}</td>
    <td class="mono">${x.printer_ip ? `${esc(x.printer_ip)}:${x.printer_port || 9100}` : `<span class="muted">${x.is_default ? 'no printer yet' : 'prints on the default'}</span>`}</td><td>${esc(x.paper || '80')} mm</td>
    <td>${x.last_status === 'ok' ? `<span class="cn-slip printed">${I('check', 12)} printed</span>` : x.last_status === 'error' ? `<span class="cn-slip failed" title="${esc(x.last_error || '')}">${I('alert', 12)} ${esc(x.last_error || 'failed')}</span>` : '<span class="muted small">—</span>'}${x.failed ? ` <span class="cn-slip failed">${x.failed} failed</span>` : ''}${x.waiting ? ` <span class="muted small">${x.waiting} waiting</span>` : ''}</td>
    <td style="white-space:nowrap"><button class="btn soft" data-ptest="${x.id}">Test print</button> <button class="btn" data-pedit="${x.id}">Edit</button> <button class="iconbtn" data-pdel="${x.id}" aria-label="Delete ${esc(x.name)}">✕</button></td></tr>`;
  main.innerHTML = `${head()}
    <div class="card cn-prt"><div class="cn-prth"><div><b>Kitchen printers</b><div class="muted small">Each section (Tea, Biryani, Pizza & Burger…) has its own printer. A paid order's KOT prints as one slip per section with only that section's items; the counter still prints the full bill.</div></div>
      <label class="cfrow" style="margin:0"><span><b>Section printers</b><small>${d.on ? 'On: KOTs print on the section printers' : 'Off: KOTs print as before'}</small></span><input type="checkbox" class="tgl" id="pon" role="switch" ${d.on ? 'checked' : ''}></label></div>
      <div class="cn-helper ${d.helper.online ? 'on' : ''}">${I(d.helper.online ? 'ccheck' : 'alert', 16)} <span><b>Print helper ${d.helper.online ? 'online' : 'not running'}</b> <span class="muted small">${d.helper.seen_at ? `last seen ${new Date(d.helper.seen_at).toLocaleString('en-IN', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}` : 'never seen'}</span>
        <span class="muted small" style="display:block">The desk is on the internet and cannot reach the kitchen printers by itself: one computer in the kitchen (on the printers' network) runs the print helper and sends every slip to its printer.</span></span>
        <button class="btn soft" id="pkey">${d.has_key ? 'Replace key' : 'Set up the print helper'}</button></div></div>
    <div class="card"><div class="cn-prth"><b>Sections</b><button class="btn primary" id="padd">${I('plus', 16)} Add section</button></div>
      ${secs.length ? `<div class="tblbox keep"><table class="cn-itab"><thead><tr><th>Section</th><th>Printer (IP:port)</th><th>Paper</th><th>Last print</th><th></th></tr></thead><tbody>${secs.map(secRow).join('')}</tbody></table></div>` : '<p class="muted small">No sections yet. Add one per kitchen counter that has its own printer (Tea, Biryani, Pizza & Burger…). The first one is the default: it prints the items of any section without a printer.</p>'}</div>
    ${
      secs.length
        ? `<div class="card"><b>Which section makes what</b><div class="muted small">Each menu category goes to one section. A category with no section goes to the default section.</div>
      <div class="cn-catsec">${d.categories.map(c => `<label><span>${esc(c.name)}</span><select data-csec="${c.id}"><option value="">Default (${esc(secs.find(x => x.is_default)?.name || '')})</option>${secs.map(x => `<option value="${x.id}" ${c.section_id === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>`).join('') || '<p class="muted small">Add menu categories on the Menu tab.</p>'}</div></div>`
        : ''
    }`;
  wire();
  const secForm = (
    x = {},
  ) => `<h3>${x.id ? 'Edit section' : 'New section'}</h3><label>Name</label><input name="name" required maxlength="40" value="${esc(x.name || '')}" placeholder="e.g. Biryani">
    <label>Printer IP address <span class="muted small">(on the kitchen network, e.g. 192.168.1.50; empty: prints on the default section's printer)</span></label><input name="printer_ip" maxlength="120" value="${esc(x.printer_ip || '')}" placeholder="192.168.1.50" autocomplete="off" inputmode="decimal">
    <div class="cn-hgrid2"><div><label>Port</label><input name="printer_port" inputmode="numeric" value="${x.printer_port || 9100}"></div><div><label>Paper</label><select name="paper"><option value="80" ${x.paper !== '58' ? 'selected' : ''}>80 mm</option><option value="58" ${x.paper === '58' ? 'selected' : ''}>58 mm</option></select></div></div>
    ${x.id ? `<label class="chk"><input type="checkbox" name="active" ${x.active !== false ? 'checked' : ''}> On</label>${x.is_default ? '' : '<label class="chk"><input type="checkbox" name="is_default"> Make this the default section</label>'}` : ''}
    <p class="muted small">Most kitchen thermal printers with a network port take prints on port 9100. The printer's IP is on its self-test page (hold the feed button while switching it on).</p>`;
  const secBody = f => ({
    name: f.name.value,
    printer_ip: f.printer_ip.value.trim(),
    printer_port: f.printer_port.value,
    paper: f.paper.value,
    ...(f.active ? { active: f.active.checked } : {}),
    ...(f.is_default?.checked ? { is_default: true } : {}),
  });
  document.getElementById('padd').onclick = () =>
    dlg(
      secForm(),
      async f => {
        await api('/canteen/sections', { method: 'POST', body: secBody(f) });
        toast('Section added');
        draw();
      },
      'Add section',
    );
  main.querySelectorAll('[data-pedit]').forEach(
    b =>
      (b.onclick = () => {
        const x = secs.find(y => y.id === b.dataset.pedit);
        dlg(secForm(x), async f => {
          await api('/canteen/sections/' + x.id, { method: 'PATCH', body: secBody(f) });
          toast('Saved');
          draw();
        });
      }),
  );
  main.querySelectorAll('[data-pdel]').forEach(
    b =>
      (b.onclick = async () => {
        const x = secs.find(y => y.id === b.dataset.pdel);
        if (!confirm(`Delete the ${x.name} section? Its categories go to the default section.`)) return;
        try {
          await api('/canteen/sections/' + x.id, { method: 'DELETE' });
          toast('Section deleted');
        } catch (e) {
          toast(e.message);
        }
        draw();
      }),
  );
  main.querySelectorAll('[data-ptest]').forEach(
    b =>
      (b.onclick = async () => {
        b.disabled = true;
        try {
          await api(`/canteen/sections/${b.dataset.ptest}/test`, { method: 'POST' });
          toast(d.helper.online ? 'Test print sent' : 'Test print waiting: start the print helper on the kitchen computer');
        } catch (e) {
          toast(e.message);
        }
        setTimeout(draw, 2500);
      }),
  );
  main.querySelectorAll('[data-csec]').forEach(
    sel =>
      (sel.onchange = async () => {
        try {
          await api(`/canteen/categories/${sel.dataset.csec}/section`, { method: 'PUT', body: { section_id: sel.value || null } });
          toast('Saved');
        } catch (e) {
          toast(e.message);
          draw();
        }
      }),
  );
  document.getElementById('pon').onchange = async e => {
    try {
      await api('/canteen/printers', { method: 'PUT', body: { on: e.target.checked } });
      toast(e.target.checked ? 'Section printers on' : 'Section printers off');
    } catch (er) {
      toast(er.message);
    }
    draw();
  };
  // the print key: shown once, with the command for the kitchen computer
  document.getElementById('pkey').onclick = () =>
    dlg(
      `<h3>Print helper</h3><p class="muted small" style="margin-top:0">${d.has_key ? 'A new key stops the old one: update the kitchen computer with it.' : "Makes the key the kitchen computer uses to take this campus's prints."} The key is shown only once.</p>`,
      async () => {
        const { key } = await api('/canteen/printers/key', { method: 'POST' }),
          cmd = `DESK_URL=${deskUrl} PRINT_KEY=${key} node tools/print-agent.mjs`;
        const k = dlg(
          `<h3>Print helper key</h3><p>On the kitchen computer (it needs <b>Node.js</b> and the <span class="mono">tools/print-agent.mjs</span> file from ONE Desk), run:</p>
      <pre class="cn-cmd">${esc(cmd)}</pre><p class="muted small">Windows (Command Prompt): <span class="mono">set DESK_URL=${esc(deskUrl)} &amp;&amp; set PRINT_KEY=${esc(key)} &amp;&amp; node tools\\print-agent.mjs</span></p>
      <p class="muted small">Keep it running during service. This key is not shown again: copy it now.</p><p><button type="button" class="btn soft" id="kcopy">${I('copy', 16)} Copy the command</button></p>`,
          async () => {
            draw();
          },
          'Done',
        );
        k.querySelector('#kcopy').onclick = async () => {
          try {
            await navigator.clipboard.writeText(cmd);
            toast('Copied');
          } catch {
            toast('Select the command and copy it');
          }
        };
      },
      d.has_key ? 'Replace key' : 'Make the key',
    );
  every(15000, () => !document.querySelector('dialog') && draw(), hash);
}
