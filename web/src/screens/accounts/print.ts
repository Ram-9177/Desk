import type { Voucher } from './types';

/**
 * The voucher as the old app printed it on the office's paper (148 mm wide, A5): the college's name and logo, the type
 * banner and the date, the lines Credit / Debit A/c, Received from / Paid to, Rupees, Towards (three lines), Block, the
 * amount box, Checked by and the receiver's signature. Ported from stmarys-accounts' buildPrint().
 */
const COLLEGES: Record<string, { name: string; sub: string; logo: string }> = {
  SMGG: {
    name: "ST. MARY'S GROUP OF INSTITUTIONS GUNTUR",
    sub: "( Formerly St. Mary Engineering College, St. Mary's PG Centre, St. Mary's College of Pharmacy)<br>(Joseph Sriharsha &amp; Mary Indraja Educational Society)<br>CHEBROLU (Vill &amp; Mdl), Guntur Dist – 522 212",
    logo: import.meta.env.BASE_URL + 'logo_smgg.png',
  },
  SMWEC: {
    name: "ST. MARY'S WOMEN'S ENGINEERING COLLEGE",
    sub: '(Approved by AICTE, Permitted by Govt. of A.P. &amp; Affiliated to JNTU KAKINADA)<br>(Joseph Sriharsha &amp; Mary Indraja Educational Society)<br>BUDAMPADU VILLAGE, Guntur Rural, Guntur (Dt) - 522 017, A.P., INDIA',
    logo: import.meta.env.BASE_URL + 'logo_smwec.jpg',
  },
  SMHYD: {
    name: "ST. MARY'S ENGINEERING COLLEGE",
    sub: "(Approved by AICTE, Affiliated to JNTU HYDERABAD &amp; Accredited by NAAC with 'A' Grade)<br>(Joseph Sriharsha &amp; Mary Indraja Educational Society)<br>Deshmukhi (V), Near Ramoji Film City, Greater HYDERABAD – 508 284",
    logo: import.meta.env.BASE_URL + 'logo_smgg.png',
  },
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const dmy = (d: string) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');

export function voucherHtml(v: Voucher, campus: { name: string; code: string }): string {
  const c = COLLEGES[campus.code] ?? { name: esc(campus.name.toUpperCase()), sub: '', logo: import.meta.env.BASE_URL + 'logo_smgg.png' };
  const title = v.type === 'credit' ? 'CREDIT VOUCHER' : v.type === 'onaccount' ? 'ON ACCOUNT VOUCHER' : 'DEBIT VOUCHER';
  const L = 'font-family:Arial,sans-serif;font-size:9.5pt;font-weight:700;white-space:nowrap';
  const LINE = 'border-bottom:1.5px dotted #555;flex:1;min-height:16px;padding-left:4px;font-size:9pt;font-family:Arial,sans-serif;line-height:1.5';
  const row = (l: string, val: string) => `<div style="display:flex;align-items:flex-end;margin-bottom:5px"><span style="${L};min-width:90px;flex-shrink:0">${l}</span><span style="${LINE}">${esc(val)}</span></div>`;
  const towards = (val: string) => {
    const lines = ['', '', ''];
    let i = 0;
    for (const w of val.split(' ')) {
      if (i >= 3) break;
      const next = lines[i] ? lines[i] + ' ' + w : w;
      if (next.length <= 52 || !lines[i]) lines[i] = next;
      else if (++i < 3) lines[i] = w;
    }
    return `<div style="display:flex;align-items:flex-start;margin-bottom:5px"><span style="${L};min-width:90px;flex-shrink:0;padding-top:2px">Towards</span><div style="flex:1;display:flex;flex-direction:column;gap:4px">${lines.map((x) => `<div style="${LINE}">${x ? esc(x) : '&nbsp;'}</div>`).join('')}</div></div>`;
  };
  let fields = '';
  if (v.type === 'credit') fields += row('Credit A/c', v.ac_name + (v.head ? ' — ' + v.head : '')) + row('Received from', v.received_from);
  else fields += row(v.type === 'onaccount' ? 'On Account' : 'Debit A/c', v.type === 'onaccount' ? '' : v.head) + row('Paid to', v.paid_to);
  fields += row('Rupees', v.amt_words) + towards(v.towards) + row('Block', v.block);
  if (v.type === 'onaccount') fields += row('Status', (v.reversal_date ? 'CLEAR — ' + dmy(v.reversal_date) : 'PENDING') + (v.recipient_phone ? ' / Ph: ' + v.recipient_phone : ''));
  if (v.remarks) fields += row('Remarks', v.remarks);
  const sign = v.type === 'credit' ? 'Deposited by' : 'Signature of the Receiver';
  return `<div style="width:148mm;background:#fff;color:#111;border:2px solid #111;font-family:Arial,sans-serif;box-sizing:border-box">
  <div style="display:flex;border-bottom:2px solid #111"><div style="width:52px;flex-shrink:0;display:flex;align-items:center;justify-content:center;padding:3px"><img src="${c.logo}" width="46" height="46" style="object-fit:contain" alt=""></div>
  <div style="flex:1;padding:3px 6px;display:flex;flex-direction:column;align-items:center;text-align:center"><div style="font-size:12pt;font-weight:900;line-height:1.2;font-family:Arial Black,Arial,sans-serif">${c.name}</div><div style="font-size:6.5pt;line-height:1.5">${c.sub}</div></div></div>
  <div style="display:flex;border-bottom:1px solid #888"><div style="flex:1;background:#2b2b2b;color:#fff;font-size:13.5pt;font-weight:900;letter-spacing:3px;text-align:center;padding:4px 6px;font-family:Arial Black,Arial,sans-serif">${title}</div>
  <div style="width:200px;flex-shrink:0;display:flex;align-items:center;padding:4px 8px;border-left:2px solid #111"><span style="font-size:10pt;font-weight:700;margin-right:8px">Date :</span><span style="font-size:10pt;border-bottom:1.5px dotted #555;flex:1;text-align:center">${dmy(v.date)}</span></div></div>
  <div style="padding:7px 8px 3px">${fields}</div>
  <div style="display:grid;grid-template-columns:1fr 1fr 1fr;border-top:2px solid #111">
   <div style="padding:5px 8px;display:flex;flex-direction:column;justify-content:flex-end;min-height:55px"><div style="font-size:8.5pt;font-weight:700;border-top:1px solid #444;padding-top:3px;margin-top:32px">Checked by${v.checked_by ? ' : ' + esc(v.checked_by) : ''}</div></div>
   <div style="padding:6px 8px;min-height:55px"><div style="display:flex;align-items:center;gap:6px;margin-top:4px"><span style="font-size:12.5pt;font-weight:900;letter-spacing:2px;font-family:Arial Black,Arial,sans-serif">RS.</span><div style="border:2px solid #111;flex:1;min-height:34px;display:flex;align-items:center;justify-content:center;font-size:11pt;font-weight:900">${Math.round(v.amount)}</div></div></div>
   <div style="padding:5px 8px;display:flex;flex-direction:column;justify-content:flex-end;min-height:55px"><div style="font-size:8.5pt;font-weight:700;border-top:1px solid #444;padding-top:3px;margin-top:32px">${sign}</div></div></div>
  <div style="border-top:1px solid #aaa;padding:2px 8px;font-size:7.5pt;color:#444;display:flex;justify-content:space-between"><span>${esc(v.voucher_no)}</span><span>Mode: ${esc(v.mode)}${v.cheque ? ' | Ref: ' + esc(v.cheque) : ''}</span></div></div>`;
}

/** Prints one voucher: only the voucher is on the page while the browser prints. */
export function printVoucher(v: Voucher, campus: { name: string; code: string }) {
  let box = document.getElementById('voucher-print');
  if (!box) {
    box = document.createElement('div');
    box.id = 'voucher-print';
    document.body.append(box);
  }
  box.innerHTML = voucherHtml(v, campus);
  document.body.classList.add('printing');
  const done = () => {
    document.body.classList.remove('printing');
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  window.print();
}
