// End-to-end tests, part of test/e2e.mjs (run with npm test): canteen menu upload.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Zip, ZipDeflate, strToU8, zipSync } from 'fflate';
import { API, PNG, ROOT, T, api, check, fails, ids, login, ok, q, run, sec, server, sleep } from './core.mjs';
import { A2 } from './28-canteen-basics.mjs';

export async function steps() {
  sec('Canteen: menu upload');
  {
    const B = ids.beta,
      SB = { token: T.sa, tenant: B }; // imports go to Beta (a clean menu) so Alpha's menu stays as the screens below expect
    const durl = (buf, type = 'text/csv') => `data:${type};base64,${Buffer.from(buf).toString('base64')}`;
    const SAMPLE = fs.readFileSync(path.join(ROOT, 'test/fixtures/canteen-menu-sample.csv')),
      XLSX = fs.readFileSync(path.join(ROOT, 'test/fixtures/menu.xlsx'));
    const FIELDS = ['category', 'name', 'price', 'description', 'is_veg', 'sold_out', 'active', 'sort_order', 'deal_pct', 'deal_kind', 'deal_minutes'];
    // what the dialog does: apply a column mapping { field: column index } to the rows the server read
    const mapRows = (rd, map) => rd.rows.map((r, i) => ({ ...Object.fromEntries(Object.entries(map).map(([f, c]) => [f, r[c]])), row: rd.lines[i] }));
    const byName = rd => Object.fromEntries(FIELDS.map(f => [f, rd.columns.indexOf(f)]).filter(([, c]) => c >= 0));
    await run(
      `INSERT INTO users (id, tenant_id, name, email, role, password_hash, is_active, must_change_pw) SELECT 'u-plain', tenant_id, 'Paul Plain', 'plain@example.com', 'provider', password_hash, 1, 0 FROM users WHERE email='pavan@example.com'`,
    );
    T.plain = await login('plain@example.com', 'Pavan2026ok');
    const readBody = { name: 'menu.csv', data: durl(SAMPLE) },
      impBody = { rows: [{ name: 'X', price: '10', row: 2 }], dry_run: true };
    const ends = [
      ['GET', '/canteen/menu-template.csv'],
      ['GET', '/canteen/menu-sample.csv'],
      ['GET', '/canteen/menu-export.csv'],
      ['POST', '/canteen/menu/read', readBody],
      ['POST', '/canteen/menu/import', impBody],
    ];
    for (const [who, tk] of [
      ['counter staff', T.kavya],
      ['kitchen staff', T.lata],
      ['a provider who is not a manager', T.plain],
    ])
      check(
        `${who} get 403 on all five upload endpoints (the current-menu download too)`,
        (await Promise.all(ends.map(([m, p, b]) => api(p, { token: tk, method: m, body: b })))).every(r => r.status === 403),
      );
    check(
      'no sign-in: 401 on all five',
      (await Promise.all(ends.map(([m, p, b]) => api(p, { method: m, body: b })))).every(r => r.status === 401),
    );
    check(
      'a campus with the canteen off refuses (super admin on Beta)',
      (await Promise.all(ends.map(([m, p, b]) => api(p, { ...SB, method: m, body: b })))).every(r => r.status === 403),
    );
    const tpl = await api('/canteen/menu-template.csv', { token: T.pavan, raw: true }),
      tplText = Buffer.from(await tpl.arrayBuffer()).toString('utf8');
    const tplLines = tplText.slice(1).split(/\r?\n/).filter(Boolean);
    check(
      'the manager downloads the template: UTF-8 with BOM, every field as a column, one example row',
      tpl.status === 200 &&
        /text\/csv/.test(tpl.headers.get('content-type')) &&
        tplText.startsWith('\ufeff') &&
        tplLines[0] === FIELDS.join(',') &&
        tplLines.length === 2 &&
        tplLines[1].split(',').length === FIELDS.length,
      tplText.slice(0, 200),
    );
    const nn = s => String(s).trim().replace(/\s+/g, ' ').toLowerCase(); // the server's one rule for "the same name"
    const sampleNames = SAMPLE.toString('utf8')
      .replace(/^\ufeff/, '')
      .trim()
      .split(/\r?\n/)
      .slice(1)
      .map(l => l.split(',')[1]);
    const ex = await api('/canteen/menu-export.csv', { token: T.pavan, raw: true }),
      exText = Buffer.from(await ex.arrayBuffer()).toString('utf8'),
      exLines = exText.slice(1).split(/\r\n/).filter(Boolean);
    const alphaItems = await q('SELECT name FROM canteen_items WHERE tenant_id=? AND active=1', A2);
    check(
      'the manager downloads the current menu: UTF-8 with BOM, the template columns, one row per item on the menu',
      ex.status === 200 &&
        /text\/csv/.test(ex.headers.get('content-type')) &&
        /attachment/.test(ex.headers.get('content-disposition') || '') &&
        exText.startsWith('\ufeff') &&
        exLines[0] === FIELDS.join(',') &&
        exLines.length - 1 === alphaItems.length &&
        alphaItems.length > 0,
      exText.slice(0, 300),
    );
    const smp = await api('/canteen/menu-sample.csv', { token: T.pavan, raw: true });
    check(
      '…and the sample menu, byte for byte the shipped fixture',
      smp.status === 200 && /attachment/.test(smp.headers.get('content-disposition') || '') && Buffer.from(await smp.arrayBuffer()).equals(SAMPLE),
    );
    const rdA = await ok('the manager reads a file (nothing saved)', '/canteen/menu/read', { token: T.pavan, method: 'POST', body: readBody });
    check(
      '…the sample: 11 columns, 29 rows, file row numbers',
      rdA?.columns?.join() === FIELDS.join() &&
        rdA.rows.length === 29 &&
        rdA.total === 29 &&
        rdA.lines[0] === 2 &&
        rdA.lines[28] === 30 &&
        rdA.rows[6][3] === 'Rice, 2 curries, dal, curd, pickle',
      JSON.stringify(rdA?.columns),
    );
    const dryP = await ok('…and previews it on Alpha', '/canteen/menu/import', {
      token: T.pavan,
      method: 'POST',
      body: { rows: mapRows(rdA, byName(rdA)), dry_run: true },
    });
    const onAlpha = sampleNames.filter(n => alphaItems.some(i => nn(i.name) === nn(n))).length; // e.g. "Masala dosa" and "Tea" from the menu sections: a name is one item across the menu
    check(
      '…a dry run reports without saving (names already on Alpha, in any category, are updates)',
      dryP?.added === 29 - onAlpha &&
        dryP.updated === onAlpha &&
        dryP.rejected.length === 0 &&
        !(await q("SELECT 1 FROM canteen_items WHERE tenant_id=? AND name='Gulab Jamun (2 pcs)'", A2)).length,
      JSON.stringify(dryP),
    );
    await run('UPDATE tenants SET canteen_on=1 WHERE id=?', B); // Beta's canteen on for the imports below (switched off again at the end)
    const cnt = async () => (await q('SELECT count(*)::int n FROM canteen_items WHERE tenant_id=?', B))[0].n;
    const rd = await ok('super admin reads the sample on Beta', '/canteen/menu/read', { ...SB, method: 'POST', body: readBody });
    const rows = mapRows(rd, byName(rd));
    const dry = await ok('dry run', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows, dry_run: true } });
    check(
      '…29 to add in 5 new categories, and nothing changed',
      dry.added === 29 &&
        dry.updated === 0 &&
        dry.categories_created === 5 &&
        (await cnt()) === 0 &&
        !(await q('SELECT 1 FROM canteen_categories WHERE tenant_id=?', B)).length,
      JSON.stringify(dry),
    );
    const imp = await ok('import the sample', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows, dry_run: false } });
    const bm = (await api('/canteen/menu', SB)).data;
    check(
      '…29 items in 5 categories exactly',
      imp.added === 29 &&
        imp.updated === 0 &&
        imp.categories_created === 5 &&
        imp.rejected.length === 0 &&
        (await cnt()) === 29 &&
        bm.categories.length === 5 &&
        bm.categories.reduce((s, c) => s + c.items.length, 0) === 29,
      JSON.stringify(imp),
    );
    const it = n => bm.categories.flatMap(c => c.items).find(i => i.name === n);
    check(
      '…prices, veg, order and deals as in the file',
      it('Chicken Biryani').price_paise === 12000 &&
        it('Chicken Biryani').is_veg === 0 &&
        it('Idli (2 pcs)').is_veg === 1 &&
        it('Plain Dosa').sort_order === 2 &&
        it('Mirchi Bajji (4 pcs)').deal?.kind === 'eod' &&
        it('Mirchi Bajji (4 pcs)').deal.pct === 20 &&
        it('Cold Coffee').deal?.kind === 'flash' &&
        bm.categories.map(c => c.name).join() === 'Breakfast,Meals,Snacks,Beverages,Desserts',
    );
    const imp2 = await ok('importing the same file again', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: rows.map(r => (r.name === 'Tea' ? { ...r, price: '14' } : r)), dry_run: false },
    });
    check(
      '…updates the 29 (same name in the same category), adds none',
      imp2.added === 0 &&
        imp2.updated === 29 &&
        imp2.categories_created === 0 &&
        (await cnt()) === 29 &&
        (await q("SELECT price_paise FROM canteen_items WHERE tenant_id=? AND name='Tea'", B))[0].price_paise === 1400,
      JSON.stringify(imp2),
    );
    // a CSV saved by a spreadsheet: BOM, semicolons, quoted commas, ₹ prices, yes/no veg, own column names
    const semi =
      '\ufeffItem Name;Rate;Veg;Section;Description\r\n"Paneer Roll";₹60;yes;Rolls;"Paneer, onion; mint"\r\nChicken Roll;"₹1,200";NO;Rolls;Big\r\n;;;;\r\nEgg Roll;₹45.50;n;;\r\n';
    const rs = await ok('a semicolon CSV with BOM reads', '/canteen/menu/read', { ...SB, method: 'POST', body: { name: 'Rolls.CSV', data: durl(semi) } });
    check(
      '…headers, quoted commas and ₹ prices as cells, blank rows skipped, row numbers kept',
      rs.columns.join('|') === 'Item Name|Rate|Veg|Section|Description' &&
        rs.rows.length === 3 &&
        rs.rows[0][4] === 'Paneer, onion; mint' &&
        rs.rows[1][1] === '₹1,200' &&
        rs.lines.join() === '2,3,5',
      JSON.stringify(rs),
    );
    const is = await ok('…and imports', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: mapRows(rs, { name: 0, price: 1, is_veg: 2, category: 3, description: 4 }), dry_run: false },
    });
    const rolls = await q(
      "SELECT i.name, i.price_paise, i.is_veg, i.description, c.name cat FROM canteen_items i LEFT JOIN canteen_categories c ON c.id=i.category_id WHERE i.tenant_id=? AND i.name LIKE '%Roll'",
      B,
    );
    const rl = n => rolls.find(r => r.name === n) || {};
    check(
      '…veg yes/NO/n, ₹1,200 = 120000 paise, an empty category = Uncategorised; Chicken Roll (Snacks) is the same item: updated and moved to Rolls',
      is.added === 2 &&
        is.updated === 1 &&
        is.moved === 1 &&
        is.categories_created === 1 &&
        rolls.filter(r => r.name === 'Chicken Roll').length === 1 &&
        rl('Paneer Roll').is_veg === 1 &&
        rl('Paneer Roll').description === 'Paneer, onion; mint' &&
        rl('Chicken Roll').price_paise === 120000 &&
        rl('Chicken Roll').is_veg === 0 &&
        rl('Egg Roll').price_paise === 4550 &&
        rl('Egg Roll').is_veg === 0 &&
        rl('Egg Roll').cat === null,
      JSON.stringify(rolls),
    );
    const tsv = await ok('a tab-separated file reads too', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 'm.csv', data: durl('name\tprice\nVada\t20\n') },
    });
    check('…two columns', tsv.columns.join() === 'name,price' && tsv.rows[0].join() === 'Vada,20');
    const rx = await ok('an Excel file (.xlsx) reads', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 'menu.xlsx', data: durl(XLSX, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') },
    });
    check(
      '…first sheet, a price typed as a number or as text',
      rx.columns.join('|') === 'Section|Item Name|Rate|Veg|Description' &&
        rx.rows.length === 4 &&
        rx.rows[0][2] === '15' &&
        rx.rows[1][2] === '25' &&
        rx.rows[2][2] === '20.5' &&
        rx.rows[3][2] === '₹30' &&
        rx.rows[2][4] === '',
      JSON.stringify(rx),
    );
    const ix = await ok('…and imports', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: mapRows(rx, { category: 0, name: 1, price: 2, is_veg: 3, description: 4 }), dry_run: false },
    });
    check(
      '…Filter Coffee ₹20.50, Egg Puff (Snacks) updated, Samosa updated',
      ix.added === 2 &&
        ix.updated === 2 &&
        (await q("SELECT price_paise FROM canteen_items WHERE tenant_id=? AND name='Filter Coffee'", B))[0]?.price_paise === 2050 &&
        (await q("SELECT price_paise, is_veg FROM canteen_items WHERE tenant_id=? AND name='Egg Puff'", B))[0].is_veg === 0,
      JSON.stringify(ix),
    );
    // bad rows are listed with their row numbers; the good ones still go in
    const badRows = [
      { row: 2, name: '', price: '10' },
      { row: 3, name: 'Bad price', price: 'abc' },
      { row: 4, name: 'Too much off', price: '10', deal_pct: '95', deal_kind: 'discount' },
      { row: 5, name: 'Flash no time', price: '10', deal_pct: '10', deal_kind: 'Flash sale' },
      { row: 6, name: 'Wow deal', price: '10', deal_pct: '10', deal_kind: 'wow' },
      { row: 7, name: 'Maybe veg', price: '10', is_veg: 'maybe' },
      { row: 8, name: 'No price', price: '' },
      {
        row: 9,
        category: 'Extras',
        name: 'Good one',
        price: '₹ 22',
        deal_pct: '15',
        deal_kind: 'End-of-day sale',
        deal_minutes: '30',
        sort_order: '4',
        sold_out: 'yes',
        is_veg: 'Non-Veg',
      },
      { row: 10, category: 'extras', name: 'good ONE', price: '25' },
    ];
    const before = await cnt();
    const bd = await ok('a file with bad rows: preview', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: badRows, dry_run: true } });
    const why = n => bd.rejected.find(r => r.row === n)?.reason || '';
    check(
      '…each bad row rejected with its row number and reason',
      bd.added === 1 &&
        bd.rejected.map(r => r.row).join() === '2,3,4,5,6,7,8,10' &&
        /name/i.test(why(2)) &&
        /price/i.test(why(3)) &&
        /90%/.test(why(4)) &&
        /time/i.test(why(5)) &&
        /discount, flash/i.test(why(6)) &&
        /yes or no/i.test(why(7)) &&
        /price/i.test(why(8)) &&
        /row 9/.test(why(10)) &&
        (await cnt()) === before,
      JSON.stringify(bd),
    );
    const bi = await ok('…import: the good row goes in, the rest are skipped', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: badRows, dry_run: false },
    });
    const g1 = (
      await q("SELECT i.*, c.name cat FROM canteen_items i JOIN canteen_categories c ON c.id=i.category_id WHERE i.tenant_id=? AND i.name='Good one'", B)
    )[0];
    check(
      '…with its deal (label accepted), flags and order',
      bi.added === 1 &&
        bi.rejected.length === 8 &&
        g1?.cat === 'Extras' &&
        g1.price_paise === 2200 &&
        g1.deal_kind === 'eod' &&
        g1.deal_pct === 15 &&
        !!g1.deal_until &&
        g1.sort_order === 4 &&
        g1.sold_out === 1 &&
        g1.is_veg === 0,
      JSON.stringify(g1),
    );
    // the 500-item cap counts what is on the menu plus what the file adds
    const n0 = await cnt();
    await run(
      `INSERT INTO canteen_items (id, tenant_id, name, price_paise, created_at) SELECT 'fill-' || g, ?, 'Filler ' || g, 100, now()::text FROM generate_series(1, ?::int) g`,
      B,
      499 - n0,
    );
    await fails(
      'the menu holds 500 items: a file adding two more to 499 is refused',
      '/canteen/menu/import',
      {
        ...SB,
        method: 'POST',
        body: {
          rows: [
            { row: 2, name: 'One', price: '1' },
            { row: 3, name: 'Two', price: '1' },
          ],
          dry_run: true,
        },
      },
      400,
      '500 items',
    );
    const one1 = await ok('…one more fits', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: [{ row: 2, name: 'One', price: '1' }], dry_run: false },
    });
    check('…500 now', one1.added === 1 && (await cnt()) === 500);
    await run("DELETE FROM canteen_items WHERE tenant_id=? AND (id LIKE 'fill-%' OR name='One')", B);
    await fails(
      'more than 500 rows in one import are refused',
      '/canteen/menu/import',
      { ...SB, method: 'POST', body: { rows: Array.from({ length: 501 }, (_, i) => ({ row: i + 2, name: 'R' + i, price: '1' })), dry_run: true } },
      400,
      '500',
    );
    // files that cannot be read
    await fails(
      'a file with only the header row',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'm.csv', data: durl('\ufeffname,price\r\n') } },
      400,
      'only the header',
    );
    await fails('an empty file', '/canteen/menu/read', { ...SB, method: 'POST', body: { name: 'm.csv', data: durl('') } }, 400, 'empty');
    await fails('a binary file renamed .csv', '/canteen/menu/read', { ...SB, method: 'POST', body: { name: 'menu.csv', data: PNG } }, 400, 'CSV');
    await fails('a broken .xlsx', '/canteen/menu/read', { ...SB, method: 'POST', body: { name: 'menu.xlsx', data: durl('not a workbook') } }, 400, 'Excel');
    await fails(
      'an old .xls file: save as .xlsx or .csv',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'menu.xls', data: durl('x') } },
      400,
      'Save it as .xlsx or .csv',
    );
    await fails('another type (.pdf)', '/canteen/menu/read', { ...SB, method: 'POST', body: { name: 'menu.pdf', data: durl('%PDF') } }, 400, '.csv or .xlsx');
    await fails(
      'more than 500 rows in a file',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'm.csv', data: durl('name,price\n' + 'a,1\n'.repeat(501)) } },
      400,
      '500',
    );
    await fails(
      'a file over 5 MB',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'm.csv', data: durl('name,price\n' + 'x'.repeat(5.5e6)) } },
      400,
      '5 MB',
    );
    // review fixes: a fractional deal, a too-long upload, a wide CSV, two imports at once, and Excel files built to exhaust memory
    const half = await ok('a deal of 0.5% …', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: [{ row: 2, name: 'Half off', price: '10', deal_pct: '0.5', deal_kind: 'discount' }], dry_run: true },
    });
    check('…is rejected (not read as 0, which would clear a deal)', half.added === 0 && /1 to 90/.test(half.rejected[0]?.reason || ''), JSON.stringify(half));
    await fails(
      'an upload over 7 MB is refused before decoding',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'm.csv', data: 'data:text/csv;base64,' + 'A'.repeat(7.5e6) } },
      400,
      '5 MB',
    );
    await fails(
      'a CSV with a 200 KB header of commas',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'm.csv', data: durl('name,price' + ','.repeat(2e5) + '\nVada,20\n') } },
      400,
      'Too many columns',
    );
    await fails(
      'a CSV with 51 named columns',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'm.csv', data: durl(Array.from({ length: 51 }, (_, i) => 'c' + i).join(',') + '\n' + '1,'.repeat(50) + '1\n') } },
      400,
      'Too many columns',
    );
    const par = await ok('a file for two imports at once', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 'p.csv', data: durl('category,name,price\nParallel,P1,10\nParallel,P2,11\nParallel,P3,12\n') },
    });
    const parRows = mapRows(par, byName(par)),
      [pa, pb] = await Promise.all([0, 1].map(() => api('/canteen/menu/import', { ...SB, method: 'POST', body: { rows: parRows, dry_run: false } })));
    const parItems = await q("SELECT i.name FROM canteen_items i JOIN canteen_categories c ON c.id=i.category_id WHERE i.tenant_id=? AND c.name='Parallel'", B);
    check(
      'two imports of the same file at once: its items and its category exactly once',
      pa.status === 200 &&
        pb.status === 200 &&
        pa.data.added + pb.data.added === 3 &&
        parItems.length === 3 &&
        (await q("SELECT count(*)::int n FROM canteen_categories WHERE tenant_id=? AND name='Parallel'", B))[0].n === 1,
      JSON.stringify({ pa: pa.data, pb: pb.data, parItems }),
    );
    const colName = n => {
      let s = '';
      for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
      return s;
    };
    const XT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const mkXlsx = sheet =>
      Buffer.from(
        zipSync({
          // the smallest workbook Excel and the reader accept: one sheet
          '[Content_Types].xml': strToU8(
            '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
          ),
          '_rels/.rels': strToU8(
            `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
          ),
          'xl/workbook.xml': strToU8(
            `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets><sheet name="Menu" sheetId="1" r:id="rId1"/></sheets></workbook>`,
          ),
          'xl/_rels/workbook.xml.rels': strToU8(
            `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
          ),
          'xl/worksheets/sheet1.xml': strToU8(
            `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${sheet}</worksheet>`,
          ),
        }),
      );
    const grid = (nr, nc) => {
      const out = ['<sheetData>'];
      for (let r = 1; r <= nr; r++) {
        out.push(`<row r="${r}">`);
        for (let c = 0; c < nc; c++)
          out.push(r === 1 ? `<c r="${colName(c)}1" t="inlineStr"><is><t>Col ${c + 1}</t></is></c>` : `<c r="${colName(c)}${r}"><v>${r}</v></c>`);
        out.push('</row>');
      }
      out.push('</sheetData>');
      return out.join('');
    };
    const xin = await ok('an .xlsx just inside the limits (50 columns, 500 rows) still reads', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 'big.xlsx', data: durl(mkXlsx(`<dimension ref="A1:${colName(49)}501"/>` + grid(501, 50)), XT) },
    });
    check('…all of it', xin?.columns?.length === 50 && xin.total === 500 && xin.rows[499][49] === '501', JSON.stringify(xin?.columns?.length));
    await fails(
      'an .xlsx with 51 columns',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'wide.xlsx', data: durl(mkXlsx(grid(3, 51)), XT) } },
      400,
      'Too many columns',
    );
    const tall = mkXlsx(
      `<dimension ref="A1:B150000"/><sheetData>${Array.from({ length: 150000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c><c r="B${i + 1}"><v>1</v></c></row>`).join('')}</sheetData>`,
    );
    let t0 = Date.now();
    await fails(
      `an .xlsx with 150,000 rows (${Math.round(tall.length / 1024)} KB) is refused before it is parsed`,
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'tall.xlsx', data: durl(tall, XT) } },
      400,
      'too large',
    );
    check('…quickly', Date.now() - t0 < 4000, `${Date.now() - t0} ms`);
    await fails(
      'an .xlsx whose sheet unpacks to over 10 MB',
      '/canteen/menu/read',
      {
        ...SB,
        method: 'POST',
        body: {
          name: 'fat.xlsx',
          data: durl(mkXlsx(`<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${'x'.repeat(11e6)}</t></is></c></row></sheetData>`), XT),
        },
      },
      400,
      'too large',
    );
    const bomb = mkXlsx('<dimension ref="A1:XFD200000"/><sheetData><row r="200000"><c r="XFD200000" t="inlineStr"><is><t>x</t></is></c></row></sheetData>');
    t0 = Date.now();
    await fails(
      `a ${(bomb.length / 1024).toFixed(1)} KB .xlsx with one cell at XFD200000 is refused`,
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'bomb.xlsx', data: durl(bomb, XT) } },
      400,
      'too large',
    );
    check(
      '…quickly, and the server stays up',
      Date.now() - t0 < 3000 &&
        (await fetch(API + '/health').then(
          r => r.ok,
          () => false,
        )),
      `${Date.now() - t0} ms`,
    );
    const bomb2 = mkXlsx('<sheetData><row r="1"><c r="A1"><v>1</v></c><c r="XFD1"><v>1</v></c></row><row r="2"><c r="A2"><v>1</v></c></row></sheetData>');
    await fails(
      'a sheet with a cell at XFD1 (2 rows): too many columns',
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'bomb2.xlsx', data: durl(bomb2, XT) } },
      400,
      'Too many columns',
    );
    // files that lie about themselves (the review's bypasses): each answers 400 quickly, and the server keeps working afterwards
    const xmlHead = '<?xml version="1.0" encoding="UTF-8"?>',
      NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const book = (sheets, wbSheets, rels) => ({
      // a workbook from its sheets: { 'xl/worksheets/sheet1.xml': xml, … }
      '[Content_Types].xml': strToU8(
        `${xmlHead}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${Object.keys(
          sheets,
        )
          .map(p => `<Override PartName="/${p}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
          .join('')}</Types>`,
      ),
      '_rels/.rels': strToU8(
        `${xmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      ),
      'xl/workbook.xml': strToU8(
        `${xmlHead}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${wbSheets || '<sheet name="Menu" sheetId="1" r:id="rId1"/>'}</sheets></workbook>`,
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        `${xmlHead}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels || `<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>`}</Relationships>`,
      ),
      ...Object.fromEntries(Object.entries(sheets).map(([p, x]) => [p, typeof x === 'string' ? strToU8(x) : x])),
    });
    const ws = data => `${xmlHead}<worksheet xmlns="${NS}"><sheetData>${data}</sheetData></worksheet>`;
    // the central directory says the sheet unpacks to `size` bytes (the reader walks the local headers and unpacks all of it anyway)
    const understate = (zipBuf, name, size) => {
      const b = Buffer.from(zipBuf);
      for (let i = b.indexOf('PK\x01\x02'); i >= 0; i = b.indexOf('PK\x01\x02', i + 4))
        if (b.toString('utf8', i + 46, i + 46 + b.readUInt16LE(i + 28)) === name) b.writeUInt32LE(size, i + 24);
      return b;
    };
    const S1 = 'xl/worksheets/sheet1.xml',
      bombRows = '<row r="1"><c r="A1"><v>1</v></c></row><row r="200000"><c r="XFD200000" t="inlineStr"><is><t>x</t></is></c></row>';
    // 600 MB of one inline string, deflated as it is made (never 600 MB in this process): about 600 KB on disk
    const bigString = () => {
      const out = [];
      const z = new Zip((err, d) => {
        if (err) throw err;
        out.push(d);
      });
      for (const [p, d] of Object.entries(book({}))) {
        const f = new ZipDeflate(p, { level: 9 });
        z.add(f);
        f.push(d, true);
      }
      const f = new ZipDeflate(S1, { level: 9 });
      z.add(f);
      f.push(strToU8(`${xmlHead}<worksheet xmlns="${NS}"><sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>`));
      const mb = strToU8('x'.repeat(1 << 20));
      for (let i = 0; i < 600; i++) f.push(mb);
      f.push(strToU8('</t></is></c></row></sheetData></worksheet>'), true);
      z.end();
      return understate(Buffer.concat(out), S1, 100);
    };
    const hostile = [
      ['(a) one cell at XFD200000, the central directory saying the sheet is 60 bytes', () => understate(zipSync(book({ [S1]: ws(bombRows) })), S1, 60)],
      ['(g) the same cell with single-quoted attributes', () => zipSync(book({ [S1]: ws(bombRows.replaceAll('"', "'")) }))],
      [
        '(j) the same cell written as a character reference (&#88;FD200000)',
        () => zipSync(book({ [S1]: ws(bombRows.replace('r="XFD200000"', 'r="&#88;FD200000"')) })),
      ],
      [
        '(n) a commented-out decoy sheet in workbook.xml',
        () =>
          zipSync(
            book(
              { [S1]: ws(bombRows), 'xl/worksheets/sheet2.xml': ws('<row r="1"><c r="A1" t="inlineStr"><is><t>name</t></is></c></row>') },
              '<!--<sheet name="x" sheetId="9" r:id="rId2"/>--><sheet name="Menu" sheetId="1" r:id="rId1"/>',
              `<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/worksheet" Target="worksheets/sheet2.xml"/>`,
            ),
          ),
      ],
      [
        '(h) 400,000 rows in about 4 MB, the central directory saying 200 bytes',
        () =>
          understate(
            zipSync(
              book({
                [S1]: ws(
                  Array.from({ length: 400000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i + 1}</v></c><c r="B${i + 1}"><v>1</v></c></row>`).join(
                    '',
                  ),
                ),
              }),
              { level: 9 },
            ),
            S1,
            200,
          ),
      ],
      ['(i) a 600 MB inline string in about 600 KB, the central directory saying 100 bytes', bigString],
    ];
    const honest = { name: 'menu.xlsx', data: durl(XLSX, XT) };
    for (const [what, make] of hostile) {
      const f = make();
      await sleep(100); // building (i) blocks for seconds: let the client notice a keep-alive socket the server closed meanwhile
      const t1 = Date.now();
      const r = await api('/canteen/menu/read', { ...SB, method: 'POST', body: { name: 'hostile.xlsx', data: durl(f, XT) } }),
        ms = Date.now() - t1;
      const after =
        (await fetch(API + '/health').then(
          x => x.ok,
          () => false,
        )) && (await api('/canteen/menu/read', { ...SB, method: 'POST', body: honest })).data?.total === 4;
      check(
        `${what} (${Math.round(f.length / 1024)} KB): 400 in under 8 s, then the server still answers and reads a good file`,
        r.status === 400 && /too large/i.test(r.error?.message || '') && ms < 8000 && after,
        `${r.status} ${r.error?.message || ''} ${ms} ms, after: ${after}`,
      );
    }
    const m400 = await ok('a 400-row workbook saved by openpyxl still reads', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 'm400.xlsx', data: durl(fs.readFileSync(path.join(ROOT, 'test/fixtures/menu-400.xlsx')), XT) },
    });
    check('…all 400 rows', m400?.total === 400 && m400.columns.length === 5, JSON.stringify(m400?.columns));
    // round 3: one 10 MB shared string used by 500 cells (copied once per cell on its way back, it was 5 GB), five hostile files at once,
    // and the server's memory after them (production restarts the process at 400 MB)
    const rssMb = () =>
      Math.round(
        +execFileSync('ps', ['-o', 'rss=', '-p', String(server.pid)])
          .toString()
          .trim() / 1024,
      );
    const sstAmp = zipSync(
      {
        ...book(
          {
            [S1]: ws(
              Array.from(
                { length: 10 },
                (_, r) => `<row r="${r + 1}">${Array.from({ length: 50 }, (_, c) => `<c r="${colName(c)}${r + 1}" t="s"><v>0</v></c>`).join('')}</row>`,
              ).join(''),
            ),
          },
          null,
          `<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/>`,
        ),
        'xl/sharedStrings.xml': strToU8(`${xmlHead}<sst xmlns="${NS}" count="1" uniqueCount="1"><si><t>${'x'.repeat(10 * 1024 * 1024 - 200)}</t></si></sst>`),
      },
      { level: 9 },
    );
    await sleep(100);
    let t3 = Date.now();
    await fails(
      `one 10 MB shared string in 500 cells (${Math.round(sstAmp.length / 1024)} KB)`,
      '/canteen/menu/read',
      { ...SB, method: 'POST', body: { name: 'sst.xlsx', data: durl(sstAmp, XT) } },
      400,
      'too large',
    );
    const rssAfter = rssMb();
    check(
      '…quickly; the server still answers and stays under 350 MB',
      Date.now() - t3 < 8000 &&
        (await fetch(API + '/health').then(
          x => x.ok,
          () => false,
        )) &&
        rssAfter < 350,
      `${Date.now() - t3} ms, ${rssAfter} MB`,
    );
    const bombA = durl(hostile[0][1](), XT);
    t3 = Date.now();
    const five = await Promise.all([0, 1, 2, 3, 4].map(() => api('/canteen/menu/read', { ...SB, method: 'POST', body: { name: 'a.xlsx', data: bombA } })));
    check(
      'five hostile files at once: each 400 (read one at a time) or 429 (busy), within 15 s; the server still answers and stays under 350 MB',
      five.every(r => r.status === 400 || (r.status === 429 && /busy/i.test(r.error?.message || ''))) &&
        five.some(r => r.status === 400) &&
        Date.now() - t3 < 15000 &&
        (await fetch(API + '/health').then(
          x => x.ok,
          () => false,
        )) &&
        rssMb() < 350,
      `${five.map(r => r.status).join(',')} in ${Date.now() - t3} ms, ${rssMb()} MB`,
    );
    check('…and a good file reads right after', (await api('/canteen/menu/read', { ...SB, method: 'POST', body: honest })).data?.total === 4);
    // CSV limits count what is kept: blank lines and empty trailing columns are free
    const sampleText = SAMPLE.toString('utf8'),
      [sHead, ...sRows] = sampleText.replace(/\r?\n$/, '').split(/\r?\n/);
    const blanks = await ok('a 29-row CSV followed by 6,000 blank lines reads', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 'b.csv', data: durl(sampleText + '\n'.repeat(6000)) },
    });
    check('…29 rows', blanks?.total === 29 && blanks.columns.length === 11);
    const rows500 = Array.from({ length: 500 }, (_, i) => sRows[i % 29].replace(/^([^,]*),([^,]*),/, `$1,$2 ${i},`) + ','.repeat(200));
    const trail = await ok('a 500-row CSV with 200 empty columns at the end of every row reads', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 't.csv', data: durl([sHead + ','.repeat(200), ...rows500].join('\n')) },
    });
    check('…500 rows, 11 columns', trail?.total === 500 && trail.columns.length === 11, JSON.stringify(trail?.columns?.length));
    // ---- one name, one item across the whole menu (case and spacing ignored); the current menu as a file; the round trip ----
    const act = async n =>
      q(
        'SELECT i.*, c.name cat FROM canteen_items i LEFT JOIN canteen_categories c ON c.id=i.category_id WHERE i.tenant_id=? AND i.active=1 AND lower(i.name)=lower(?) ORDER BY i.created_at, i.id',
        B,
        n,
      );
    const sam0 = (await act('Samosa'))[0],
      catsN = async () => (await q('SELECT count(*)::int n FROM canteen_categories WHERE tenant_id=?', B))[0].n;
    const mv = [{ row: 2, category: 'Desserts', name: '  samosa ', price: '16' }];
    const mvDry = await ok('a file row for "  samosa " under Desserts (Samosa is under Snacks): preview', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: mv, dry_run: true },
    });
    check(
      '…the same item: 0 added, 1 updated, of which 1 moved; nothing saved',
      mvDry.added === 0 && mvDry.updated === 1 && mvDry.moved === 1 && mvDry.rejected.length === 0 && (await act('Samosa'))[0].cat === 'Snacks',
      JSON.stringify(mvDry),
    );
    const mvImp = await ok('…import', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: mv, dry_run: false } });
    const sam1 = await act('Samosa');
    check(
      '…one Samosa, the same id, now under Desserts at ₹16',
      mvImp.added === 0 &&
        mvImp.moved === 1 &&
        sam1.length === 1 &&
        sam1[0].id === sam0.id &&
        sam1[0].created_at === sam0.created_at &&
        sam1[0].cat === 'Desserts' &&
        sam1[0].price_paise === 1600,
      JSON.stringify(sam1),
    );
    const keep = await ok('a matching row with an empty category cell', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: [{ row: 2, category: '', name: 'SAMOSA', price: '17' }], dry_run: false },
    });
    const sam2 = await act('Samosa');
    check(
      '…updates the price and leaves the item in its category',
      keep.updated === 1 && keep.moved === 0 && sam2.length === 1 && sam2[0].cat === 'Desserts' && sam2[0].price_paise === 1700,
      JSON.stringify(sam2),
    );
    const nc0 = await catsN();
    await ok('a matching row under a category that does not exist yet', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: [{ row: 2, category: 'Chaat', name: 'Samosa', price: '17' }], dry_run: false },
    });
    check(
      '…creates the category and moves the item there',
      (await catsN()) === nc0 + 1 && (await act('Samosa')).length === 1 && (await act('Samosa'))[0].cat === 'Chaat',
    );
    const twin = await ok('one file, the same name in two categories (different case and spacing)', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: {
        rows: [
          { row: 2, category: 'Alpha Cat', name: 'Twin Item', price: '5' },
          { row: 3, category: 'Beta Cat', name: ' twin   ITEM', price: '6' },
        ],
        dry_run: true,
      },
    });
    check(
      '…the second row is rejected: same item as row 2',
      twin.added === 1 && twin.rejected.length === 1 && twin.rejected[0].row === 3 && /Same item as row 2/.test(twin.rejected[0].reason),
      JSON.stringify(twin),
    );
    const vp0 = (await act('Veg Puff'))[0];
    await ok('a matching row spelled "veg   PUFF" (repeated spaces)', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: [{ row: 2, name: 'veg   PUFF', price: String(vp0.price_paise / 100) }], dry_run: false },
    });
    check(
      "…updates the same item and stores the file's spelling with the spaces collapsed",
      (await act('veg PUFF')).length === 1 && (await act('veg PUFF'))[0].id === vp0.id && (await act('veg PUFF'))[0].name === 'veg PUFF',
    );
    // Add item and Edit item
    const cats = await q('SELECT id, name FROM canteen_categories WHERE tenant_id=? ORDER BY sort_order', B);
    await fails(
      'Add item: a name already on the menu, in another category, other case and spacing, is refused',
      '/canteen/items',
      { ...SB, method: 'POST', body: { name: ' masala   DOSA ', price: '50', category_id: cats.find(c => c.name === 'Snacks').id } },
      400,
      '"Masala Dosa" is already on the menu',
    );
    check('…and nothing added', (await act('Masala Dosa')).length === 1);
    const same = await Promise.all([0, 1].map(() => api('/canteen/items', { ...SB, method: 'POST', body: { name: 'Same  Time Dish', price: '20' } })));
    const sameRows = await q("SELECT name FROM canteen_items WHERE tenant_id=? AND active=1 AND lower(name) LIKE 'same%time dish'", B);
    check(
      'two Add item requests with the same name at once: one item (spaces collapsed), one 400',
      same
        .map(r => r.status)
        .sort()
        .join() === '200,400' &&
        sameRows.length === 1 &&
        sameRows[0].name === 'Same Time Dish',
      JSON.stringify(sameRows),
    );
    await ok('Add item "Cafe\u0301 Latte" (e + combining accent)', '/canteen/items', {
      ...SB,
      method: 'POST',
      body: { name: 'Cafe\u0301 Latte', price: '40' },
    });
    await fails(
      '…then "Caf\u00e9 latte" (one composed é) is the same name',
      '/canteen/items',
      { ...SB, method: 'POST', body: { name: 'Caf\u00e9 latte', price: '40' } },
      400,
      'is already on the menu',
    );
    const nw = await ok('Add item with a new name works', '/canteen/items', { ...SB, method: 'POST', body: { name: 'Pani Puri', price: '30' } });
    const plain = (await act('Plain Dosa'))[0],
      md = (await act('Masala Dosa'))[0];
    await fails(
      'Edit item: renaming Plain Dosa to "masala dosa" is refused',
      '/canteen/items/' + plain.id,
      { ...SB, method: 'PATCH', body: { name: 'masala dosa' } },
      400,
      'is already on the menu',
    );
    await ok('…saving an item with its own name and a new price works', '/canteen/items/' + md.id, {
      ...SB,
      method: 'PATCH',
      body: { name: 'Masala Dosa', price: '56', category_id: md.category_id, description: md.description, is_veg: true },
    });
    await ok('…a price-only change works', '/canteen/items/' + md.id, { ...SB, method: 'PATCH', body: { price: '57' } });
    await ok('…changing only the capitals of its own name works', '/canteen/items/' + md.id, { ...SB, method: 'PATCH', body: { name: 'MASALA dosa' } });
    check(
      '…one Masala Dosa at ₹57, renamed',
      (await act('Masala Dosa')).length === 1 && (await act('Masala Dosa'))[0].price_paise === 5700 && (await act('Masala Dosa'))[0].name === 'MASALA dosa',
    );
    await api('/canteen/items/' + nw.id, { ...SB, method: 'DELETE' }); // hidden: the name is free again
    const nw2 = await ok("a removed item's name can be used again", '/canteen/items', { ...SB, method: 'POST', body: { name: 'pani puri', price: '32' } });
    await fails(
      '…but bringing the removed one back while the new one is on the menu is refused',
      '/canteen/items/' + nw.id,
      { ...SB, method: 'PATCH', body: { active: true } },
      400,
      'is already on the menu',
    );
    await api('/canteen/items/' + nw2.id, { ...SB, method: 'DELETE' });
    await ok('…once the new one is removed, the old one comes back', '/canteen/items/' + nw.id, { ...SB, method: 'PATCH', body: { active: true } });
    const [r1, r2] = await Promise.all(
      [plain.id, (await act('Upma'))[0].id].map(id => api('/canteen/items/' + id, { ...SB, method: 'PATCH', body: { name: 'Race Dish' } })),
    );
    check(
      'two renames to the same new name at once: one wins, the other is refused',
      [r1.status, r2.status].sort().join() === '200,400' && (await act('Race Dish')).length === 1,
      `${r1.status} ${r2.status}`,
    );
    // the current menu as a file: the template columns, rupees, running deals only, quoted where needed, in menu order
    await run(`UPDATE canteen_items SET description=? WHERE id=?`, 'Hot, "fresh"\nand crisp', (await act('Veg Puff'))[0].id);
    await run(
      `UPDATE canteen_items SET deal_pct=30, deal_kind='flash', deal_until=? WHERE id=?`,
      new Date(Date.now() - 6e4).toISOString(),
      (await act('Coffee'))[0].id,
    ); // ended a minute ago
    const exB = await api('/canteen/menu-export.csv', { ...SB, raw: true }),
      exBuf = Buffer.from(await exB.arrayBuffer()),
      exB_ = exBuf.toString('utf8');
    const exRows = exB_.slice(1).split('\r\n'),
      live = await q('SELECT count(*)::int n FROM canteen_items WHERE tenant_id=? AND active=1', B);
    const lineOf = n => exRows.find(l => l.split(',')[1] === n) || '';
    check(
      'the current menu downloads: BOM, the header, prices in rupees (45.5, 1200, 57)',
      exB.status === 200 &&
        exB_.startsWith('﻿') &&
        exRows[0] === FIELDS.join(',') &&
        /^,Egg Roll,45\.5,/.test(lineOf('Egg Roll')) &&
        /^Rolls,Chicken Roll,1200,/.test(lineOf('Chicken Roll')) &&
        /^Breakfast,MASALA dosa,57,/.test(lineOf('MASALA dosa')),
      exB_.slice(0, 400),
    );
    check('…a comma, quote or newline is quoted', exB_.includes('"Hot, ""fresh""\nand crisp"') && exB_.includes('"Rice, 2 curries, dal, curd, pickle"'));
    check(
      '…a running deal is written, an ended one is not',
      /,20,eod,\d+$/.test(lineOf('Mirchi Bajji (4 pcs)')) && /,1,0,1,\d+,,,$/.test(lineOf('Coffee')),
      lineOf('Mirchi Bajji (4 pcs)') + ' | ' + lineOf('Coffee'),
    );
    const catOrder = (await q('SELECT name FROM canteen_categories WHERE tenant_id=? ORDER BY sort_order, name', B)).map(c => c.name);
    const exCats = exRows
      .slice(1)
      .filter(Boolean)
      .map(l => l.split(',')[0])
      .filter((c, i, a) => a.indexOf(c) === i);
    check(
      '…one row per item on the menu, by category order (no category last), then item order',
      exRows.slice(1).filter(Boolean).length === live[0].n &&
        JSON.stringify(exCats.filter(Boolean)) === JSON.stringify(catOrder.filter(c => exCats.includes(c))) &&
        exCats.indexOf('') === exCats.length - 1,
      JSON.stringify(exCats),
    );
    // the round trip: upload the same bytes; nothing added, nothing rejected, nothing visible changes
    const snap = async () =>
      JSON.stringify(
        await q(
          'SELECT id, created_at, category_id, name, description, price_paise, is_veg, sold_out, active, sort_order, deal_pct, deal_kind, deal_until FROM canteen_items WHERE tenant_id=? ORDER BY id',
          B,
        ),
      );
    const before1 = await snap(),
      cats1 = JSON.stringify(await q('SELECT id, name, sort_order FROM canteen_categories WHERE tenant_id=? ORDER BY id', B));
    const rt = await ok('round trip: the downloaded menu reads back', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 'canteen-menu.csv', data: durl(exBuf) },
    });
    const rtRows = mapRows(rt, byName(rt));
    const rtDry = await ok('…dry run', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: rtRows, dry_run: true } });
    check(
      '…added 0, rejected none, every item updated, none moved',
      rtDry.added === 0 && rtDry.rejected.length === 0 && rtDry.updated === live[0].n && rtDry.moved === 0 && rtDry.categories_created === 0,
      JSON.stringify({ ...rtDry, live: live[0].n }),
    );
    const rtImp = await ok('…import', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: rtRows, dry_run: false } });
    check(
      '…the items (ids, created_at, prices, deals) and categories are exactly as before',
      rtImp.added === 0 &&
        rtImp.rejected.length === 0 &&
        (await snap()) === before1 &&
        JSON.stringify(await q('SELECT id, name, sort_order FROM canteen_categories WHERE tenant_id=? ORDER BY id', B)) === cats1,
    );
    // a deal in a re-uploaded file with the item's own % and type keeps the item's end time, running or ended (an edit in Excel can take a while)
    const mb = (await act('Mirchi Bajji (4 pcs)'))[0],
      cc = (await act('Cold Coffee'))[0],
      iso = ms => new Date(Date.now() + ms).toISOString();
    await run(`UPDATE canteen_items SET deal_pct=20, deal_kind='eod', deal_until=? WHERE id=?`, iso(60 * 6e4), mb.id);
    await run(`UPDATE canteen_items SET deal_pct=10, deal_kind='flash', deal_until=? WHERE id=?`, iso(30 * 6e4), cc.id);
    const exD = Buffer.from(await (await api('/canteen/menu-export.csv', { ...SB, raw: true })).arrayBuffer());
    const mbEnd = iso(50 * 6e4),
      ccEnd = iso(-6e4); // 10 minutes of editing later: Mirchi's sale has 50 minutes left, Cold Coffee's flash sale has ended
    await run('UPDATE canteen_items SET deal_until=? WHERE id=?', mbEnd, mb.id);
    await run('UPDATE canteen_items SET deal_until=? WHERE id=?', ccEnd, cc.id);
    const rdD = await ok('a downloaded menu with two deals, uploaded back after the deals moved on', '/canteen/menu/read', {
      ...SB,
      method: 'POST',
      body: { name: 'm.csv', data: durl(exD) },
    });
    await ok('…import', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: mapRows(rdD, byName(rdD)), dry_run: false } });
    const endOf = async id => (await q('SELECT deal_pct, deal_kind, deal_until FROM canteen_items WHERE id=?', id))[0];
    check(
      '…the same % and type: the running sale keeps its end, the ended one stays ended',
      (await endOf(mb.id)).deal_until === mbEnd && (await endOf(cc.id)).deal_until === ccEnd && (await endOf(cc.id)).deal_pct === 10,
      JSON.stringify([await endOf(mb.id), await endOf(cc.id), mbEnd, ccEnd]),
    );
    await ok('a row with another % for Mirchi Bajji', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: {
        rows: [{ row: 2, name: 'Mirchi Bajji (4 pcs)', price: String(mb.price_paise / 100), deal_pct: '25', deal_kind: 'eod', deal_minutes: '45' }],
        dry_run: false,
      },
    });
    const mb2 = await endOf(mb.id);
    check(
      "…starts a new sale from the file's minutes",
      mb2.deal_pct === 25 && Math.abs(Date.parse(mb2.deal_until) - Date.now() - 45 * 6e4) < 2 * 6e4,
      JSON.stringify(mb2),
    );
    await run('UPDATE canteen_items SET description=? WHERE id=?', '\t=cmd', cc.id); // only a direct database change can store a leading tab
    check(
      'the download guards text starting with a tab as it does = + - @',
      (await (await api('/canteen/menu-export.csv', { ...SB, raw: true })).text()).includes(",'\t=cmd,"),
    );
    await run('UPDATE canteen_items SET description=NULL WHERE id=?', cc.id);
    // names that were on the menu twice before this rule: nothing breaks, nothing is deleted, the oldest one is updated, the preview says so
    await run(
      `INSERT INTO canteen_items (id, tenant_id, name, price_paise, created_at) VALUES ('legacy-a', ?, 'Legacy Twin', 1000, '2020-01-01T00:00:00.000Z'), ('legacy-b', ?, 'legacy  twin', 1100, '2021-01-01T00:00:00.000Z')`,
      B,
      B,
    );
    const catIds = (await q('SELECT id FROM canteen_categories WHERE tenant_id=? ORDER BY sort_order, name', B)).map(c => c.id); // the newer copy in the first category, so it comes first in menu order
    await run("UPDATE canteen_items SET category_id=? WHERE id='legacy-a'", catIds.at(-1));
    await run("UPDATE canteen_items SET category_id=? WHERE id='legacy-b'", catIds[0]);
    const exL = Buffer.from(await (await api('/canteen/menu-export.csv', { ...SB, raw: true })).arrayBuffer()),
      twins = exL
        .toString('utf8')
        .split('\r\n')
        .filter(l => /,legacy\s+twin,/i.test(l));
    check(
      'a name on the menu twice: the download has one row for it, the oldest copy (the one an upload updates)',
      twins.length === 1 && /,Legacy Twin,10,/.test(twins[0]),
      JSON.stringify(twins),
    );
    const beforeL = await snap(),
      rdL = await ok('…uploading that file back', '/canteen/menu/read', { ...SB, method: 'POST', body: { name: 'm.csv', data: durl(exL) } });
    const impL = await ok('…import', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: mapRows(rdL, byName(rdL)), dry_run: false } });
    check(
      '…changes nothing: both copies keep their category and price',
      impL.added === 0 && impL.rejected.length === 0 && (await snap()) === beforeL,
      JSON.stringify(impL),
    );
    const lg = await ok('a menu that already has "Legacy Twin" twice: preview', '/canteen/menu/import', {
      ...SB,
      method: 'POST',
      body: { rows: [{ row: 2, name: 'Legacy Twin', price: '33' }], dry_run: true },
    });
    check(
      '…no error: 1 to update, and a note naming the repeated name',
      lg.updated === 1 && lg.added === 0 && lg.rejected.length === 0 && lg.duplicates?.count === 1 && lg.duplicates.names.join() === 'Legacy Twin',
      JSON.stringify(lg),
    );
    await ok('…import', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: [{ row: 2, name: 'Legacy Twin', price: '33' }], dry_run: false } });
    const lgi = await q("SELECT id, price_paise, active FROM canteen_items WHERE id LIKE 'legacy-%' ORDER BY id");
    check(
      '…the oldest one is updated, the other kept as it was',
      lgi.length === 2 && lgi[0].price_paise === 3300 && lgi[1].price_paise === 1100 && lgi.every(i => i.active === 1),
      JSON.stringify(lgi),
    );
    await ok('…a price-only edit of the newer twin still works', '/canteen/items/legacy-b', { ...SB, method: 'PATCH', body: { price: '12' } });
    await ok('…and saving it with its own name too', '/canteen/items/legacy-b', { ...SB, method: 'PATCH', body: { name: 'legacy  twin', price: '12' } });
    await run("DELETE FROM canteen_items WHERE id LIKE 'legacy-%'");
    // ---- inventory spreadsheets on Beta (a clean inventory): the template with dropdowns, the sample, Upload stock ----
    {
      const { unzipSync, strFromU8 } = await import('fflate'),
        { readSheet } = await import('read-excel-file/node');
      const HEAD = ['Category', 'Item', 'Unit', 'Stock now', 'Minimum level', 'Cost per unit (₹)'],
        XT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      const get = async (p, tk = SB) => {
        const r = await api(p, { ...tk, raw: true });
        return { r, buf: Buffer.from(await r.arrayBuffer()) };
      };
      const tp = await get('/canteen/inventory-template.xlsx'),
        z = unzipSync(new Uint8Array(tp.buf)),
        X = k => (z[k] ? strFromU8(z[k]) : '');
      check(
        'inventory template: an .xlsx (a zip with the workbook, two sheets, styles)',
        tp.r.status === 200 &&
          tp.r.headers.get('content-type') === XT &&
          tp.buf.subarray(0, 2).toString() === 'PK' &&
          [
            '[Content_Types].xml',
            '_rels/.rels',
            'xl/workbook.xml',
            'xl/_rels/workbook.xml.rels',
            'xl/styles.xml',
            'xl/worksheets/sheet1.xml',
            'xl/worksheets/sheet2.xml',
            'xl/sharedStrings.xml',
          ].every(k => z[k]),
        Object.keys(z).join(),
      );
      const wellFormed = xml => {
        const st = [];
        for (const m of xml.replace(/<\?xml[^>]*\?>/, '').matchAll(/<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|<|>/g)) {
          if (m[0] === '<' || m[0] === '>') return false;
          if (m[4]) continue;
          if (m[1]) {
            if (st.pop() !== m[2]) return false;
          } else st.push(m[2]);
        }
        return !st.length;
      };
      check(
        '…every part is well-formed XML',
        Object.keys(z).every(k => wellFormed(X(k))),
        Object.keys(z)
          .filter(k => !wellFormed(X(k)))
          .join(),
      );
      const s1 = X('xl/worksheets/sheet1.xml'),
        wb = X('xl/workbook.xml'),
        lists = X('xl/worksheets/sheet2.xml'),
        sst = X('xl/sharedStrings.xml');
      check(
        '…sheet "Stock" first, "Lists" hidden; a frozen header row in bold',
        /<sheet name="Stock" sheetId="1"/.test(wb) &&
          /<sheet name="Lists" sheetId="2" state="hidden"/.test(wb) &&
          /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/.test(s1) &&
          /<row r="1">(<c r="[A-F]1" t="s" s="1">)/.test(s1) &&
          /<cellXfs count="3"><xf[^>]*\/><xf numFmtId="0" fontId="1"/.test(X('xl/styles.xml')) &&
          /<font><b\/>/.test(X('xl/styles.xml')) &&
          /<cols>(<col [^>]*customWidth="1"\/>){6}<\/cols>/.test(s1),
      );
      check(
        '…real dropdowns: Unit from the units list, Category from the categories list; numbers 0 or more with messages',
        /<dataValidation type="list" allowBlank="1" [^>]*sqref="C2:C501"><formula1>Lists!\$B\$2:\$B\$14<\/formula1>/.test(s1) &&
          /<dataValidation type="list" errorStyle="warning" [^>]*sqref="A2:A501"><formula1>Lists!\$A\$2:\$A\$7<\/formula1>/.test(s1) &&
          ['D', 'E', 'F'].every(c =>
            new RegExp(
              `<dataValidation type="decimal" operator="between" allowBlank="1" showInputMessage="1" showErrorMessage="1" [^>]*prompt="[^"]+" [^>]*error="[^"]+" sqref="${c}2:${c}501"><formula1>0</formula1>`,
            ).test(s1),
          ) &&
          /<dataValidations count="6">/.test(s1) &&
          ['kg', 'litre', 'cylinder', 'Grains', 'Oil &amp; spices', 'Gas &amp; fuel'].every(v => sst.includes(`<t>${v}</t>`)) &&
          /<row r="14">/.test(lists),
        s1.slice(s1.indexOf('<dataValidations'), s1.indexOf('<dataValidations') + 400),
      );
      const grid = await readSheet(tp.buf, 1);
      check(
        '…reads back with read-excel-file: the header and 10 dummy rows, numbers as numbers',
        grid[0].join() === HEAD.join() &&
          grid.length === 11 &&
          grid[1].join() === 'Grains,Rice (sona masoori),kg,50,20,52' &&
          grid.slice(1).every(r => typeof r[3] === 'number' && typeof r[5] === 'number') &&
          grid.some(r => r[1] === 'Gas cylinder (19 kg)' && r[2] === 'cylinder') &&
          grid.some(r => r[1] === 'Milk' && r[2] === 'litre'),
        JSON.stringify(grid.slice(0, 3)),
      );
      const sm = await get('/canteen/inventory-sample.csv'),
        smText = sm.buf.toString('utf8'),
        smLines = smText.slice(1).split('\r\n').filter(Boolean);
      check(
        "the sample CSV: the template's header and the same dummy rows (BOM, CRLF)",
        sm.r.status === 200 &&
          smText.startsWith('﻿') &&
          smLines[0] === HEAD.join(',') &&
          smLines.length === 11 &&
          smLines.slice(1).join('|') ===
            grid
              .slice(1)
              .map(r => r.join(','))
              .join('|'),
        smLines.join(' | '),
      );
      check(
        '…counter staff get 403 on the template and the sample',
        (await get('/canteen/inventory-template.xlsx', { token: T.kavya })).r.status === 403 &&
          (await get('/canteen/inventory-sample.csv', { token: T.kavya })).r.status === 403,
      );
      const csvB = t => ({ name: 'stock.csv', data: 'data:text/csv;base64,' + Buffer.from(t).toString('base64') });
      const pre = b => api('/canteen/inventory/upload/preview', { ...SB, method: 'POST', body: b }),
        imp = b => api('/canteen/inventory/upload/import', { ...SB, method: 'POST', body: b });
      const nInv = async () => (await q('SELECT count(*)::int n FROM canteen_inv_items WHERE tenant_id=?', B))[0].n;
      check('(Beta has no stock yet)', (await nInv()) === 0);
      const p1 = (await pre({ name: 'canteen-inventory-sample.csv', data: 'data:text/csv;base64,' + sm.buf.toString('base64') })).data;
      check(
        'Upload stock: the sample previews as 10 to add in 6 new categories, nothing saved',
        p1?.added === 10 &&
          p1.updated === 0 &&
          p1.unchanged === 0 &&
          p1.refused === 0 &&
          p1.categories_created.length === 6 &&
          p1.rows.every(r => r.action === 'add') &&
          (await nInv()) === 0,
        JSON.stringify(p1),
      );
      const px = (await pre({ name: 'canteen-inventory-template.xlsx', data: `data:${XT};base64,` + tp.buf.toString('base64') })).data;
      check(
        '…the downloaded Excel template previews exactly the same',
        JSON.stringify(px?.rows) === JSON.stringify(p1.rows) && px.added === 10 && px.categories_created.join() === p1.categories_created.join(),
        JSON.stringify(px),
      );
      const i1 = await imp({
        name: 'canteen-inventory-sample.csv',
        data: 'data:text/csv;base64,' + sm.buf.toString('base64'),
        expect: { added: 10, updated: 0, unchanged: 0, refused: 0 },
      });
      const bInv = await q(
        'SELECT i.name, i.unit, i.qty, i.min_qty, i.cost_paise, c.name cat FROM canteen_inv_items i LEFT JOIN canteen_inv_categories c ON c.id=i.category_id WHERE i.tenant_id=? AND i.active=1 ORDER BY i.name',
        B,
      );
      const open = await q("SELECT count(*)::int n FROM canteen_inv_moves WHERE tenant_id=? AND kind='count' AND note='Opening stock'", B);
      check(
        '…import creates the 10 items in their categories, opening stock as counts',
        i1.status === 200 &&
          i1.data.added === 10 &&
          bInv.length === 10 &&
          open[0].n === 10 &&
          bInv.find(i => i.name === 'Sunflower oil')?.cat === 'Oil & spices' &&
          bInv.find(i => i.name === 'Milk').qty === 40 &&
          bInv.find(i => i.name === 'Tea powder (Assam)' || i.name === 'Tea powder').min_qty === 1.5 &&
          bInv.find(i => i.name === 'Gas cylinder (19 kg)').cost_paise === 185000,
        JSON.stringify(bInv),
      );
      const p2 = (await pre({ name: 's.xlsx', data: `data:${XT};base64,` + tp.buf.toString('base64') })).data;
      check('…uploading it again: all 10 unchanged', p2?.unchanged === 10 && p2.added === 0 && p2.updated === 0 && p2.refused === 0, JSON.stringify(p2));
      await fails(
        '…importing a file with nothing to change is refused',
        '/canteen/inventory/upload/import',
        { ...SB, method: 'POST', body: { name: 's.xlsx', data: `data:${XT};base64,` + tp.buf.toString('base64') } },
        400,
        'Nothing to import',
      );
      const changed = smText.replace('Rice (sona masoori),kg,50,20,52', ' rice  (SONA masoori) ,kg,45,20,52');
      const p3 = (await pre(csvB(changed))).data;
      check(
        '…a changed Stock now (name in other case and spacing): 1 update, a count, 9 unchanged',
        p3?.updated === 1 && p3.unchanged === 9 && /stock 50 → 45 kg/.test(p3.rows[0].reason) && p3.rows[0].item === 'Rice (sona masoori)',
        JSON.stringify(p3?.rows?.[0]),
      );
      await fails(
        '…the import checks again: a preview that no longer holds is refused',
        '/canteen/inventory/upload/import',
        { ...SB, method: 'POST', body: { ...csvB(changed), expect: { added: 0, updated: 2, unchanged: 8, refused: 0 } } },
        409,
        'changed since the preview',
      );
      const i3 = await imp({ ...csvB(changed), expect: { added: 0, updated: 1, unchanged: 9, refused: 0 } });
      const mv = await q(
        "SELECT m.qty, m.before_qty, m.after_qty, m.note, m.cost_paise FROM canteen_inv_moves m JOIN canteen_inv_items i ON i.id=m.item_id WHERE m.tenant_id=? AND i.name='Rice (sona masoori)' ORDER BY m.created_at DESC LIMIT 1",
        B,
      );
      check(
        '…import: a count of −5 noted "Upload" (cost of the 5 kg)',
        i3.status === 200 && mv[0]?.qty === -5 && mv[0].before_qty === 50 && mv[0].after_qty === 45 && mv[0].note === 'Upload' && mv[0].cost_paise === 26000,
        JSON.stringify(mv),
      );
      const bh = (await get('/canteen/inventory.csv')).buf.toString('utf8');
      check('…and in the history CSV: Count, -5, 50 → 45, Upload', /,Grains,kg,Count,-5,50,45,260\.00,Upload,/.test(bh), bh.slice(-300));
      const bad = (
        await pre(
          csvB(
            ' category ,ITEM, unit ,stock now,minimum_level,Cost per unit (Rs)\nGrains,Salt,bucket,1,1,20\nGrains,Jaggery,kg,-2,1,60\nGrains,Poha,kg,5,1,40\nGrains, poha ,kg,6,1,40\nGrains,Ragi,kg,,1,30\nGrains,Bajra,Kgs,3,1,abc\nGrains,Semolina,Kgs,3,1,38\n',
          ),
        )
      ).data;
      const why = r => bad.rows.find(x => x.row === r)?.reason || '';
      check(
        '…header names are matched loosely; a bad unit, a negative number, a blank or text number and a name twice are refused with reasons',
        bad?.refused === 5 &&
          bad.added === 2 &&
          /Unit “bucket” is not one we use/.test(why(2)) &&
          /Stock now can't be below 0/.test(why(3)) &&
          /Same item as row 4/.test(why(5)) &&
          /Stock now is empty/.test(why(6)) &&
          /Cost per unit: “abc” is not a number/.test(why(7)) &&
          bad.rows.find(x => x.row === 8)?.action === 'add',
        JSON.stringify(bad),
      );
      await fails(
        '…a file without the needed columns says which are missing',
        '/canteen/inventory/upload/preview',
        { ...SB, method: 'POST', body: csvB('Item,Qty\nRice,5\n') },
        400,
        'Missing: Unit, Minimum level, Cost per unit',
      );
      await fails(
        '…an old .xls is refused as for the menu',
        '/canteen/inventory/upload/preview',
        { ...SB, method: 'POST', body: { name: 'x.xls', data: 'data:application/octet-stream;base64,AAAA' } },
        400,
        '.xls',
      );
      const tp2 = await get('/canteen/inventory-template.xlsx'),
        l2 = strFromU8(unzipSync(new Uint8Array(tp2.buf))['xl/sharedStrings.xml']);
      check(
        "…the template's category list now starts with this campus's categories",
        /<formula1>Lists!\$A\$2:\$A\$7<\/formula1>/.test(strFromU8(unzipSync(new Uint8Array(tp2.buf))['xl/worksheets/sheet1.xml'])) &&
          l2.includes('<t>Oil &amp; spices</t>'),
      );
      await run('DELETE FROM canteen_inv_moves WHERE tenant_id=?', B);
      await run('DELETE FROM canteen_inv_items WHERE tenant_id=?', B);
      await run('DELETE FROM canteen_inv_categories WHERE tenant_id=?', B);
    }
    // ---- the menu template with dropdowns: the sample's columns and rows, and it uploads like the sample CSV ----
    {
      const { unzipSync, strFromU8 } = await import('fflate'),
        { readSheet } = await import('read-excel-file/node'),
        XT = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      const mt = await api('/canteen/menu-template.xlsx', { token: T.pavan, raw: true }),
        mbuf = Buffer.from(await mt.arrayBuffer()),
        mz = unzipSync(new Uint8Array(mbuf)),
        ms1 = strFromU8(mz['xl/worksheets/sheet1.xml']);
      const F = k => String.fromCharCode(65 + FIELDS.indexOf(k));
      check(
        'menu template: an .xlsx with a frozen header and the sample columns',
        mt.status === 200 &&
          mt.headers.get('content-type') === XT &&
          /state="frozen"/.test(ms1) &&
          /<sheet name="Lists" sheetId="2" state="hidden"/.test(strFromU8(mz['xl/workbook.xml'])),
      );
      check(
        '…dropdowns for category, veg, sold out, on the menu and deal type; price a number 0 or more',
        ['category', 'is_veg', 'sold_out', 'active', 'deal_kind'].every(k =>
          new RegExp(`<dataValidation type="list"[^>]*sqref="${F(k)}2:${F(k)}501"><formula1>Lists!`).test(ms1),
        ) &&
          new RegExp(`<dataValidation type="decimal" operator="between"[^>]*sqref="${F('price')}2:${F('price')}501"><formula1>0</formula1>`).test(ms1) &&
          ['Veg', 'Non-veg', 'Yes', 'No', 'flash', 'eod'].every(v => strFromU8(mz['xl/sharedStrings.xml']).includes(`<t>${v}</t>`)),
        ms1.slice(ms1.indexOf('<dataValidations'), ms1.indexOf('<dataValidations') + 300),
      );
      const mg = await readSheet(mbuf, 1);
      check(
        '…reads back with read-excel-file: the sample header and its 29 rows',
        mg[0].join() === FIELDS.join() && mg.length === 30 && mg[7][3] === 'Rice, 2 curries, dal, curd, pickle' && mg[8][4] === 'Non-veg' && mg[1][2] === 30,
        JSON.stringify(mg.slice(0, 2)),
      );
      const rc = await ok('…the sample CSV reads', '/canteen/menu/read', { token: T.pavan, method: 'POST', body: readBody }),
        rxl = await ok('…the template reads', '/canteen/menu/read', {
          token: T.pavan,
          method: 'POST',
          body: { name: 'canteen-menu-template.xlsx', data: durl(mbuf, XT) },
        });
      check(
        '…to the same columns and rows as the sample CSV',
        JSON.stringify([rxl.columns, rxl.rows]) === JSON.stringify([rc.columns, rc.rows]),
        JSON.stringify(rxl.rows[0]) + ' vs ' + JSON.stringify(rc.rows[0]),
      );
      const dc = await ok('…preview the CSV', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: mapRows(rc, byName(rc)), dry_run: true } }),
        dx = await ok('…preview the template', '/canteen/menu/import', { ...SB, method: 'POST', body: { rows: mapRows(rxl, byName(rxl)), dry_run: true } });
      check(
        '…the same preview, nothing refused',
        JSON.stringify(dx) === JSON.stringify(dc) && dx.rejected.length === 0 && dx.added + dx.updated === 29,
        JSON.stringify(dx),
      );
      check('…counter staff get 403 on the menu template', (await api('/canteen/menu-template.xlsx', { token: T.kavya, raw: true })).status === 403);
    }
    await run('UPDATE tenants SET canteen_on=0 WHERE id=?', B);
  }
}
