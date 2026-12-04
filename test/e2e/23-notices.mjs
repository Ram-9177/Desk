// End-to-end tests, part of test/e2e.mjs (run with npm test): notices.
import fs from 'node:fs';
import path from 'node:path';
import jpeg from 'jpeg-js';
import { API, APP, PNG, T, UPLOADS, api, cameraJpeg, check, docxOf, fails, hides, jpgData, ok, q, run, sec, xlsxOf, zipOf } from './core.mjs';

export async function steps() {
  sec('Notice board: team notices, pop-up before raising, permissions');
  {
    const tid = (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id,
      elec = (await q("SELECT id FROM services WHERE code='ELEC' AND tenant_id=?", tid))[0].id;
    const other = (
      await q(
        "SELECT id FROM services WHERE tenant_id=? AND id<>? AND parent_id IS NULL AND id NOT IN (SELECT service_id FROM service_members WHERE user_id=(SELECT id FROM users WHERE email='pavan@example.com')) LIMIT 1",
        tid,
        elec,
      )
    )[0].id;
    const nt = await ok('a provider posts a notice for their own team', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { service_id: elec, title: 'power cut in block a til 4pm', body: 'Generator work. Power back by 4 pm.', important: true, status: 'published' },
    });
    await fails('…but not for another team', '/notices', { token: T.pavan, method: 'POST', body: { service_id: other, title: 'x', status: 'published' } }, 403);
    await fails(
      '…and not for the whole campus',
      '/notices',
      { token: T.pavan, method: 'POST', body: { service_id: '', title: 'x', status: 'published' } },
      403,
    );
    const camp = await ok('an admin posts one for the whole campus, for students', '/notices', {
      token: T.asha,
      method: 'POST',
      body: { title: 'Fee last date 30 Nov', body: 'Pay at the accounts office.', audience: 'student', status: 'published' },
    });
    const draft = await ok('a draft', '/notices', { token: T.pavan, method: 'POST', body: { service_id: elec, title: 'Draft notice', status: 'draft' } });
    const PDF = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');
    await ok('a PDF attached', `/notices/${nt.id}/files`, { token: T.pavan, method: 'POST', body: { name: 'schedule.pdf', data: PDF } });
    await fails(
      'not other kinds of files',
      `/notices/${nt.id}/files`,
      {
        token: T.pavan,
        method: 'POST',
        body: { name: 'run.exe', data: 'data:application/octet-stream;base64,' + Buffer.from('MZ' + 'x'.repeat(40)).toString('base64') },
      },
      400,
    );
    const board = (await api('/public/alpha/notices')).data;
    check(
      'the board: live notices only, the important one first',
      board[0].id === nt.id && board[0].important === true && board.some(x => x.id === camp.id),
      JSON.stringify(board.map(x => x.title)),
    );
    check(
      '…drafts never show; files can be opened',
      !board.some(x => x.id === draft.id) &&
        board.find(x => x.id === nt.id).files[0].name === 'schedule.pdf' &&
        (await fetch(API.replace('/api', '') + board.find(x => x.id === nt.id).files[0].url)).status === 200,
    );
    check(
      '“for Faculty” hides the students-only notice',
      !(await api('/public/alpha/notices?for=faculty')).data.some(x => x.id === camp.id) &&
        (await api('/public/alpha/notices?for=student')).data.some(x => x.id === camp.id),
    );
    const pop = (await api(`/public/alpha/notices/for/${elec}`)).data;
    // policies: a provider posts their team's standing rules (text + files); shown on the team's form, never on the board or in the pop-up
    const pol = await ok('a provider posts a policy for their own team', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: {
        kind: 'policy',
        service_id: elec,
        title: 'Electrical work request policy',
        body: 'Requests after 4 pm are done the next working day.',
        status: 'published',
        ends_at: '2020-01-01T00:00:00Z',
      },
    });
    await fails(
      '…not for another team',
      '/notices',
      { token: T.pavan, method: 'POST', body: { kind: 'policy', service_id: other, title: 'x', status: 'published' } },
      403,
    );
    for (const [nm] of [['rules.pdf'], ['photo.png']])
      await ok(`policy file: ${nm}`, `/notices/${pol.id}/files`, { token: T.pavan, method: 'POST', body: { name: nm, data: nm.endsWith('pdf') ? PDF : PNG } });
    const pols = (await api(`/public/alpha/policies/for/${elec}`)).data;
    check(
      "the team's form lists the policy with its files (no end date kept)",
      pols.length === 1 && pols[0].id === pol.id && pols[0].kind === 'policy' && pols[0].files.length === 2 && !pols[0].ends_at,
      JSON.stringify(pols),
    );
    check(
      'a policy is not a notice: not on the board, not in the pop-up',
      !(await api('/public/alpha/notices')).data.some(x => x.id === pol.id) &&
        !(await api(`/public/alpha/notices/for/${elec}`)).data.some(x => x.id === pol.id),
    );
    check('the policy page opens', (await api(`/public/alpha/notices/${pol.id}`)).data?.title === 'Electrical work request policy');
    await ok('withdraw the policy', `/notices/${pol.id}`, { token: T.pavan, method: 'PATCH', body: { end_now: true } });
    check('withdrawn: gone from the form', !(await api(`/public/alpha/policies/for/${elec}`)).data.length);
    check('raising for Electrical: its notice pops up (not the whole-campus one)', pop.length === 1 && pop[0].id === nt.id);
    await api('/public/alpha/notices/seen', { method: 'POST', body: { ids: [nt.id] } });
    await api('/public/alpha/notices/seen', { method: 'POST', body: { ids: [nt.id], outcome: 'answered' } });
    const tk = await api('/public/alpha/tickets', {
      method: 'POST',
      body: {
        service_id: elec,
        name: 'Nia',
        email: 'nia@notice.example.com',
        phone: '9000088881',
        requestor_type: 'student',
        identifier: 'S9',
        department: 'BPT',
        subject: 'Fan not working',
        form_data: { loc_block: 'Main block', loc_floor: '2nd floor', loc_room: 'Notice room 7', issue: 'Fan' },
        seen_notices: [nt.id],
      },
    });
    const tid2 = (await q('SELECT id FROM tickets WHERE ticket_no=? AND tenant_id=?', tk.data?.ticket_no, tid))[0]?.id;
    check(
      'a ticket raised after reading it says so (for the team only)',
      !!tid2 && (await q("SELECT is_internal FROM ticket_events WHERE ticket_id=? AND event_type='notice_seen'", tid2))[0]?.is_internal === 1,
      JSON.stringify(tk.error || ''),
    );
    // a provider shares the team's notice and a policy in a reply; the requester gets them in the email and on the ticket page
    const pol2 = await ok('a live policy to share', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { kind: 'policy', service_id: elec, title: 'Power work timings', body: 'Work in rooms is done 9 to 5.', status: 'published' },
    });
    const shr = await ok('the ticket lists what can be shared', `/tickets/${tid2}/shareable`, { token: T.pavan });
    check(
      "…the team's live notice and policy, and the campus notice",
      [nt.id, pol2.id, camp.id].every(x => shr.some(y => y.id === x)) && !shr.some(y => y.id === draft.id && 1) && !shr.some(y => y.id === pol.id),
      JSON.stringify(shr.map(x => x.title)),
    );
    await fails(
      'a notice of another team cannot be shared',
      `/tickets/${tid2}/notes`,
      { token: T.pavan, method: 'POST', body: { body: 'See this.', approved: true, shared: [draft.id] } },
      400,
    );
    await ok('reply with a note + notice + policy', `/tickets/${tid2}/notes`, {
      token: T.pavan,
      method: 'POST',
      body: { body: 'Hi, please see the notice and our policy. Thank you.', approved: true, shared: [nt.id, pol2.id] },
    });
    const nmail = (await q("SELECT text_body, html FROM notifications WHERE template_key='note' AND ticket_id=? ORDER BY created_at DESC LIMIT 1", tid2))[0];
    check(
      'the email has the note and "Please see" with both links',
      !!nmail &&
        /Please see/.test(nmail.html + nmail.text_body) &&
        (nmail.html + nmail.text_body).includes(`/notices/${pol2.id}`) &&
        (nmail.html + nmail.text_body).includes(`/notices/${nt.id}`),
      String(nmail?.text_body).slice(0, 300),
    );
    const pubT = (await api(`/public/alpha/tickets/${tk.data.ticket_no}?k=${tk.data.tracking_token}`)).data;
    check(
      "the requester's ticket page lists both, no staff-only details",
      pubT.events.some(e => e.shared?.length === 2 && e.shared.some(x => x.kind === 'policy' && x.title === 'Power work timings') && !('url' in e.shared[0])),
      JSON.stringify(pubT.events.map(e => e.shared)),
    );
    check(
      'each counts one share',
      (await q('SELECT shared FROM notices WHERE id IN (?, ?)', nt.id, pol2.id)).every(r => r.shared === 1),
    );
    await ok('an internal note ignores sharing', `/tickets/${tid2}/notes`, {
      token: T.pavan,
      method: 'POST',
      body: { body: 'internal', is_internal: true, shared: [nt.id] },
    });
    check('…no extra share counted', (await q('SELECT shared FROM notices WHERE id=?', nt.id))[0].shared === 1);
    const n1 = (await api('/notices/' + nt.id, { token: T.pavan })).data;
    check(
      'the team sees the counts: seen, found their answer, raised anyway',
      n1.views === 1 && n1.answered === 1 && n1.raised === 1,
      JSON.stringify([n1.views, n1.answered, n1.raised]),
    );
    check(
      'the title is tidied like a reply (no full stop added)',
      (await api('/notices/' + nt.id, { token: T.pavan })).data.title === 'Power cut in block a till 4pm',
      (await api('/notices/' + nt.id, { token: T.pavan })).data.title,
    );
    const wf = await ok('a Word file attached (named .zip: it is stored under what it really is)', `/notices/${nt.id}/files`, {
      token: T.pavan,
      method: 'POST',
      body: { name: 'circular.zip', data: docxOf() },
    });
    await ok('an Excel file attached', `/notices/${nt.id}/files`, { token: T.pavan, method: 'POST', body: { name: 'timetable.xlsx', data: xlsxOf() } });
    await fails('at most 3 files', `/notices/${nt.id}/files`, { token: T.pavan, method: 'POST', body: { name: 'more.pdf', data: PDF } }, 400, 'at most 3');
    const refused = async (name, data) => (await api(`/notices/${draft.id}/files`, { token: T.pavan, method: 'POST', body: { name, data } })).status === 400;
    check(
      'macro-enabled Office files are refused, whatever they are named and however the macro part is spelt',
      (await refused('macro.docm', docxOf([['word/vbaProject.bin', 'x']], 'application/vnd.ms-word.document.macroEnabled.main+xml'))) &&
        (await refused('plain-name.docx', docxOf([['word/VBAPROJECT.BIN', 'x']]))) &&
        (await refused('sheet.xlsx', xlsxOf([['xl/macrosheets/sheet1.xml', '<x/>']]))) &&
        (await refused('form.docx', docxOf([['word/activeX/activeX1.xml', '<x/>']]))),
    );
    check(
      '…so are templates, a zip with a program in it, a .jar, and a zip that only carries a Word-looking name',
      (await refused('t.dotx', docxOf([], 'application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml'))) &&
        (await refused('tools.docx', docxOf([['setup.exe', 'MZ']]))) &&
        (await refused(
          'app.jar',
          zipOf([
            ['META-INF/MANIFEST.MF', 'Manifest-Version: 1.0'],
            ['word/document.class', 'x'],
          ]),
        )) &&
        (await refused(
          'fake.docx',
          'data:application/octet-stream;base64,' +
            Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('x'.repeat(30) + 'word/document.xml' + 'y'.repeat(30))]).toString('base64'),
        )),
    );
    check(
      '…an empty file and a picture type browsers do not show get a clear reason',
      (
        await api(`/notices/${draft.id}/files`, { token: T.pavan, method: 'POST', body: { name: 'empty.pdf', data: 'data:application/pdf;base64,' } })
      ).error?.message.includes('empty') &&
        (
          await api(`/notices/${draft.id}/files`, {
            token: T.pavan,
            method: 'POST',
            body: { name: 'scan.tiff', data: 'data:image/tiff;base64,' + Buffer.from('II*\0' + 'x'.repeat(40), 'latin1').toString('base64') },
          })
        ).error?.message.includes('JPEG or PNG'),
    );
    const nf = (await api('/public/alpha/notices/' + nt.id)).data.files;
    check(
      'Word and Excel download with their own type and name',
      nf.length === 3 &&
        /wordprocessingml/.test(nf[1].type) &&
        nf[1].name === 'circular.docx' &&
        wf.name === 'circular.docx' &&
        /spreadsheetml/.test(nf[2].type) &&
        /attachment; filename="circular\.docx"/.test((await fetch(APP + nf[1].url)).headers.get('content-disposition') || ''),
      JSON.stringify(nf.map(f => f.name)),
    );
    const longName = await ok('a very long file name keeps its ending', `/notices/${draft.id}/files`, {
      token: T.pavan,
      method: 'POST',
      body: { name: 'x'.repeat(200) + '.pdf', data: PDF },
    });
    check('…cut to 120 characters, still .pdf', longName.name.length === 120 && longName.name.endsWith('.pdf'));
    check(
      'a draft’s file is not public; the team opens it signed in',
      (await fetch(`${APP}/api/notice-files/${longName.key}`)).status === 404 &&
        (await api(`/notices/${draft.id}/files/${longName.key}`, { token: T.pavan, raw: true })).status === 200 &&
        (await api(`/notices/${draft.id}/files/${longName.key}`, { raw: true })).status === 401,
    );
    await fails('removing a file that is not on the notice says so', `/notices/${draft.id}/files/${wf.key}`, { token: T.pavan, method: 'DELETE' }, 404);
    await ok('removing a file', `/notices/${draft.id}/files/${longName.key}`, { token: T.pavan, method: 'DELETE' });
    check(
      '…takes it off the disk too, and both steps are in the audit trail',
      !fs.existsSync(path.join(UPLOADS, longName.key)) &&
        (await q("SELECT count(*)::int n FROM audit_logs WHERE entity_id=? AND action IN ('notice.file_add','notice.file_remove')", draft.id))[0].n === 2,
    );
    const why = async (name, data) => (await api(`/notices/${draft.id}/files`, { token: T.pavan, method: 'POST', body: { name, data } })).error?.message || '';
    check(
      'a file with macros is told so; a file that is no Office file at all is told that, not “macros”',
      /macros are not accepted/.test(
        await why('macro.docm', docxOf([['word/vbaProject.bin', 'x']], 'application/vnd.ms-word.document.macroEnabled.main+xml')),
      ) &&
        /macros are not accepted/.test(await why('sheet.xlsx', xlsxOf([['xl/macrosheets/sheet1.xml', '<x/>']]))) &&
        /macros are not accepted/.test(
          await why(
            'old.doc',
            'data:application/msword;base64,' +
              Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.from('WordDocument_VBA_PROJECT', 'utf16le')]).toString(
                'base64',
              ),
          ),
        ) &&
        /none of these/.test(await why('tools.docx', docxOf([['setup.exe', 'MZ']]))) &&
        !/macros/.test(await why('tools.docx', docxOf([['setup.exe', 'MZ']]))),
    );
    const lbl = await ok(
      'a Word file with what Word itself adds (a sensitivity label, a custom ribbon, a signature, left-overs) is taken',
      `/notices/${draft.id}/files`,
      {
        token: T.pavan,
        method: 'POST',
        body: {
          name: 'labelled.docx',
          data: docxOf([
            ['docMetadata/LabelInfo.xml', '<x/>'],
            ['customUI/customUI14.xml', '<x/>'],
            ['userCustomization/customUI.xml', '<x/>'],
            ['package/services/digital-signature/origin.psdor', ''],
            ['[trash]/0001.dat', 'x'],
          ]),
        },
      },
    );
    await ok('(that file is removed again)', `/notices/${draft.id}/files/${lbl.key}`, { token: T.pavan, method: 'DELETE' });
    const nph = await ok('a camera photo on a notice', `/notices/${draft.id}/files`, {
      token: T.pavan,
      method: 'POST',
      body: { name: 'board.jpg', data: jpgData(cameraJpeg()) },
    });
    const nphB = fs.readFileSync(path.join(UPLOADS, nph.key));
    check(
      "…goes up without the place it was taken or the phone's details (a notice is public); the picture is the same",
      !hides(nphB) && Buffer.compare(jpeg.decode(nphB).data, jpeg.decode(cameraJpeg()).data) === 0 && nph.name === 'board.jpg',
    );
    await ok('(that photo is removed again)', `/notices/${draft.id}/files/${nph.key}`, { token: T.pavan, method: 'DELETE' });
    // several uploads arriving together must not pass the limit of 3
    const many = await ok('a notice for the upload race', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { service_id: elec, title: 'Upload race', status: 'draft' },
    });
    const race = await Promise.all(
      Array.from({ length: 6 }, (_, i) => api(`/notices/${many.id}/files`, { token: T.pavan, method: 'POST', body: { name: `f${i}.pdf`, data: PDF } })),
    );
    check(
      'six uploads at once: three are kept',
      race.filter(r => r.status === 200).length === 3 &&
        (await q('SELECT count(*)::int n FROM notice_files WHERE notice_id=?', many.id))[0].n === 3 &&
        fs.readdirSync(UPLOADS).filter(f => f.endsWith('.pdf')).length ===
          (
            await q(
              "SELECT (SELECT count(*) FROM notice_files WHERE storage_key LIKE '%.pdf') + (SELECT count(*) FROM attachments WHERE storage_key LIKE '%.pdf') AS n",
            )
          )[0].n,
      race.map(r => r.status).join(' '),
    );
    await ok('deleting that notice', '/notices/' + many.id, { token: T.pavan, method: 'DELETE' });
    check(
      '…removes its files from the disk',
      !(await q('SELECT 1 FROM notice_files WHERE notice_id=?', many.id)).length &&
        fs.readdirSync(UPLOADS).filter(f => f.endsWith('.pdf')).length ===
          (
            await q(
              "SELECT (SELECT count(*) FROM notice_files WHERE storage_key LIKE '%.pdf') + (SELECT count(*) FROM attachments WHERE storage_key LIKE '%.pdf') AS n",
            )
          )[0].n,
    );
    const newTeam = await ok('a new team is created', '/services', {
      token: T.sa,
      tenant: tid,
      method: 'POST',
      body: { code: 'NEWDEPT', name: 'New Department', form_schema: { form_type: 'general', fields: [] } },
    });
    check(
      '…and it is in the notice team list straight away (admin), not for a provider outside it',
      (await api('/notices', { token: T.asha })).data.teams.some(x => x.id === newTeam.id) &&
        !(await api('/notices', { token: T.pavan })).data.teams.some(x => x.id === newTeam.id),
    );
    const later = await ok('a notice scheduled for tomorrow', '/notices', {
      token: T.asha,
      method: 'POST',
      body: { service_id: newTeam.id, title: 'Opens tomorrow', starts_at: new Date(Date.now() + 864e5).toISOString(), status: 'published' },
    });
    check(
      'scheduled: listed for staff as scheduled, not yet on the board',
      (await api('/notices', { token: T.asha })).data.notices.find(x => x.id === later.id)?.state === 'scheduled' &&
        !(await api('/public/alpha/notices')).data.some(x => x.id === later.id),
    );
    await fails('Until must be after Show from', '/notices/' + later.id, { token: T.asha, method: 'PATCH', body: { ends_at: new Date().toISOString() } }, 400);
    await ok('end it now', '/notices/' + nt.id, { token: T.pavan, method: 'PATCH', body: { end_now: true } });
    check(
      'an ended notice leaves the board and the pop-up',
      !(await api('/public/alpha/notices')).data.some(x => x.id === nt.id) && !(await api(`/public/alpha/notices/for/${elec}`)).data.length,
    );
    check(
      'the list for a provider: only their teams',
      (await api('/notices', { token: T.pavan })).data.notices.every(x => x.service_id === elec) &&
        (await api('/notices', { token: T.asha })).data.notices.some(x => x.id === camp.id),
    );
    await fails('a provider can’t delete the campus notice', '/notices/' + camp.id, { token: T.pavan, method: 'DELETE' }, 404);
    await ok('the admin deletes it', '/notices/' + camp.id, { token: T.asha, method: 'DELETE' });
    check('deleted: gone for everyone', !(await api('/public/alpha/notices')).data.some(x => x.id === camp.id));
    check(
      'the file of an ended notice is no longer public either',
      (await fetch(APP + nf[0].url)).status === 404 && (await api(`/notices/${nt.id}/files/${wf.key}`, { token: T.pavan, raw: true })).status === 200,
    );
    // counters
    const cn = await ok('a notice for the counters', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { service_id: elec, title: 'Counter notice', status: 'published' },
    });
    const seen = body => api('/public/alpha/notices/seen', { method: 'POST', body }),
      cnt = async id => (await q('SELECT views, answered, raised FROM notices WHERE id=?', id))[0];
    await seen({ ids: [cn.id, cn.id, cn.id, cn.id] });
    await seen({ ids: [cn.id], outcome: 'answered' });
    await seen({ ids: [cn.id], outcome: 'answered' });
    await seen({ ids: [draft.id, 'not-an-id', nt.id] });
    check(
      'counters: a notice named four times in one go counts once, answers never pass views, drafts and ended notices are not counted',
      (await cnt(cn.id)).views === 1 && (await cnt(cn.id)).answered === 1 && (await cnt(draft.id)).views === 0 && (await cnt(nt.id)).views === 1,
      JSON.stringify([await cnt(cn.id), await cnt(draft.id), await cnt(nt.id)]),
    );
    check(
      'students see which team posted a notice, never the person; the team sees who',
      (await api('/public/alpha/notices/' + cn.id)).data.posted_by === 'Electrical team' &&
        !JSON.stringify((await api('/public/alpha/notices')).data).includes('Pavan') &&
        (await api('/notices/' + cn.id, { token: T.pavan })).data.posted_by === 'Pavan Provider',
    );
    // who it is for
    const fac = await ok('a team notice for faculty only', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { service_id: elec, title: 'Faculty lab keys', audience: 'faculty', status: 'published' },
    });
    check(
      'the pop-up before a ticket shows it to faculty and to “All”, not to a student',
      (await api(`/public/alpha/notices/for/${elec}?for=student`)).data.every(x => x.id !== fac.id) &&
        (await api(`/public/alpha/notices/for/${elec}?for=faculty`)).data.some(x => x.id === fac.id) &&
        (await api(`/public/alpha/notices/for/${elec}`)).data.some(x => x.id === fac.id),
    );
    await fails(
      'an unknown “For” is refused, not saved as Everyone',
      '/notices/' + fac.id,
      { token: T.pavan, method: 'PATCH', body: { audience: 'students' } },
      400,
      'who the notice is for',
    );
    // dates
    await fails(
      'a date that does not exist is refused',
      '/notices',
      { token: T.pavan, method: 'POST', body: { service_id: elec, title: 'Bad date', starts_at: '2027-02-30T10:00:00.000Z', status: 'draft' } },
      400,
      'Show from',
    );
    await fails(
      '…so is a bare number or a date without a time zone',
      '/notices',
      { token: T.pavan, method: 'POST', body: { service_id: elec, title: 'Bad date', starts_at: '12', ends_at: '2027-03-01T10:00', status: 'draft' } },
      400,
    );
    await fails(
      'publishing with an Until that is already over is refused',
      '/notices',
      {
        token: T.pavan,
        method: 'POST',
        body: { service_id: elec, title: 'Too late', ends_at: new Date(Date.now() - 3600e3).toISOString(), status: 'published' },
      },
      400,
      'already past',
    );
    // tidying: lengths, saving again, the poster's own words
    const longT = (
      'Fee refund: pls bring ur ID card and ur receipt to the accounts office by 5 pm, pls come early and pls wait in the line ' + 'now '.repeat(10)
    )
      .slice(0, 120)
      .trim();
    const lg = await ok('a title that grows past 120 characters when tidied is saved', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { service_id: elec, title: longT, status: 'published' },
    });
    check(
      '…and the poster is told the text was tidied',
      lg.tidied === true && lg.title.length > 120 && lg.title.includes('please bring your ID card'),
      JSON.stringify(lg),
    );
    await ok('…it can still be saved again unchanged (text that was tidied is not tidied twice)', '/notices/' + lg.id, {
      token: T.pavan,
      method: 'PATCH',
      body: { title: lg.title, important: true },
    });
    await ok('…and ended', '/notices/' + lg.id, { token: T.pavan, method: 'PATCH', body: { end_now: true } });
    const own = await ok('“use my text exactly” keeps what was typed', '/notices/' + lg.id, {
      token: T.pavan,
      method: 'PATCH',
      body: { title: 'Wen Li seminar on AI, pls come', as_typed: true },
    });
    check(
      '…exactly',
      own.title === 'Wen Li seminar on AI, pls come' &&
        own.tidied === false &&
        (await q('SELECT title FROM notices WHERE id=?', lg.id))[0].title === 'Wen Li seminar on AI, pls come',
    );
    const nul = await ok('a stray NUL character in the text is dropped, not an error', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { service_id: elec, title: 'Lift\u0000 under repair', body: 'Use the stairs\u0000.', status: 'draft' },
    });
    check(
      '…saved clean',
      (await q('SELECT title, body FROM notices WHERE id=?', nul.id))[0].title === 'Lift under repair' &&
        (await q('SELECT body FROM notices WHERE id=?', nul.id))[0].body === 'Use the stairs.',
    );
    check(
      '…and a NUL in a link is a plain “not found”, never a crash',
      (await api('/public/alpha/notices/%00')).status === 404 &&
        (await fetch(`${APP}/api/notice-files/%00`)).status === 404 &&
        (await api('/notices/%00', { token: T.pavan, method: 'DELETE' })).status === 404 &&
        (await api(`/public/alpha/notices/for/%00`)).status === 200,
    );
    // a draft published later is today's notice
    await run('UPDATE notices SET created_at=?, published_at=NULL WHERE id=?', new Date(Date.now() - 10 * 864e5).toISOString(), nul.id);
    await ok('a draft written ten days ago is published today', '/notices/' + nul.id, { token: T.pavan, method: 'PATCH', body: { status: 'published' } });
    const b2 = (await api('/public/alpha/notices')).data;
    check(
      '…dated today and listed with the newest, not below everything written since',
      b2.filter(x => !x.important)[0]?.id === nul.id && Date.now() - new Date(b2.find(x => x.id === nul.id).published_at) < 60000,
      JSON.stringify(b2.map(x => x.title)),
    );
    // a deactivated team
    const offTeam = await ok('a team with a live notice', '/services', {
      token: T.sa,
      tenant: tid,
      method: 'POST',
      body: { code: 'OFFDEPT', name: 'Off Department', form_schema: { form_type: 'general', fields: [] } },
    });
    const on1 = await ok('its notice', '/notices', {
      token: T.asha,
      method: 'POST',
      body: { service_id: offTeam.id, title: 'Office shifted to block C', status: 'published' },
    });
    await ok('the team is deactivated', '/services/' + offTeam.id, { token: T.sa, tenant: tid, method: 'PATCH', body: { is_active: 0 } });
    const stf = (await api('/notices', { token: T.asha })).data.notices.find(x => x.id === on1.id);
    check(
      'a deactivated team’s notice leaves the board and its own page, and the team’s list says why',
      !(await api('/public/alpha/notices')).data.some(x => x.id === on1.id) &&
        (await api('/public/alpha/notices/' + on1.id)).status === 404 &&
        stf?.state === 'off' &&
        stf.team_active === false,
      JSON.stringify(stf),
    );
    await ok('editing it keeps it with its team', '/notices/' + on1.id, {
      token: T.asha,
      method: 'PATCH',
      body: { service_id: offTeam.id, title: 'Office shifted to block C', body: 'From Monday.' },
    });
    check('…it is not moved to the whole campus', (await q('SELECT service_id FROM notices WHERE id=?', on1.id))[0].service_id === offTeam.id);
    await fails(
      'no new notice for a deactivated team',
      '/notices',
      { token: T.asha, method: 'POST', body: { service_id: offTeam.id, title: 'x', status: 'draft' } },
      400,
      'deactivated',
    );
    await ok('(that team is deleted again)', '/services/' + offTeam.id, { token: T.sa, tenant: tid, method: 'DELETE' });
    // a notice whose Until has passed can still be corrected; a draft cannot go up with an Until that has passed
    const past = new Date(Date.now() - 3600e3).toISOString(),
      ex = await ok('a notice that ends in a minute', '/notices', {
        token: T.pavan,
        method: 'POST',
        body: { service_id: elec, title: 'Lift closed', ends_at: new Date(Date.now() + 60e3).toISOString(), status: 'published' },
      });
    await run('UPDATE notices SET ends_at=? WHERE id=?', past, ex.id);
    const exN = (await api('/notices/' + ex.id, { token: T.pavan })).data;
    await ok('…once it has ended, its text is corrected with the form as it is (same Until, still published)', '/notices/' + ex.id, {
      token: T.pavan,
      method: 'PATCH',
      body: { title: 'Lift closed for repair', ends_at: exN.ends_at, status: 'published' },
    });
    check(
      '…saved, and still ended',
      (await q('SELECT title FROM notices WHERE id=?', ex.id))[0].title === 'Lift closed for repair' &&
        (await api('/notices/' + ex.id, { token: T.pavan })).data.state === 'ended',
    );
    await fails(
      '…but a new Until that has also passed is refused',
      '/notices/' + ex.id,
      { token: T.pavan, method: 'PATCH', body: { ends_at: new Date(Date.now() - 7200e3).toISOString(), status: 'published' } },
      400,
      'already past',
    );
    const exD = await ok('a draft with an Until', '/notices', {
      token: T.pavan,
      method: 'POST',
      body: { service_id: elec, title: 'Draft with an end', ends_at: new Date(Date.now() + 60e3).toISOString(), status: 'draft' },
    });
    await run('UPDATE notices SET ends_at=? WHERE id=?', past, exD.id);
    await fails(
      '…published after its Until has passed is refused, not put up for nobody',
      '/notices/' + exD.id,
      { token: T.pavan, method: 'PATCH', body: { status: 'published' } },
      400,
      'already past',
    );
    for (const x of [ex, exD]) await api('/notices/' + x.id, { token: T.pavan, method: 'DELETE' });
    // a sub-team whose main team is deactivated: its notices are not shown either, and the team list says which team to switch on
    const offMain = await ok('a main team', '/services', {
      token: T.sa,
      tenant: tid,
      method: 'POST',
      body: { code: 'OFFMAIN', name: 'Off Main', form_schema: { form_type: 'general', fields: [] } },
    });
    const offSub = await ok('…with a sub-team', '/services', {
      token: T.sa,
      tenant: tid,
      method: 'POST',
      body: { code: 'OFFSUB', name: 'Off Sub', parent_id: offMain.id, form_schema: { form_type: 'general', fields: [] } },
    });
    const subN = await ok('…which has a live notice', '/notices', {
      token: T.asha,
      method: 'POST',
      body: { service_id: offSub.id, title: 'Sub-team notice', status: 'published' },
    });
    await ok('the main team is deactivated (the sub-team itself stays on)', '/services/' + offMain.id, {
      token: T.sa,
      tenant: tid,
      method: 'PATCH',
      body: { is_active: 0 },
    });
    const subL = (await api('/notices', { token: T.asha })).data,
      subRow = subL.notices.find(x => x.id === subN.id);
    check(
      '…its notice is off for students, and staff are told it is the main team that is off',
      !(await api('/public/alpha/notices')).data.some(x => x.id === subN.id) &&
        subRow?.state === 'off' &&
        subRow.main_off === 'Off Main' &&
        (await api('/notices/' + subN.id, { token: T.asha })).data.main_off === 'Off Main' &&
        !subL.teams.some(x => x.id === offSub.id),
      JSON.stringify(subRow),
    );
    await fails(
      '…no new notice for that sub-team; the reason names the main team',
      '/notices',
      { token: T.asha, method: 'POST', body: { service_id: offSub.id, title: 'x', status: 'draft' } },
      400,
      'Off Main',
    );
    await api('/notices/' + subN.id, { token: T.asha, method: 'DELETE' });
    await ok('(the sub-team is deleted again)', '/services/' + offSub.id, { token: T.sa, tenant: tid, method: 'DELETE' });
    await ok('(and its main team)', '/services/' + offMain.id, { token: T.sa, tenant: tid, method: 'DELETE' });
    // the pop-up shows 10; the server sends an 11th only so that it can say there are more
    const popT = await ok('a team with many notices', '/services', {
      token: T.sa,
      tenant: tid,
      method: 'POST',
      body: { code: 'POPDEPT', name: 'Pop Department', form_schema: { form_type: 'general', fields: [] } },
    });
    for (let i = 0; i < 12; i++)
      await ok(`(notice ${i + 1})`, '/notices', {
        token: T.asha,
        method: 'POST',
        body: { service_id: popT.id, title: `Pop notice ${i + 1}`, status: 'published' },
      });
    check(
      'twelve live notices: the pop-up request gets 11 (10 to show and one that says “more”)',
      (await api(`/public/alpha/notices/for/${popT.id}`)).data.length === 11,
    );
    await ok('(that team and its notices are deleted again)', '/services/' + popT.id, { token: T.sa, tenant: tid, method: 'DELETE' });
    // "raised a ticket anyway"
    const oth = await ok('another team’s notice', '/notices', {
      token: T.asha,
      method: 'POST',
      body: { service_id: other, title: 'Other team notice', status: 'published' },
    });
    const rq3 = {
      service_id: elec,
      requestor_type: 'student',
      identifier: 'S10',
      department: 'BPT',
      subject: 'Fan regulator broken',
      form_data: { loc_block: 'Main block', loc_floor: '2nd floor', loc_room: 'Notice room 8', issue: 'Fan' },
    };
    const tk3 = await api('/public/alpha/tickets', {
      method: 'POST',
      body: { ...rq3, name: 'Omi', email: 'omi@notice.example.com', phone: '9000088882', seen_notices: [cn.id, oth.id, draft.id] },
    });
    check(
      '“raised anyway” counts only what the pop-up showed: the team’s own published notices',
      tk3.status === 200 && (await cnt(cn.id)).raised === 1 && (await cnt(oth.id)).raised === 0 && (await cnt(draft.id)).raised === 0,
      JSON.stringify(tk3.error || [await cnt(cn.id), await cnt(oth.id)]),
    );
    const tk4 = await api('/public/alpha/tickets', {
      method: 'POST',
      body: { ...rq3, name: 'Pia', email: 'pia@notice.example.com', phone: '9000088883', seen_notices: [cn.id] },
    });
    check(
      'a report that joins an existing ticket is counted too',
      tk4.status === 200 && tk4.data.merged === true && (await cnt(cn.id)).raised === 2,
      JSON.stringify(tk4.data || tk4.error),
    );
    await ok('(the other team’s notice is removed)', '/notices/' + oth.id, { token: T.asha, method: 'DELETE' });
    for (const x of [cn, fac, nul, lg, draft]) await api('/notices/' + x.id, { token: T.pavan, method: 'DELETE' });
    check(
      '(the test notices are cleared: Electrical has no live notice left for the screens tested below)',
      !(await api(`/public/alpha/notices/for/${elec}`)).data.length,
    );
    const nd = await ok('a file on the new team’s notice', `/notices/${later.id}/files`, {
      token: T.asha,
      method: 'POST',
      body: { name: 'plan.pdf', data: PDF },
    });
    await ok('a team with notices (and no tickets) can be deleted', '/services/' + newTeam.id, { token: T.sa, tenant: tid, method: 'DELETE' });
    check(
      '…its notices and their files go with it; the notice list still loads',
      !(await q('SELECT 1 FROM notices WHERE service_id=?', newTeam.id)).length &&
        !(await q('SELECT 1 FROM notice_files WHERE notice_id=?', later.id)).length &&
        (await api('/notices', { token: T.asha })).status === 200 &&
        !(await api('/notices', { token: T.asha })).data.teams.some(x => x.id === newTeam.id),
      JSON.stringify(nd || ''),
    );
  }
}
