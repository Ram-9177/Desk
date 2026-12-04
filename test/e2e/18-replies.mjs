// End-to-end tests, part of test/e2e.mjs (run with npm test): replies.
import { T, api, check, fails, ok, q, sec } from './core.mjs';

export async function steps() {
  sec('Replies: tidied on this server, previewed, polite template');
  {
    const tk = (
      await q(
        "SELECT t.id, t.ticket_no, t.tenant_id FROM tickets t JOIN services s ON s.id=t.service_id WHERE s.code='ELEC' AND t.status IN ('open','in_progress') ORDER BY t.created_at LIMIT 1",
      )
    )[0];
    const pv = (
      await api(`/tickets/${tk.id}/preview`, {
        token: T.pavan,
        method: 'POST',
        body: { to: 'note', note: 'tubelight choke is damged we orderd new one wil fix by tommorow plz wait' },
      })
    ).data;
    check(
      'the note is tidied: spelling, short-forms, capitals and a full stop',
      pv.text === 'Tube light choke is damaged we ordered new one will fix by tomorrow please wait.',
      pv.text,
    );
    check(
      '…with the list of fixes and the original kept',
      pv.changes.some(c => c.from === 'damged' && c.to === 'damaged') && pv.original.startsWith('tubelight'),
    );
    check(
      'the preview is the real email: Hi name, the note, Thank you and the provider’s name',
      /Hi /.test(pv.html) &&
        pv.html.includes('Tube light choke is damaged') &&
        /Thank you,/.test(pv.html) &&
        pv.html.includes('Pavan Provider') &&
        /ONE DESK/.test(pv.html),
    );
    const keep = (
      await api(`/tickets/${tk.id}/preview`, {
        token: T.pavan,
        method: 'POST',
        body: { to: 'note', note: 'Mail sent to Abc.Xyz@college.edu.in, see https://erp.example.com/fee?id=7' },
      })
    ).data;
    check(
      'emails and links are left exactly as typed',
      keep.text.includes('Abc.Xyz@college.edu.in') && keep.text.includes('https://erp.example.com/fee?id=7'),
      keep.text,
    );
    const nm = (
      await api(`/tickets/${tk.id}/preview`, {
        token: T.pavan,
        method: 'POST',
        body: {
          to: 'note',
          note: 'devi madam and suresh garu will visit r block tommorow. rani, priya, anil reddy and sita informed, contact HR or IT dept. 40 wat bulb fixd in room r 12',
        },
      })
    ).data;
    check(
      'names, places and abbreviations are never “corrected” (Devi, Rani, Priya, Reddy, R block, HR)',
      nm.text ===
        'Devi madam and suresh garu will visit R block tomorrow. Rani, priya, anil reddy and sita informed, contact HR or IT dept. 40 wat bulb fixed in room R 12.',
      nm.text,
    );
    const ac = (
      await api(`/tickets/${tk.id}/preview`, {
        token: T.pavan,
        method: 'POST',
        body: { to: 'note', note: 'wifi router in pg hostel wing c replaced, pls check ur id. WATER PROBLEM IN BLOCK A SOLVED' },
      })
    ).data;
    check(
      'campus abbreviations and block letters shown the usual way',
      ac.text === 'Wi-Fi router in PG hostel wing C replaced, please check your ID. WATER PROBLEM IN BLOCK A SOLVED.',
      ac.text,
    );
    await ok('a note sent without the preview is still tidied for the requester', `/tickets/${tk.id}/notes`, {
      token: T.pavan,
      method: 'POST',
      body: { body: 'we r checking the mcb now' },
    });
    const ev1 = (await q("SELECT body, meta FROM ticket_events WHERE ticket_id=? AND event_type='note' ORDER BY id DESC LIMIT 1", tk.id))[0];
    check(
      '…stored clean, the provider’s original kept for staff only',
      ev1.body === 'We are checking the MCB now.' && JSON.parse(ev1.meta).original === 'we r checking the mcb now',
      JSON.stringify(ev1),
    );
    await ok('a note approved in the preview is sent exactly as approved', `/tickets/${tk.id}/notes`, {
      token: T.pavan,
      method: 'POST',
      body: { body: 'ok sir, done', approved: true },
    });
    check(
      '…as approved',
      (await q("SELECT body FROM ticket_events WHERE ticket_id=? AND event_type='note' ORDER BY id DESC LIMIT 1", tk.id))[0].body === 'ok sir, done',
    );
    const slug = (await q('SELECT slug FROM tenants WHERE id=?', tk.tenant_id))[0].slug,
      pub = (await api(`/public/${slug}/tickets/${tk.ticket_no}`)).data;
    check(
      'the requester’s ticket page shows only the tidied text, never the original',
      JSON.stringify(pub).includes('We are checking the MCB now.') && !JSON.stringify(pub).includes('we r checking'),
    );
    const mail = (await q("SELECT body FROM notifications WHERE ticket_id=? AND template_key='note' ORDER BY created_at DESC LIMIT 2", tk.id))
      .map(x => x.body)
      .join('\n');
    check(
      'the email: Hi, the note, Thank you and the provider’s name and team',
      mail.includes('We are checking the MCB now.') && /Thank you,\n\*\*Pavan Provider\*\* · Electrical team/.test(mail),
      mail.slice(0, 300),
    );
    const ph = (await api('/reply-phrases?service=' + (await q("SELECT id FROM services WHERE code='ELEC' LIMIT 1"))[0].id, { token: T.pavan })).data;
    check(
      'ready-made sentences for every step',
      ['in_progress', 'hold', 'open', 'closed', 'rejected', 'note'].every(k => ph.phrases[k].length >= 3),
    );
    await fails('a provider can’t change them', '/reply-phrases', { token: T.pavan, method: 'PUT', body: { phrases: { closed: ['x'] } } }, 403);
    const elec = (await q("SELECT id FROM services WHERE code='ELEC' LIMIT 1"))[0].id;
    await ok('admin sets Electrical’s own closing sentences (tidied on save)', '/reply-phrases', {
      token: T.asha,
      method: 'PUT',
      body: { scope: elec, phrases: { closed: ['fuse replaced, power is back', 'MCB reset done'] } },
    });
    const ph2 = (await api('/reply-phrases?service=' + elec, { token: T.pavan })).data;
    check(
      'the team sees its own list; other steps fall back to the campus list',
      ph2.phrases.closed[0] === 'Fuse replaced, power is back.' && ph2.phrases.hold.length >= 3,
      JSON.stringify(ph2.phrases.closed),
    );
    await ok('back to the campus list', '/reply-phrases', { token: T.asha, method: 'PUT', body: { scope: elec, reset: true } });
    const rq = (await q("SELECT html FROM notifications WHERE ticket_id=? AND template_key='note' ORDER BY created_at DESC LIMIT 1", tk.id))[0].html;
    const st = (await q("SELECT html FROM notifications WHERE template_key='new_ticket' ORDER BY created_at DESC LIMIT 1"))[0].html;
    check(
      'requester emails carry the brand: Learn · Live · Grow, the ONE strip and the welcome message',
      rq.includes('Learn · Live · Grow') && /Own<\/b>|>O<\/b>wn/.test(rq) && rq.includes('elevate your academic and learning experience'),
    );
    check(
      'staff emails carry only the header line',
      st.includes('Learn · Live · Grow') && !st.includes('elevate your academic') && !st.includes('navigate it to the right team'),
    );
    await ok('the super admin edits the welcome message', '/mail/config', {
      token: T.sa,
      method: 'PUT',
      body: { brand: { brand_welcome: 'Welcome to ONE DESK. Test line.' } },
    });
    await ok('another note', `/tickets/${tk.id}/notes`, { token: T.pavan, method: 'POST', body: { body: 'Checked again.', approved: true } });
    check(
      '…and the next email uses it',
      (await q("SELECT html FROM notifications WHERE ticket_id=? AND template_key='note' ORDER BY created_at DESC LIMIT 1", tk.id))[0].html.includes(
        'Test line.',
      ),
    );
    await ok('(back to the standard text)', '/mail/config', {
      token: T.sa,
      method: 'PUT',
      body: {
        brand: {
          brand_welcome:
            "Welcome to ONE DESK, St. Mary's own student service centre. We are always working to elevate your academic and learning experience, and to help every student grow into a life-ready professional.",
        },
      },
    });
  }
}
