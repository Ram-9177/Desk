import { every, hoursText, rupees } from '../core.js';
import { sendPrint } from '../print.js';
import { kept } from '../staff.js';

export async function orders(pg) {
  const { I, api, can, dlg, draw, esc, hash, head, main, toast, upiCheck, wire } = pg;
  const d = await api('/canteen/orders'),
    by = s => d.orders.filter(o => s.includes(o.status));
  const rej = (o, t) => (can.reject ? `<button class="btn danger" data-a="rejected" data-id="${o.id}">${t}</button>` : '');
  const card =
    o => `<div class="card cn-oc s-${o.status}" data-tk="${o.token_no}"><div class="cn-oh"><span class="cn-tk s-${o.status}">${o.token}</span><div><b>${esc(o.name)}</b>${o.earlier ? ` <span class="cn-so">from ${esc(o.day)}</span>` : ''}<div class="muted small">${new Date(o.created_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })}${o.phone ? ' · ' + esc(o.phone) : ''}</div></div><b class="cn-amt">${o.total}</b></div>
    <div class="cn-sum"><span><small>Order</small><b>${o.token}</b></span><span><small>Amount</small><b>${o.total}</b></span>${o.pay_status === 'paid' && o.check_code ? `<span><small>Check</small><b class="mono">${o.check_code}</b></span>` : ''}<span><small>${o.pay_mode === 'upi' ? 'UTR' : 'Payment'}</small><b class="mono">${o.pay_mode === 'upi' ? (o.upi_ref ? esc(o.upi_ref) : '—') : 'Cash'}</b></span></div>
    ${o.has_booked && o.status === 'placed' ? `<div class="cn-warn">${I('alert', 14)} Has out-of-stock items: confirm you can make them before sending to the kitchen.</div>` : ''}
    <div class="cn-badges">${o.channel === 'counter' ? '<span class="cn-b ctr">Counter</span>' : ''}<span class="cn-b ${o.pay_status}">${o.pay_mode === 'upi' ? 'UPI' : 'Cash'} · ${o.pay_status === 'paid' ? 'paid' : o.pay_status === 'claimed' ? `ref ${esc(o.upi_ref)}` : 'not paid yet'}</span>${o.fulfil === 'delivery' ? `<span class="cn-b del">${I('pin', 12)} ${esc(o.deliver_to)}</span>` : '<span class="cn-b">Pickup</span>'}</div>
    <table class="cn-itab"><thead><tr><th>Item</th><th>Qty</th><th>Amount</th></tr></thead><tbody>${o.items.map(i => `<tr><td>${esc(i.name)}${i.booked ? ' <span class="cn-oos">out of stock</span>' : ''}</td><td>${i.qty}</td><td>${rupees(i.qty * i.price_paise)}</td></tr>`).join('')}
      ${o.delivery_fee_paise ? `<tr><td>Delivery</td><td></td><td>${rupees(o.delivery_fee_paise)}</td></tr>` : ''}</tbody><tfoot><tr><td>Total</td><td>${o.items.reduce((n, i) => n + i.qty, 0)}</td><td>${o.total}</td></tr></tfoot></table>${o.kot_started_at && o.status === 'accepted' ? '<div class="cn-b paid" style="margin-top:6px;display:inline-flex">Kitchen is cooking</div>' : ''}${o.status === 'accepted' && o.accepted_at && (Date.now() - Date.parse(o.accepted_at)) / 6e4 > (d.sla?.prep || 15) ? `<div class="cn-b unpaid" style="margin-top:6px;display:inline-flex">Past the ${d.sla?.prep || 15}-min kitchen target</div>` : ''}${o.status === 'out' && o.out_at && (Date.now() - Date.parse(o.out_at)) / 6e4 > (d.sla?.delivery || 20) ? `<div class="cn-b unpaid" style="margin-top:6px;display:inline-flex">Past the ${d.sla?.delivery || 20}-min delivery target</div>` : ''}${o.note ? `<div class="cn-note">${I('pencil', 13)} ${esc(o.note)}</div>` : ''}
    ${o.status === 'rejected' ? `<div class="muted small">Rejected: ${esc(o.reject_reason)}</div>` : ''}
    ${can.print_bill && o.pay_status === 'paid' && !['rejected', 'cancelled'].includes(o.status) ? `<p class="cn-prow"><button class="btn" data-bill="${o.id}">${I('file', 15)} ${o.bill_prints ? 'Reprint bill' : 'Print bill'}</button><button class="btn" data-kotp="${o.id}">KOT</button></p>` : ''}
    ${o.status === 'placed' && o.pay_status === 'claimed' ? `<div class="cn-warn" style="display:block">${I('alert', 14)} The student says they paid by UPI: UTR <b class="mono">${esc(o.upi_ref)}</b>. Check the canteen's UPI app before you approve.</div>` : ''}
    <div class="fact">${
      o.status === 'placed'
        ? (can.pay
            ? // an online order is paid by UPI (one placed as cash before that rule can still be closed as cash); the counter takes both
              (o.channel === 'counter' || o.pay_mode === 'cash' ? ['cash', ...(d.upi || o.pay_mode === 'upi' ? ['upi'] : [])] : ['upi'])
                .sort((x, y) => (y === o.pay_mode) - (x === o.pay_mode))
                .map(
                  (pm, k) =>
                    `<button class="btn ${k ? '' : 'primary'}" data-a="accepted" data-pm="${pm}" data-id="${o.id}" data-ref="${esc(o.upi_ref || '')}" data-amt="${o.total}" data-paise="${o.total_paise}" data-booked="${o.has_booked ? 1 : ''}">${I('check', 16)} ${pm === 'cash' ? 'Cash received' : o.pay_status === 'claimed' ? 'UPI checked' : 'UPI received'} · to kitchen</button>`,
                )
                .join('')
            : '') + rej(o, 'Reject')
        : o.status === 'accepted'
          ? (can.ready
              ? `<button class="btn primary" data-a="ready" data-id="${o.id}">${I('bell', 16)} ${o.fulfil === 'delivery' ? 'Packed' : 'Mark ready'}</button>`
              : '') + rej(o, 'Reject')
          : o.status === 'ready'
            ? (!can.handover
                ? ''
                : o.fulfil === 'delivery'
                  ? `<button class="btn primary" data-a="out" data-id="${o.id}">${I('send', 16)} Out for delivery</button>`
                  : `<button class="btn primary" data-a="collected" data-id="${o.id}">${I('ccheck', 16)} Collected</button>`) + rej(o, 'Not collected')
            : o.status === 'out'
              ? (can.handover ? `<button class="btn primary" data-a="collected" data-id="${o.id}">${I('ccheck', 16)} Delivered</button>` : '') +
                rej(o, 'Not delivered')
              : ''
    }</div></div>`;
  // the board shows small cards (token, name, amount, time and a few signs); a tap opens the whole order with its buttons
  const late = o =>
    (o.status === 'accepted' && o.accepted_at && (Date.now() - Date.parse(o.accepted_at)) / 6e4 > (d.sla?.prep || 15)) ||
    (o.status === 'out' && o.out_at && (Date.now() - Date.parse(o.out_at)) / 6e4 > (d.sla?.delivery || 20));
  const mini =
    o => `<button type="button" class="card cn-om s-${o.status} ${late(o) ? 'late' : ''}" data-open="${o.id}" data-tk="${o.token_no}" aria-haspopup="dialog" aria-label="Order ${o.token}, ${esc(o.name)}, ${o.total}: open">
    <span class="cn-tk s-${o.status}">${o.token}</span><span class="cn-omn"><b>${esc(o.name)}</b><small>${new Date(o.created_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })}${o.earlier ? ' · ' + esc(new Date(o.day + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })) : ''} · ${o.items.reduce((n, i) => n + i.qty, 0)} item${o.items.reduce((n, i) => n + i.qty, 0) === 1 ? '' : 's'}</small></span><b class="cn-amt">${o.total}</b>
    <span class="cn-omb"><span class="cn-b ${o.pay_status}">${o.pay_mode === 'upi' ? 'UPI' : 'Cash'} · ${o.pay_status === 'paid' ? 'paid' : o.pay_status === 'claimed' ? 'check UTR' : 'not paid'}</span>${o.fulfil === 'delivery' ? `<span class="cn-b del">${I('pin', 11)} Delivery</span>` : ''}${o.channel === 'counter' ? '<span class="cn-b ctr">Counter</span>' : ''}${o.kot_started_at && o.status === 'accepted' ? '<span class="cn-b paid">Cooking</span>' : ''}${late(o) ? '<span class="cn-b unpaid">Late</span>' : ''}${o.has_booked && o.status === 'placed' ? `<span class="cn-b unpaid">${I('alert', 11)} Out of stock</span>` : ''}${o.note ? `<span class="cn-b" title="${esc(o.note)}">${I('pencil', 11)} Note</span>` : ''}</span></button>`;
  const col = (t, list, empty) =>
    `<section class="cn-col"><h3>${t} <span class="cnt">${list.length}</span></h3>${list.map(mini).join('') || `<p class="muted small">${empty}</p>`}</section>`;
  const done = by(['collected', 'rejected', 'cancelled']),
    pend = by(['placed', 'accepted', 'ready', 'out']).length;
  main.innerHTML = `${head()}<div class="card cn-openbar ${d.open ? 'on' : ''}"><div class="cn-ob"><div class="cn-obh"><span class="cn-obi">${I(d.open ? 'ccheck' : 'clock', 18)}</span><span class="cn-obt"><b class="cn-obn">${esc(d.name)}</b><span class="cn-obs">${d.open ? 'Open today' : 'Closed'}</span></span></div><div class="muted small">${d.open && d.state && !d.state.accepting ? 'Opened, but outside the canteen timings: students can order once the timings allow. ' : ''}${d.state?.hours ? hoursText(d.state.hours) + ' · ' : ''}${d.open ? 'Students can order now. Mark items sold out with the Stock button.' : 'Open the canteen to start taking orders. Sold-out marks reset each new day.'}</div>${d.today_check ? `<div class="cn-todayck" style="--ck:${d.today_check.hex}"><i aria-hidden="true"></i><span>Today's receipt colour</span><b>${esc(d.today_check.color)}</b></div>` : ''}</div>
    <input id="cnfind" class="cn-find" inputmode="numeric" placeholder="Find token, e.g. 47" aria-label="Find token">${can.openclose ? `<button class="btn ${d.open ? '' : 'primary'}" id="cnopen">${d.open ? 'Close for today' : 'Open canteen for the day'}</button>` : ''}</div>
    <div class="cn-board">${col('Waiting for payment', by(['placed']).reverse(), 'Nobody waiting to pay')}${col('In the kitchen', by(['accepted']).reverse(), 'Nothing being prepared')}${col('Ready', by(['ready']).reverse(), 'Nothing waiting')}${col('Out for delivery', by(['out']).reverse(), 'No deliveries on the way')}</div>
    <details class="card cn-done" ${kept.openDone ? 'open' : ''}><summary><b>Done today</b> · ${done.length} (${by(['collected']).length} collected)</summary>${done.map(o => `<div class="cn-item"><span><span class="cn-tk sm s-${o.status}">${o.token}</span> ${esc(o.name)} · ${o.items.map(i => `${i.qty}× ${esc(i.name)}`).join(', ')}</span><span class="muted small">${o.status === 'rejected' ? (['paid', 'claimed'].includes(o.pay_status) ? 'Rejected · refund ' + o.total : 'Rejected') : o.status === 'cancelled' ? esc(o.reject_reason || 'Cancelled by student') : o.total + (o.fulfil === 'delivery' ? ' · delivered' : '')}</span></div>`).join('') || '<p class="muted small">Nothing yet.</p>'}</details>`;
  wire();
  const cno = document.getElementById('cnopen');
  if (cno)
    cno.onclick = async () => {
      try {
        if (
          d.open &&
          !confirm(
            `Close the canteen? Students can no longer place orders.${pend ? ` ${pend} order${pend === 1 ? ' is' : 's are'} still in progress: you can still finish ${pend === 1 ? 'it' : 'them'}.` : ''}`,
          )
        )
          return;
        await api(d.open ? '/canteen/close' : '/canteen/open', { method: 'POST' });
        toast(d.open ? 'Canteen closed' : 'Canteen open for today');
      } catch (e) {
        toast(e.message);
      }
      draw();
    };
  const fi = document.getElementById('cnfind');
  fi.value = kept.S_find;
  fi.oninput = () => {
    kept.S_find = fi.value.replace(/\D/g, '');
    filt();
  };
  const filt = () =>
    main.querySelectorAll('.cn-om').forEach(c => {
      c.hidden = !!kept.S_find && +c.dataset.tk !== +kept.S_find;
    });
  filt();
  main.querySelectorAll('.cn-done').forEach(
    x =>
      (x.ontoggle = () => {
        kept.openDone = x.open;
      }),
  );
  const find = id => d.orders.find(x => x.id === id);
  pg.prNow = d.print;
  pg.nameNow = d.name;
  const openOrder = id => {
    const o = find(id);
    if (!o) return;
    document.querySelector('dialog.cn-odlg')?.close();
    const pd = document.createElement('dialog');
    pd.className = 'cn-odlg';
    pd.setAttribute('aria-label', `Order ${o.token}`);
    pd.innerHTML = `<button type="button" class="iconbtn cn-odx" aria-label="Close">${I('x', 18)}</button>${card(o)}`;
    document.body.append(pd);
    pd.showModal();
    pd.querySelector('.cn-odx').onclick = () => pd.close();
    pd.onclick = e => {
      if (e.target === pd) pd.close();
    }; // a tap outside closes it
    pd.onclose = () => {
      pd.remove();
      if (pd.dataset.changed) draw();
    };
    wireOrder(pd);
  };
  main.querySelectorAll('[data-open]').forEach(b => (b.onclick = () => openOrder(b.dataset.open)));
  const wireOrder = root => {
    root.querySelectorAll('[data-bill]').forEach(
      b =>
        (b.onclick = async () => {
          await sendPrint('bill', find(b.dataset.bill), d.name, d.print, true);
          root.dataset.changed = '1';
        }),
    );
    // with section printers on, KOT means the order's section slips through the print helper (never a full KOT on this screen)
    root.querySelectorAll('[data-kotp]').forEach(
      b =>
        (b.onclick = async () => {
          if (!d.print.sections) return sendPrint('kot', find(b.dataset.kotp), d.name, d.print, true);
          b.disabled = true;
          try {
            const r = await api(`/canteen/orders/${b.dataset.kotp}/kot`, { method: 'POST' });
            toast(`KOT sent to ${r.slips} section printer${r.slips === 1 ? '' : 's'}`);
          } catch (e) {
            toast(e.message);
          }
          b.disabled = false;
        }),
    );
    root.querySelectorAll('[data-a]').forEach(
      b =>
        (b.onclick = async () => {
          const go = async body => {
            const r = await api(`/canteen/orders/${b.dataset.id}/${b.dataset.a}`, { method: 'POST', body });
            root.dataset.changed = '1';
            if (root.close) root.close();
            else draw();
            return r;
          };
          if (
            b.dataset.a === 'accepted' &&
            b.dataset.booked &&
            !confirm('This order has out-of-stock items. Can the kitchen make them? If not, press Cancel and reject the order.')
          )
            return;
          let body = {};
          if (b.dataset.a === 'accepted' && b.dataset.pm === 'upi') {
            const ok = await upiCheck(+b.dataset.paise, d.upi?.id || '', b.dataset.ref, b.dataset.id);
            if (!ok) return;
            body = { pay_mode: 'upi', upi_ref: ok.ref };
          } else if (b.dataset.a === 'accepted') {
            if (!confirm(`Did you receive ${b.dataset.amt} in cash? The order goes to the kitchen.`)) return;
            body = { pay_mode: 'cash' };
          }
          if (b.dataset.a !== 'rejected') {
            b.disabled = true;
            try {
              const r = await go(body);
              if (b.dataset.a === 'accepted') {
                if (d.print.auto_bill && can.print_bill) await sendPrint('bill', r, d.name, d.print);
                if (d.print.kot_to !== 'none' && (can.print_bill || can.kitchen)) await sendPrint('kot', r, d.name, d.print);
              }
            } catch (e) {
              toast(e.message);
              draw();
            }
            return;
          }
          const reasons = ['Payment not received', 'Item sold out', 'Canteen closing', 'Too many orders right now', 'Not collected', 'Could not deliver'];
          const dd = dlg(
            `<h3>Reject order</h3><p class="muted small">The student sees this reason and gets an email.</p><div class="cn-chips">${reasons.map(r => `<button type="button" class="tab" data-r="${esc(r)}">${esc(r)}</button>`).join('')}</div>
      <label>Reason</label><textarea name="reason" required minlength="3" maxlength="200"></textarea>`,
            async f => {
              await go({ reason: f.reason.value });
              toast('Order rejected');
            },
          );
          dd.querySelectorAll('[data-r]').forEach(
            x =>
              (x.onclick = () => {
                dd.querySelector('[name=reason]').value = x.dataset.r;
              }),
          );
        }),
    );
  };
  // a token typed in Find opens that order when it is the only one left
  fi.onkeydown = e => {
    if (e.key !== 'Enter') return;
    const hit = [...main.querySelectorAll('.cn-om')].filter(c => !c.hidden);
    if (hit.length === 1) openOrder(hit[0].dataset.open);
  };
  every(10000, () => !document.querySelector('dialog') && document.activeElement?.id !== 'cnfind' && draw(), hash);
}
