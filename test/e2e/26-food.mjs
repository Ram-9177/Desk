// End-to-end tests, part of test/e2e.mjs (run with npm test): food.
import { API, APP, PNG, T, api, check, fails, ids, ok, q, run, sec, start, stop } from './core.mjs';

export async function steps() {
  sec('Food: rate a meal (feedback) or report a problem (ticket)');
  {
    // its own block
    await stop();
    await start({ FOOD_REPORT_KEY: 'food-report-key-0123456789' });
    const A = { token: T.sa, tenant: (await q("SELECT id FROM tenants WHERE slug='alpha'"))[0].id },
      aid = A.tenant;
    const { mealAt, DEFAULT_MEAL_WINDOWS: W } = await import('../../public/shared.js');
    check(
      'default meal by time: being served, else the one just finished, else breakfast',
      mealAt(W, '07:00') === 'breakfast' &&
        mealAt(W, '10:45') === 'breakfast' &&
        mealAt(W, '12:00') === 'lunch' &&
        mealAt(W, '16:00') === 'snacks' &&
        mealAt(W, '20:00') === 'dinner' &&
        mealAt(W, '23:40') === 'dinner' &&
        mealAt(W, '05:00') === 'breakfast',
    );
    const pavanId = (await q("SELECT id FROM users WHERE email='pavan@example.com'"))[0].id;
    const fsvc = await ok('a Food service (form type Food)', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'FOODX', name: 'Food & Catering', form_schema: { form_type: 'food', fields: [] } },
    });
    await ok('the kitchen provider', `/services/${fsvc.id}/members`, { ...A, method: 'PUT', body: { user_ids: [pavanId] } });
    await fails('meal times must be HH:MM, start before end', '/food/settings', { ...A, method: 'PUT', body: { windows: { lunch: ['15:00', '12:00'] } } }, 400);
    // every meal starts at midnight here, so the checks below can rate "today's" meals whatever the clock says (a meal not served yet cannot be rated: tested further down)
    await ok('admin adds messes and meal times', '/food/settings', {
      ...A,
      method: 'PUT',
      body: {
        locations: [{ name: 'Boys mess' }, { name: 'Girls mess' }],
        windows: { breakfast: ['00:00', '10:30'], lunch: ['00:00', '15:00'], dinner: ['00:00', '22:00'] },
      },
    });
    await fails('a provider cannot change them', '/food/settings', { token: T.pavan, method: 'PUT', body: { locations: [] } }, 403);
    const fi = await ok('the food screens’ data', '/public/alpha/food');
    check(
      'locations, meal times, chips and categories for the forms',
      fi.locations.length === 2 &&
        fi.windows.dinner[1] === '22:00' &&
        fi.meals.join() === 'breakfast,lunch,dinner' &&
        fi.chips.includes('Cold food') &&
        fi.categories.length === 7 &&
        fi.meals.includes(fi.meal_now),
    );
    const L1 = fi.locations[0].id,
      L2 = fi.locations[1].id,
      fb = (b, dk = 'dev-' + Math.random().toString(36).slice(2, 12)) => api('/public/alpha/food/feedback', { method: 'POST', body: { device_key: dk, ...b } });
    let r = await fb({ location_id: L1, meal: 'lunch' });
    check('a rating needs stars', r.status === 400 && /stars/.test(r.error.message));
    r = await fb({ location_id: L1, meal: 'lunch', rating: 2, chips: ['Cold food', 'Taste'], comment: 'Rice was cold' }, 'dev-once-0001');
    check(
      'feedback saved, anonymous, no ticket',
      r.status === 200 &&
        /goes to the kitchen team/.test(r.data.message) &&
        (await q('SELECT count(*)::int n FROM tickets WHERE service_id=?', fsvc.id))[0].n === 0,
    );
    r = await fb({ location_id: L1, meal: 'lunch', rating: 4 }, 'dev-once-0001');
    check('one rating per meal per device a day', r.status === 409 && /already rated lunch/.test(r.error.message));
    check('unknown chips are refused', (await fb({ location_id: L1, meal: 'lunch', rating: 3, chips: ['Bad vibes'] })).status === 400);
    for (const [rt, meal, loc, chips] of [
      [5, 'lunch', L2, ['Good food 👍']],
      [4, 'breakfast', L1, []],
      [1, 'dinner', L1, ['Cold food', 'Quantity']],
    ])
      await fb({ location_id: loc, meal, rating: rt, chips, name: 'Roll 23BPT01' });
    const PNGF = [{ name: 'p.png', type: 'image/png', source: 'camera', data: PNG }];
    const cb = (who, extra = {}) => ({
      location_id: L1,
      meal: 'lunch',
      category: 'insect',
      description: 'Insect in the dal',
      name: who,
      email: `${who.toLowerCase()}@food.example.com`,
      phone: '9000044444',
      ...extra,
    });
    r = await api('/public/alpha/food/complaint', { method: 'POST', body: cb('Fa', { description: '' }) });
    check(
      'a photo is optional (only the description is asked for here)',
      r.status === 400 && !/photo/i.test(r.error.message) && /describe/i.test(r.error.message),
      r.error?.message,
    );
    r = await api('/public/alpha/food/complaint', {
      method: 'POST',
      body: cb('Fa', {
        files: [{ name: 'a.pdf', type: 'application/pdf', data: 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 x').toString('base64') }],
      }),
    });
    check('photos only (no PDFs)', r.status === 400);
    const c1 = (await api('/public/alpha/food/complaint', { method: 'POST', body: cb('Fa', { files: PNGF }) })).data,
      c2 = (await api('/public/alpha/food/complaint', { method: 'POST', body: cb('Fb', { files: PNGF }) })).data;
    const ct = (await q('SELECT * FROM tickets WHERE tenant_id=? AND ticket_no=?', aid, c1?.ticket_no))[0];
    check(
      'a complaint is a normal ticket for the food service, with location, meal and category',
      ct?.service_id === fsvc.id && ct.meal === 'lunch' && ct.food_category === 'insect' && ct.food_location_id === L1 && ct.subject.includes('Insect'),
      JSON.stringify(c1),
    );
    check(
      'the same problem at the same mess today joins that ticket, under its own number',
      c2?.ticket_no !== c1.ticket_no &&
        c2.merged &&
        c2.affected_count === 2 &&
        (await q('SELECT ticket_id FROM ticket_requestors WHERE tenant_id=? AND ticket_no=?', aid, c2.ticket_no))[0]?.ticket_id === ct.id,
    );
    const c3 = (await api('/public/alpha/food/complaint', { method: 'POST', body: cb('Fc', { category: 'other', files: PNGF }) })).data,
      c4 = (await api('/public/alpha/food/complaint', { method: 'POST', body: cb('Fd', { category: 'other', files: PNGF }) })).data;
    check('"Something else" complaints never merge', c3.ticket_no !== c4.ticket_no && !c4.merged);
    check(
      'the requestor gets the usual acknowledgement email',
      (await q("SELECT 1 FROM notifications WHERE template_key='created' AND ticket_id=? AND recipient='fa@food.example.com'", ct.id)).length === 1,
    );
    r = await fb({ location_id: L2, meal: 'lunch', converted_from_complaint: true, chips: ['Hygiene look'], comment: 'Tables dirty', name: 'Fe' }, null);
    const conv = (await q('SELECT * FROM food_feedback WHERE tenant_id=? AND converted_from_complaint', aid))[0];
    check(
      '"No, send as feedback": saved as feedback, no stars needed, comment and chip kept, no ticket',
      r.status === 200 && conv?.rating === null && conv.comment === 'Tables dirty' && conv.chips[0] === 'Hygiene look',
    );
    const dash = await ok('the kitchen provider’s dashboard', '/food/dashboard', { token: T.pavan });
    check(
      'today per meal: average, count and top chips',
      dash.today.per_meal.lunch.count === 2 &&
        dash.today.per_meal.lunch.avg === 3.5 &&
        dash.today.per_meal.dinner.chips[0].chip === 'Cold food' &&
        dash.today.total === 5 &&
        dash.complaints === 3,
      JSON.stringify(dash.today.per_meal.lunch),
    );
    check('location filter', (await api(`/food/dashboard?location=${L2}`, { token: T.pavan })).data.today.total === 2);
    await fails('only the food team and admins see food scores', '/food/dashboard', { token: T.lata }, 403);
    // feedback for a chosen day; meals and tags set by the admin
    {
      const pf = (await api('/public/alpha/food')).data,
        dback = n => {
          const d = new Date(pf.today + 'T00:00:00Z');
          d.setUTCDate(d.getUTCDate() - n);
          return d.toISOString().slice(0, 10);
        };
      const y = await fb({ location_id: L1, meal: 'lunch', meal_date: dback(1), rating: 4 }, 'dev-yday-1');
      check(
        'feedback for yesterday’s lunch is kept under yesterday',
        y.status === 200 && (await q("SELECT meal_date::text d FROM food_feedback WHERE device_key='dev-yday-1'"))[0]?.d === dback(1),
        JSON.stringify(y.error),
      );
      check(
        'the same phone can’t rate that lunch twice; the message names the day',
        (r => r.status === 409 && / on /.test(r.error.message))(await fb({ location_id: L1, meal: 'lunch', meal_date: dback(1), rating: 2 }, 'dev-yday-1')),
      );
      check('not a future day', (await fb({ location_id: L1, meal: 'lunch', meal_date: dback(-1), rating: 4 })).status === 400);
      check('not more than 6 days back', (await fb({ location_id: L1, meal: 'lunch', meal_date: dback(7), rating: 4 })).status === 400);
      const before = (await api('/food/settings', A)).data;
      check('settings list the three default meals (Breakfast, Lunch, Dinner) and tags', before.meals.length === 3 && before.chips.includes('Cold food'));
      await fails('a meal needs a name', '/food/settings', { ...A, method: 'PUT', body: { meals: [{ name: '', start: '08:00', end: '09:00' }] } }, 400);
      await ok('admin adds Brunch, switches off Dinner and sets their own tags', '/food/settings', {
        ...A,
        method: 'PUT',
        body: {
          meals: [...before.meals.map(m => ({ ...m, active: m.key !== 'dinner' })), { name: 'Brunch', start: '00:00', end: '11:30' }],
          chips: ['Tasty', 'Too oily', 'Small portion'],
        },
      });
      const pf2 = (await api('/public/alpha/food')).data;
      check(
        'the form now offers Brunch and not Dinner, with the new tags',
        pf2.meals.includes('brunch') &&
          !pf2.meals.includes('dinner') &&
          pf2.meal_list.find(m => m.key === 'brunch').name === 'Brunch' &&
          pf2.chips.join() === 'Tasty,Too oily,Small portion',
      );
      check('a switched-off meal can’t be rated', (await fb({ location_id: L1, meal: 'dinner', rating: 4 })).status === 400);
      check(
        'old tags are refused, new ones accepted',
        (await fb({ location_id: L1, meal: 'brunch', rating: 3, chips: ['Cold food'] })).status === 400 &&
          (await fb({ location_id: L1, meal: 'brunch', rating: 3, chips: ['Tasty'] })).status === 200,
      );
      for (const [i, c] of ['Dal was too salty', 'too salty and cold rice', 'Cold rice, too salty again'].entries())
        await fb({ location_id: L1, meal: 'brunch', rating: 2, comment: c }, 'dev-kw-' + i);
      const dsh = (await api('/food/dashboard', { token: T.pavan })).data;
      check(
        'the kitchen dashboard shows Brunch, per day and meal',
        dsh.meals.some(m => m.key === 'brunch') && dsh.today.per_meal.brunch.count === 4 && Array.isArray(dsh.period.counts.brunch),
      );
      const kw = dsh.period.keywords,
        salty = kw.find(k => k.word === 'too salty');
      check(
        'major keywords from written reviews: “too salty” 3 times, with example reviews',
        salty?.count === 3 && salty.examples.length === 3 && kw.some(k => k.word === 'cold rice' && k.count === 2),
        JSON.stringify(kw.slice(0, 5).map(k => [k.word, k.count])),
      );
      check('…and per meal', dsh.period.per_meal.brunch.keywords[0]?.word === 'too salty' && dsh.period.reviews >= 3);
      const mv = (await api('/food/meal?meal=brunch', { token: T.pavan })).data;
      check(
        'one meal’s page: every entry with its cumulative summary',
        mv.total === 4 && mv.rows.length === 4 && mv.summary.per_meal.brunch.count === 4 && mv.summary.keywords[0]?.word === 'too salty',
        JSON.stringify({ t: mv.total }),
      );
      check(
        '…filter by stars and by written reviews',
        (await api('/food/meal?meal=brunch&stars=3', { token: T.pavan })).data.total === 1 &&
          (await api('/food/meal?meal=brunch&written=1', { token: T.pavan })).data.total === 3,
      );
      await fails('only the food team sees it', '/food/meal?meal=brunch', { token: T.lata }, 403);
      await ok('admin puts the defaults back', '/food/settings', {
        ...A,
        method: 'PUT',
        body: { meals: before.meals.map(m => ({ ...m, active: true })), chips: before.default_chips },
      });
      check('back to three meals', (await api('/public/alpha/food')).data.meals.join() === 'breakfast,lunch,dinner');
      const cs = dsh.complaint_split;
      check(
        'the kitchen sees complaints apart from feedback: total, open, by problem and by meal',
        cs.total >= 1 && cs.open >= 1 && cs.by_category.length >= 1 && cs.by_meal.reduce((x, y) => x + y.count, 0) === cs.total,
        JSON.stringify(cs),
      );
      const fj = (
        await q(
          "SELECT id FROM tickets WHERE service_id=? AND joined_into IS NULL AND created_date=(now() AT TIME ZONE 'Asia/Kolkata')::date LIMIT 1",
          dsh.service.id,
        )
      )[0];
      await run('UPDATE tickets SET joined_into=? WHERE id=?', ids.t1, fj.id); // joined into another ticket: that one counts it
      const cs2 = (await api('/food/dashboard', { token: T.pavan })).data.complaint_split;
      await run('UPDATE tickets SET joined_into=NULL WHERE id=?', fj.id);
      check(
        'I5: a complaint joined into another is not counted again on the kitchen dashboard (nor in the food reports)',
        cs2.total === cs.total - 1,
        JSON.stringify([cs.total, cs2.total]),
      );
    }
    // the export: meal names, a campus-time column, and nothing a spreadsheet would run as a formula
    const pf = (await api('/public/alpha/food')).data,
      dback = n => {
        const d = new Date(pf.today + 'T00:00:00Z');
        d.setUTCDate(d.getUTCDate() - n);
        return d.toISOString().slice(0, 10);
      };
    await fb({ location_id: L1, meal: 'breakfast', rating: 3, comment: '=HYPERLINK("http://attacker.example","menu")', name: '@SUM(1+1)' }, 'dev-csv-0001');
    const csvB = Buffer.from(await (await fetch(`${API}/food/feedback.csv`, { headers: { authorization: 'Bearer ' + T.pavan } })).arrayBuffer()),
      csvF = csvB.toString('utf8');
    check(
      'CSV export: the meal by its name, typed text that looks like a formula made plain text, readable in Excel',
      csvB[0] === 0xef &&
        csvB[1] === 0xbb &&
        csvB[2] === 0xbf &&
        csvF.slice(1).startsWith('meal_date,meal,meal_key,location,rating') &&
        /"Breakfast","breakfast"/.test(csvF) &&
        csvF.includes(`"'=HYPERLINK(""http://attacker.example"",""menu"")"`) &&
        csvF.includes(`"'@SUM(1+1)"`) &&
        /sent_at_campus_time/.test(csvF),
      csvF.slice(0, 200),
    );
    // what may be rated, and by whom
    check(
      'wrong kinds of values are refused, not guessed at (stars as true or a list, a review that is not text, 30 February)',
      (await fb({ location_id: L1, meal: 'lunch', rating: true })).status === 400 &&
        (await fb({ location_id: L1, meal: 'lunch', rating: [5] })).status === 400 &&
        (await fb({ location_id: L1, meal: 'lunch', rating: 4, comment: { a: 1 } })).status === 400 &&
        (await fb({ location_id: L1, meal: 'lunch', rating: 4, meal_date: pf.today.slice(0, 5) + '02-30' })).status === 400,
    );
    const noKey = b => api('/public/alpha/food/feedback', { method: 'POST', body: b });
    const nk1 = await noKey({ location_id: L2, meal: 'breakfast', rating: 1 }),
      nk2 = await noKey({ location_id: L2, meal: 'breakfast', rating: 1 });
    check('leaving the device key out does not allow rating one meal again and again', nk1.status === 200 && nk2.status === 409, `${nk1.status} ${nk2.status}`);
    const hNow = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
    if (hNow < 21) {
      // a meal that starts two hours from now (not possible to set up in the last hours of the day)
      const cur = (await api('/food/settings', A)).data.meals;
      await ok('a meal that is served later today', '/food/settings', {
        ...A,
        method: 'PUT',
        body: { meals: [...cur, { name: 'Late snack', start: `${String(hNow + 2).padStart(2, '0')}:00`, end: '23:59' }] },
      });
      const lateR = await fb({ location_id: L1, meal: 'late_snack', rating: 4 }),
        ydayR = await fb({ location_id: L1, meal: 'late_snack', rating: 4, meal_date: dback(1) });
      check(
        'a meal of today that has not been served yet cannot be rated; yesterday’s can',
        lateR.status === 400 && /not been served yet/.test(lateR.error.message) && ydayR.status === 200,
        JSON.stringify(lateR.error),
      );
      await ok('(that meal is removed: it has a rating, so it is switched off and keeps its name)', '/food/settings', {
        ...A,
        method: 'PUT',
        body: { meals: cur },
      });
      check(
        '…a removed meal that was rated stays, switched off; the form no longer offers it',
        (await api('/food/settings', A)).data.meals.some(m => m.key === 'late_snack' && !m.active) &&
          !(await api('/public/alpha/food')).data.meals.includes('late_snack'),
      );
    } else check('(a meal not served yet cannot be rated: not checked in the last hours of the day)', true);
    const cur2 = (await api('/food/settings', A)).data.meals;
    await ok('a meal added by mistake', '/food/settings', {
      ...A,
      method: 'PUT',
      body: { meals: [...cur2, { name: 'Brekfast typo', start: '00:00', end: '09:00' }] },
    });
    await ok('…and removed again', '/food/settings', { ...A, method: 'PUT', body: { meals: cur2 } });
    check('a removed meal that was never rated is deleted for good', !(await api('/food/settings', A)).data.meals.some(m => /typo/.test(m.name)));
    const twoCol = (await api('/food/settings', A)).data.meals.filter(m => m.active).map(m => m.color);
    check('every meal has its own colour', new Set(twoCol).size === twoCol.length, twoCol.join());
    // settings are saved all together or not at all
    const tagsBefore = (await api('/food/settings', A)).data.chips;
    await fails(
      'a save with one wrong part is refused as a whole',
      '/food/settings',
      { ...A, method: 'PUT', body: { chips: ['Only this'], locations: [{ name: 'Same' }, { name: 'same' }] } },
      400,
      'same name',
    );
    check('…nothing of it was saved', (await api('/food/settings', A)).data.chips.join() === tagsBefore.join());
    await fails(
      'odd values are refused, not saved as “[object Object]”',
      '/food/settings',
      { ...A, method: 'PUT', body: { meals: [{ name: {}, start: '08:00', end: '09:00' }] } },
      400,
    );
    await fails('…', '/food/settings', { ...A, method: 'PUT', body: { meals: [null] } }, 400);
    await ok('two messes swap names in one save', '/food/settings', {
      ...A,
      method: 'PUT',
      body: {
        locations: [
          { id: L1, name: 'Girls mess' },
          { id: L2, name: 'Boys mess' },
        ],
      },
    });
    await ok('(and back)', '/food/settings', {
      ...A,
      method: 'PUT',
      body: {
        locations: [
          { id: L1, name: 'Boys mess' },
          { id: L2, name: 'Girls mess' },
        ],
      },
    });
    check('…and the change is in the audit trail', (await q("SELECT count(*)::int n FROM audit_logs WHERE action='food.settings'"))[0].n >= 3);
    // praise is not an issue
    await ok('the admin marks which tags are praise', '/food/settings', {
      ...A,
      method: 'PUT',
      body: { chips: [...tagsBefore.filter(c => c !== 'Tasty'), 'Tasty'], good_chips: ['Tasty', 'Good food 👍'] },
    });
    for (const i of [1, 2, 3]) await fb({ location_id: L1, meal: 'breakfast', rating: 5, chips: ['Tasty'] }, 'dev-good-' + i);
    const dg = (await api('/food/dashboard', { token: T.pavan })).data,
      repG = (await (await fetch(`${API}/reports/food/daily?tenant=alpha&format=json`, { headers: { 'x-report-key': 'food-report-key-0123456789' } })).json())
        .data;
    check(
      'the dashboard knows which tags are praise; the daily email’s “Top 3 issues” leaves them out',
      dg.good_chips.includes('Tasty') &&
        dg.period.chips.some(c => c.chip === 'Tasty') &&
        !/<li>Tasty/.test(repG.html.match(/Top 3 issues[\s\S]*?<\/ol>|Top 3 issues[\s\S]*?No issues tagged/)?.[0] || 'x<li>Tasty') &&
        !/<li>Good food/.test(repG.html.match(/Top 3 issues[\s\S]*?<\/ol>|Top 3 issues[\s\S]*?No issues tagged/)?.[0] || ''),
      repG.html.match(/Top 3 issues[\s\S]{0,300}/)?.[0],
    );
    await ok('(tags back to the standard ones)', '/food/settings', { ...A, method: 'PUT', body: { chips: tagsBefore } });
    // a rating that comes in late for an earlier day is in the next daily report
    await run(
      "INSERT INTO food_feedback (id, tenant_id, location_id, meal, rating, chips, comment, meal_date, created_at) VALUES (gen_random_uuid()::text, ?, ?, 'dinner', 2, '{}', 'Late night rating for yesterday dinner', ?, ?)",
      aid,
      L1,
      dback(1),
      new Date().toISOString(),
    );
    const repL = (
      await (await fetch(`${API}/reports/food/daily?tenant=alpha&format=json`, { headers: { 'x-report-key': 'food-report-key-0123456789' } })).json()
    ).data;
    check(
      '…listed under “Came in since the last report, for earlier days”',
      /Came in since the last report, for earlier days/.test(repL.html) && /Late night rating for yesterday dinner/.test(repL.html),
    );
    // dates
    await fails(
      'a range of more than 400 days is refused with a clear message',
      '/food/dashboard?from=2024-01-01&to=2026-01-01',
      { token: T.pavan },
      400,
      '400 days',
    );
    // one meal's page: the next page starts after the last row shown, also when new feedback arrived meanwhile
    for (let i = 0; i < 55; i++)
      await run(
        "INSERT INTO food_feedback (id, tenant_id, location_id, meal, rating, chips, meal_date, created_at) VALUES (gen_random_uuid()::text, ?, ?, 'lunch', 4, '{}', ?, ?)",
        aid,
        L1,
        pf.today,
        new Date(Date.now() - 60000 - i * 1000).toISOString(),
      );
    const pg1 = (await api('/food/meal?meal=lunch', { token: T.pavan })).data;
    await fb({ location_id: L2, meal: 'lunch', rating: 5 }, 'dev-page-new1');
    const pg2 = (await api(`/food/meal?meal=lunch&offset=50&after=${pg1.rows.at(-1).id}`, { token: T.pavan })).data;
    check(
      '“Show more” repeats no row when a new rating arrived in between',
      pg1.rows.length === 50 && pg2.rows.length > 0 && !pg2.rows.some(r => pg1.rows.some(x => x.id === r.id)),
      `${pg1.rows.length} ${pg2.rows.length}`,
    );
    // complaints: what joins a ticket and what does not
    const cmp = o =>
      api('/public/alpha/food/complaint', {
        method: 'POST',
        body: {
          location_id: L2,
          meal: 'breakfast',
          category: 'spoiled',
          description: 'Stale bread at breakfast',
          name: 'Cmp',
          email: 'cmp@food.example.com',
          phone: '9000044451',
          requestor_type: 'student',
          ...o,
        },
      });
    const k1 = await cmp({}),
      k2 = await cmp({ meal: 'dinner', description: 'Stale curry at dinner' });
    check(
      'the same person, another meal the same day: a second ticket (it used to be dropped without a word)',
      k1.status === 200 && k2.status === 200 && !k2.data.merged && k2.data.ticket_no !== k1.data.ticket_no,
      JSON.stringify(k2.data || k2.error),
    );
    const k3 = await cmp({ description: 'More stale bread, see the photo', files: PNGF }),
      k1id = (await q('SELECT id FROM tickets WHERE tenant_id=? AND ticket_no=?', aid, k1.data.ticket_no))[0].id;
    check(
      'the same person reporting the same problem again: the new words and photo are added and the kitchen is told',
      k3.data?.merged &&
        (await q("SELECT body FROM ticket_events WHERE ticket_id=? AND event_type='note'", k1id)).some(
          e => e.body === 'Reported again: More stale bread, see the photo',
        ) &&
        (await q('SELECT count(*)::int n FROM attachments WHERE ticket_id=?', k1id))[0].n === 1 &&
        (await q("SELECT count(*)::int n FROM notifications WHERE ticket_id=? AND template_key='requestor_note'", k1id))[0].n >= 1,
      JSON.stringify(k3.data || k3.error),
    );
    const k4 = await cmp({ name: 'Other', email: 'other@food.example.com', phone: '9000044452' });
    check(
      'another person, the same problem at the same meal and mess: one ticket (under their own number)',
      k4.data?.merged &&
        k4.data.ticket_no !== k1.data.ticket_no &&
        (await q('SELECT ticket_id FROM ticket_requestors WHERE tenant_id=? AND ticket_no=?', aid, k4.data.ticket_no))[0]?.ticket_id === k1id,
    );
    const b1 = await cmp({
        category: 'billing',
        meal: 'lunch',
        description: 'Lunch coupon charged twice',
        name: 'Rao',
        email: 'rao@food.example.com',
        phone: '9000044453',
      }),
      b2 = await cmp({
        category: 'billing',
        meal: 'lunch',
        description: 'Mess card debited for a meal I did not take',
        name: 'Charan',
        email: 'charan@food.example.com',
        phone: '9000044454',
      });
    check(
      'billing and staff-behaviour complaints are personal: never joined to someone else’s ticket',
      b1.status === 200 && b2.status === 200 && !b2.data.merged && b1.data.ticket_no !== b2.data.ticket_no,
    );
    // one person is one email: a phone number someone else typed never hands over their record
    const rq0 = (await q("SELECT id, name, email FROM requestors WHERE tenant_id=? AND lower(email)='rao@food.example.com'", aid))[0];
    await cmp({ category: 'other', meal: 'lunch', description: 'Another matter', name: 'Anil Kumar', email: 'anil@food.example.com', phone: '9000044453' });
    const rq1 = (await q('SELECT name, email FROM requestors WHERE id=?', rq0.id))[0];
    check(
      'a new person who types a phone number already on file gets their own record; the other person’s name and email stay',
      rq1.name === 'Rao' &&
        rq1.email === 'rao@food.example.com' &&
        (await q("SELECT count(*)::int n FROM requestors WHERE tenant_id=? AND lower(email)='anil@food.example.com'", aid))[0].n === 1,
      JSON.stringify(rq1),
    );
    // one Food team per campus
    await fails(
      'a second Food team on a campus is refused',
      '/services',
      { ...A, method: 'POST', body: { code: 'FOODY', name: 'Night Canteen', form_schema: { form_type: 'food', fields: [] } } },
      400,
      'already has a Food team',
    );
    const gen2 = await ok('an ordinary team', '/services', {
      ...A,
      method: 'POST',
      body: { code: 'FOODZ', name: 'Canteen desk', form_schema: { form_type: 'general', fields: [] } },
    });
    await fails(
      '…also by turning another team into one',
      '/services/' + gen2.id,
      { ...A, method: 'PATCH', body: { form_schema: { form_type: 'food', fields: [] } } },
      400,
      'already has a Food team',
    );
    await ok('(that team is deleted)', '/services/' + gen2.id, { ...A, method: 'DELETE' });
    // no Food team: nobody would read a rating, so none is taken
    await ok('the Food team is deactivated', '/services/' + fsvc.id, { ...A, method: 'PATCH', body: { is_active: 0 } });
    check('without an active Food team feedback is not taken', (await fb({ location_id: L1, meal: 'breakfast', rating: 4 })).status === 404);
    await ok('(and activated again)', '/services/' + fsvc.id, { ...A, method: 'PATCH', body: { is_active: 1 } });
    // reports
    const rep = (per, qs = '', key = 'food-report-key-0123456789') =>
      fetch(`${API}/reports/food/${per}?tenant=alpha&format=json${qs}`, { headers: { 'x-report-key': key } });
    check('report endpoints need the report key', (await rep('daily', '', 'wrong-key-wrong-key-wrong-k')).status === 401);
    const daily = (await (await rep('daily')).json()).data;
    check(
      'daily report: score per meal, ratings chart, top issues, comments, link, sent to the food providers',
      !daily.empty &&
        daily.to.includes('pavan@example.com') &&
        /Score per meal/.test(daily.html) &&
        /\/api\/food-chart\/[^"]+\.png/.test(daily.html) &&
        /Top 3 issues/.test(daily.html) &&
        /Rice was cold/.test(daily.html) &&
        /View full report/.test(daily.html),
      daily.subject,
    );
    check(
      'the food report carries the same header as every email: the logo and the “Learn · Live · Grow” line',
      daily.html.includes('Learn · Live · Grow') && /<img src="[^"]+\/logo\.png"/.test(daily.html),
      daily.html.slice(0, 900),
    );
    const png = await fetch(APP + daily.html.match(/\/api\/food-chart\/[^"]+\.png/)[0]);
    check(
      'charts are real PNG images (for Outlook)',
      png.status === 200 && png.headers.get('content-type') === 'image/png' && (await png.arrayBuffer()).byteLength > 200,
    );
    check(
      'a tampered chart link is refused',
      (await fetch(APP + daily.html.match(/\/api\/food-chart\/[^"]+\.png/)[0].replace(/\.[^.]+\.png$/, '.AAAAAAAAAAAAAAAAAAAAAA.png'))).status === 404,
    );
    // yesterday and last month, to see trends
    const day = n => {
      const d = new Date(daily.from + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    await run(
      "INSERT INTO food_feedback (id, tenant_id, location_id, meal, rating, chips, meal_date, created_at) VALUES (gen_random_uuid()::text, ?, ?, 'lunch', 1, '{Taste}', ?, ?)",
      aid,
      L1,
      day(-2),
      new Date().toISOString(),
    );
    await run(
      "INSERT INTO food_feedback (id, tenant_id, location_id, meal, rating, chips, meal_date, created_at) VALUES (gen_random_uuid()::text, ?, ?, 'lunch', 2, '{}', ?, ?)",
      aid,
      L1,
      day(-40),
      new Date().toISOString(),
    );
    const weekly = (await (await rep('weekly')).json()).data,
      monthly = (await (await rep('monthly')).json()).data;
    check(
      'weekly report: 7 days, daily line chart per meal, best and worst meal, recurring issues',
      weekly.from === day(-6) &&
        weekly.until === daily.from &&
        /Daily score per meal/.test(weekly.html) &&
        /Best: <b>/.test(weekly.html) &&
        /Recurring issues/.test(weekly.html),
    );
    check(
      'monthly report: weekly trend, this vs last month with ▲/▼, improved/declined, repeated issues',
      monthly.from.endsWith('-01') &&
        /Weekly trend per meal/.test(monthly.html) &&
        /Last month/.test(monthly.html) &&
        /Most repeated issues/.test(monthly.html),
    );
    const empty = (await (await rep('daily', '&date=2020-01-01')).json()).data;
    check('no feedback in a period: still a short "No feedback received" report', empty.empty && /No feedback received/.test(empty.html));
    check(
      'the HTML itself (for Power Automate) is served as a page',
      (await (await fetch(`${API}/reports/food/daily?tenant=alpha&key=food-report-key-0123456789`)).text()).startsWith('<!doctype html>'),
    );
    check(
      '…a page of pictures and text only: no script may run on it',
      /default-src 'none'/.test(
        (await fetch(`${API}/reports/food/daily?tenant=alpha&key=food-report-key-0123456789`)).headers.get('content-security-policy') || '',
      ),
    );
    ids.foodTicket = c1.ticket_no;
  }
}
