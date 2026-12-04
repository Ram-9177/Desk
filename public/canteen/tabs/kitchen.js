import { chime, every, minsText, stockDialog } from '../core.js';
import { sendPrint } from '../print.js';
import { thumb } from '../student.js';
import { kept } from '../staff.js';

// Kitchen: each paid order is a KOT (kitchen order ticket): items and quantities, start cooking, then ready
export async function kitchen(pg) {
  const { I, api, can, dlg, draw, esc, hash, head, main, toast, wire } = pg;
  const k = await api('/canteen/kitchen'),
    age = iso => Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 6e4)) || 0; // no time known: 0, never NaN
  const ids = k.kots.map(o => o.id),
    fresh = kept.kotSeen ? k.kots.filter(o => !kept.kotSeen.includes(o.id)) : [];
  if (fresh.length) {
    chime();
    toast('New KOT in the kitchen');
  }
  kept.kotSeen = ids;
  pg.prNow = k.print;
  pg.nameNow = k.name;
  const fq = n => (Math.round(n * 1000) / 1000).toLocaleString('en-IN');
  const kot =
    o => `<div class="card cn-kot ${o.kot_started_at ? 'cooking' : 'new'} ${age(o.accepted_at || o.paid_at || o.created_at) > (k.sla?.prep || 15) ? 'late' : ''}" data-tk="${o.token_no}"><div class="cn-koth"><b>KOT ${o.token}</b><span>${o.fulfil === 'delivery' ? `${I('pin', 13)} Delivery` : 'Pickup'}</span><span class="cn-age">${minsText(age(o.accepted_at || o.paid_at || o.created_at))}</span></div>
    <table class="cn-ktab"><tbody>${o.items.map(i => `<tr><td class="q">${i.qty}</td><td>${thumb(i.img, 'sm')}${esc(i.name)}${i.booked ? ' <span class="cn-oos">was out of stock</span>' : ''}${i.parts?.length ? `<div class="muted small">${i.parts.map(p => `${p.qty * i.qty} × ${esc(p.name)}`).join(' · ')}</div>` : ''}</td></tr>`).join('')}</tbody></table>
    ${o.note ? `<div class="cn-note">${I('pencil', 13)} ${esc(o.note)}</div>` : ''}<div class="muted small">${esc(o.name)} · paid ${new Date(o.accepted_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })}</div>
    <div class="fact">${o.kot_started_at ? `<button class="btn primary" data-k="ready" data-id="${o.id}">${I('bell', 16)} ${o.fulfil === 'delivery' ? 'Ready · packed' : 'Ready'}</button>` : `<button class="btn primary" data-k="start" data-id="${o.id}">${I('play', 16)} Start cooking</button>`}${k.sections_on ? `<button class="btn ${o.print?.some(p => p.status === 'failed') ? 'danger' : ''}" data-reslip="${o.id}" aria-label="Print KOT ${o.token} again on the section printers">${o.print?.some(p => p.status === 'failed') ? 'Reprint' : 'Print again'}</button>` : `<button class="btn" data-print="${o.id}" aria-label="Print KOT ${o.token}">Print</button>`}</div>
    ${k.sections_on && o.print?.length ? `<div class="cn-slips">${o.print.map(p => `<span class="cn-slip ${p.status}" title="${esc(p.error || '')}">${I(p.status === 'printed' ? 'check' : p.status === 'failed' ? 'alert' : 'clock', 12)} ${esc(p.section)}${p.status === 'failed' ? ' · printer failed' : p.status === 'printed' ? '' : ' · printing…'}</span>`).join('')}</div>` : ''}</div>`;
  main.innerHTML = `${head()}<div class="cn-kh"><b>${esc(k.name)} · Kitchen</b><span class="muted small">${k.kots.length} KOT${k.kots.length === 1 ? '' : 's'} · refreshes by itself</span>${k.take ? '<button type="button" class="btn soft" id="ktake">Take from store</button>' : ''}${can.stock ? '<button type="button" class="btn soft" id="kstock">Stock &amp; availability</button>' : ''}</div>
    ${k.low?.length ? `<div class="cn-low" role="status">${I('alert', 15)} <b>Running low in the store:</b> ${k.low.map(i => `<span class="cn-lowi ${i.out ? 'out' : ''}">${esc(i.name)} · ${fq(i.qty)} ${esc(i.unit)}${i.out ? ' · out' : ''}</span>`).join('')}</div>` : ''}
    <div class="cn-kots">${k.kots.map(kot).join('') || '<div class="card empty" style="grid-column:1/-1"><span class="et">No KOTs right now</span><span>Paid orders appear here as soon as the counter confirms the payment.</span></div>'}</div>
    <details class="card cn-done" ${kept.openDone ? 'open' : ''}><summary><b>Done in the last 2 hours</b> · ${k.done.length}</summary>${k.done.map(o => `<div class="cn-item"><span><span class="cn-tk sm s-${o.status}">${o.token}</span> ${o.items.map(i => `${i.qty}× ${esc(i.name)}`).join(', ')}</span><span class="muted small">${esc(o.status_text)}</span></div>`).join('') || '<p class="muted small">Nothing yet.</p>'}</details>`;
  main.querySelectorAll('.cn-done').forEach(
    x =>
      (x.ontoggle = () => {
        kept.openDone = x.open;
      }),
  );
  wire();
  const ks = document.getElementById('kstock');
  if (ks) ks.onclick = () => stockDialog(draw);
  main.querySelectorAll('[data-k]').forEach(
    b =>
      (b.onclick = async () => {
        b.disabled = true;
        try {
          await api(b.dataset.k === 'start' ? `/canteen/kitchen/${b.dataset.id}/start` : `/canteen/orders/${b.dataset.id}/ready`, { method: 'POST' });
          toast(b.dataset.k === 'start' ? 'Cooking' : 'Marked ready');
        } catch (e) {
          toast(e.message);
        }
        draw();
      }),
  );
  main.querySelectorAll('[data-print]').forEach(
    b =>
      (b.onclick = () =>
        sendPrint(
          'kot',
          k.kots.find(x => x.id === b.dataset.print),
          k.name,
          k.print,
          true,
        )),
  );
  main.querySelectorAll('[data-reslip]').forEach(
    b =>
      (b.onclick = async () => {
        b.disabled = true;
        try {
          const r = await api(`/canteen/orders/${b.dataset.reslip}/kot`, { method: 'POST' });
          toast(`Sent again to ${r.slips} section printer${r.slips === 1 ? '' : 's'}`);
        } catch (e) {
          toast(e.message);
        }
        draw();
      }),
  );
  const kt = document.getElementById('ktake');
  if (kt)
    kt.onclick = () => {
      if (!k.take.length) return toast('The inventory has no stock items yet');
      const dd = dlg(
        `<h3>Take from store</h3><p class="muted small">What the kitchen takes out of the store (oil, gas, vegetables…). The inventory goes down at once and keeps who took it.</p>
      <label>Stock item</label><select name="inv" required><option value="">Pick an item…</option>${k.take.map(i => `<option value="${i.id}">${esc(i.name)} · ${fq(i.qty)} ${esc(i.unit)} in stock</option>`).join('')}</select>
      <div class="cn-warn" id="ktrec" hidden>${I('alert', 14)} Orders already take this item out by their recipe. Take it out here only for what the recipes don't cover, or it is counted twice.</div>
      <label>How much <span class="muted small" id="ktunit"></span></label><input name="qty" inputmode="decimal" required autocomplete="off"><label>Note <span class="muted small">(optional)</span></label><input name="note" maxlength="150" placeholder="e.g. for the lunch curry">`,
        async f => {
          const it = k.take.find(i => i.id === f.inv.value);
          if (!it) throw new Error('Pick a stock item');
          const q = Number(String(f.qty.value).replace(/,/g, ''));
          if (!(q > 0)) throw new Error('Enter how much (more than 0)');
          if (q > it.qty + 1e-9) throw new Error(`Only ${fq(it.qty)} ${it.unit} in stock. Ask the store to count it if that is wrong.`);
          await api(`/canteen/inventory/${it.id}/move`, {
            method: 'POST',
            body: { kind: 'use', qty: q, note: 'Kitchen' + (f.note.value.trim() ? ': ' + f.note.value.trim() : '') },
          });
          toast(`Took ${fq(q)} ${it.unit} ${it.name}`);
          draw();
        },
        'Take out',
      );
      dd.querySelector('[name=inv]').onchange = e => {
        const it = k.take.find(i => i.id === e.target.value);
        dd.querySelector('#ktrec').hidden = !it?.recipe;
        dd.querySelector('#ktunit').textContent = it ? `(${it.unit})` : '';
      };
    };
  every(8000, () => !document.querySelector('dialog') && draw(), hash);
}
