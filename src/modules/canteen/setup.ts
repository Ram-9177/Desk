import { SAME_ORG, all, now, one, run, tx, uid } from '../../db.ts';
import {
  FEATURES,
  FKEYS,
  HM,
  JOBK,
  JOBS,
  LIVE,
  MAX_KITCHEN,
  MAX_MANAGERS,
  MAX_MENUS,
  MENU_MODES,
  PAY_DEFAULT,
  UPI_ID,
  alsoOf,
  canteenLive,
  canteenName,
  dayOf,
  defaultsOf,
  isOpen,
  menusOf,
  permList,
  permsOf,
  sameSet,
  str,
  timedOf,
  runKey,
  toMin,
} from './core.ts';
import { HttpErr, S, bad, tenantRow, wrap } from './ctx.ts';
import { access, needCan } from './access.ts';
import { forbid } from './receipts.ts';
import { INV, MENU_ANY, menuTick } from './kit.ts';

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
  // ================= canteen desk (signed in) =================
  S.get(
    '/canteen/access',
    wrap(async req => {
      const a = await access(req);
      // canteen-only staff (a canteen job, no ticket team) open straight on the canteen; anyone in a desk team still sees their team's tickets
      const desk = req.user.role !== 'provider' || !a.job || !!(await one('SELECT 1 FROM service_members WHERE user_id=? LIMIT 1', req.user.id));
      return {
        desk,
        can: a.can || {},
        job: a.job || null,
        also: a.also || [],
        roles: a.roles || [],
        setup: a.setup,
        manage: !!a.manage,
        manager: !!a.manager,
        kitchen: !!a.kitchen,
        cook: !!a.cook,
        counter: !!a.counter,
        cashier: !!a.cashier,
        owner: !!a.owner,
        storekeeper: !!a.storekeeper,
        reports: !!a.reports,
        inventory: !!a.inventory,
        rename: !!a.rename,
        on: canteenLive(a.tenant),
        open: a.tenant ? isOpen(a.tenant) : false,
        name: a.tenant ? canteenName(a.tenant) : null,
      };
    }),
  );
  // super admin: switch on for the campus, pick 1–2 desk providers as managers
  S.get(
    '/canteen/setup',
    wrap(async req => {
      if (req.user.role !== 'super_admin') throw forbid();
      if (!req.tenantId) throw bad('Pick a campus first');
      const tn = await tenantRow(req.tenantId);
      return {
        on: !!tn.canteen_on,
        slug: tn.slug,
        name: tn.canteen_name || '',
        default_name: `${tn.name} Canteen`,
        managers: (await all(`SELECT user_id FROM canteen_managers WHERE tenant_id=? AND coalesce(kind,'manager')='manager'`, req.tenantId)).map(
          r => r.user_id,
        ),
        kitchen: (await all(`SELECT user_id FROM canteen_managers WHERE tenant_id=? AND kind='kitchen'`, req.tenantId)).map(r => r.user_id),
        owner: (await all(`SELECT user_id FROM canteen_managers WHERE tenant_id=? AND kind='owner'`, req.tenantId)).map(r => r.user_id),
        counter: (await all(`SELECT user_id FROM canteen_managers WHERE tenant_id=? AND kind='counter'`, req.tenantId)).map(r => r.user_id),
        max_kitchen: MAX_KITCHEN,
        inventory: (await all(`SELECT user_id FROM canteen_managers WHERE tenant_id=? AND kind='inventory'`, req.tenantId)).map(r => r.user_id),
        perms: Object.fromEntries(
          (await all('SELECT user_id, kind, perms, also FROM canteen_managers WHERE tenant_id=?', req.tenantId)).map(r => [r.user_id, permsOf(r)]),
        ),
        also: Object.fromEntries(
          (await all('SELECT user_id, kind, also FROM canteen_managers WHERE tenant_id=? AND also IS NOT NULL', req.tenantId))
            .map(r => [r.user_id, alsoOf(r)])
            .filter(([, l]) => l.length),
        ),
        custom: (await all('SELECT user_id FROM canteen_managers WHERE tenant_id=? AND perms IS NOT NULL', req.tenantId)).map(r => r.user_id),
        features: FEATURES,
        jobs: JOBS,
        providers: await all(
          `SELECT id, name, email FROM users WHERE ${SAME_ORG('tenant_id')} AND role='provider' AND is_active=1 ORDER BY name`,
          req.tenantId,
        ),
        max: MAX_MANAGERS,
      };
    }),
  );
  S.put(
    '/canteen/setup',
    wrap(async req => {
      if (req.user.role !== 'super_admin') throw forbid();
      if (!req.tenantId) throw bad('Pick a campus first');
      const on = !!req.body.on,
        ids = [...new Set((req.body.managers || []).map(String))];
      if (ids.length > MAX_MANAGERS) throw bad(`Pick at most ${MAX_MANAGERS} canteen managers`);
      if (on && !ids.length) throw bad('Pick at least one desk provider as canteen manager');
      const ok = await all(
        `SELECT id FROM users WHERE ${SAME_ORG('tenant_id')} AND role='provider' AND is_active=1 AND id = ANY(?::text[])`,
        req.tenantId,
        ids,
      );
      if (ok.length !== ids.length) throw bad('Canteen managers must be active service providers on this campus');
      // kitchen and counter staff: sent together with the managers (leaving one out keeps that list as it is)
      const list = k => (req.body[k] === undefined ? null : [...new Set((req.body[k] || []).map(String))]);
      const kit = list('kitchen'),
        ctr = list('counter'),
        own = list('owner'),
        inv = list('inventory');
      for (const [l, what] of [
        [kit, 'kitchen staff'],
        [ctr, 'counter staff'],
        [own, 'owners'],
        [inv, 'inventory staff'],
      ] as [any, string][])
        if (l) {
          if (l.length > MAX_KITCHEN) throw bad(`Pick at most ${MAX_KITCHEN} ${what}`);
          const ok2 = await all(
            `SELECT id FROM users WHERE ${SAME_ORG('tenant_id')} AND role='provider' AND is_active=1 AND id = ANY(?::text[])`,
            req.tenantId,
            l,
          );
          if (ok2.length !== l.length) throw bad(`${what[0].toUpperCase() + what.slice(1)} must be active service providers on this campus`);
        }
      const all3 = [...ids, ...(kit || []), ...(ctr || []), ...(own || []), ...(inv || [])];
      if (new Set(all3).size !== all3.length) throw bad('A person can have one canteen job: manager, kitchen staff or counter staff, not both');
      if (!on) {
        const live = (await one(`SELECT count(*) n FROM canteen_orders WHERE tenant_id=? AND status IN ${LIVE}`, req.tenantId)).n; // checked before anything is saved
        if (live)
          throw bad(
            `${live} order${live === 1 ? ' is' : 's are'} still in progress (waiting for payment, in the kitchen or on the way). Finish or reject ${live === 1 ? 'it' : 'them'} first, then switch the canteen off.`,
          );
      }
      const kinds = ['manager', ...(kit ? ['kitchen'] : []), ...(ctr ? ['counter'] : []), ...(own ? ['owner'] : []), ...(inv ? ['inventory'] : [])];
      // a person's own permissions: sent as { userId: [features] }, null = back to the job's defaults; not sent = kept (when the job stays the same)
      const before = Object.fromEntries(
        (await all('SELECT user_id, kind, perms, also FROM canteen_managers WHERE tenant_id=?', req.tenantId)).map(r => [r.user_id, r]),
      );
      const sent = req.body.perms && typeof req.body.perms === 'object' ? req.body.perms : {};
      // other jobs a person also works: sent as { userId: [jobs] }; not sent = kept (when the main job stays the same)
      const alsoSent = req.body.also && typeof req.body.also === 'object' && !Array.isArray(req.body.also) ? req.body.also : {};
      for (const l of Object.values(alsoSent) as any[]) {
        if (l !== null && !Array.isArray(l)) throw bad('Send the other jobs as a list');
        const bad1 = (l || []).find(j => !JOBK.includes(j));
        if (bad1 !== undefined) throw bad(`Unknown canteen job: ${String(bad1).slice(0, 30)}. Pick from ${JOBK.join(', ')}`);
      }
      const alsoFor = (id, kind) =>
        Object.hasOwn(alsoSent, id)
          ? [...new Set((alsoSent[id] || []).filter(j => j !== kind))]
          : before[id] && (before[id].kind || 'manager') === kind
            ? alsoOf(before[id])
            : [];
      const permsFor = (id, kind, also = []) => {
        if (Object.hasOwn(sent, id)) {
          const l = Array.isArray(sent[id]) ? [...new Set(sent[id].filter(f => FKEYS.includes(f)))] : null;
          if (!l) return null;
          if (!l.length) throw bad('Give each person at least one feature, or remove their canteen job');
          // every feature must have a screen to use it on
          const has = (...f) => f.some(x => l.includes(x)),
            menuTab = l.some(f => MENU_ANY.includes(f));
          if (!has('pos', 'orders', 'kitchen', 'reports', ...INV) && !menuTab)
            throw bad('Give at least one screen too: Counter, Orders, Kitchen, Inventory, Menu or Reports');
          if (has('pay', 'reject') && !has('orders')) throw bad('Confirming payments and rejecting are on the Orders screen: give Orders too');
          if (has('ready') && !has('orders', 'kitchen')) throw bad('Mark ready is on the Orders and Kitchen screens: give one of them too');
          if (has('handover') && !has('orders', 'pos')) throw bad('Handing over is on the Orders screen: give Orders (or Counter) too');
          if (has('print_bill') && !has('pos', 'orders')) throw bad('Bills are printed from the Counter and Orders screens: give one of them too');
          if (has('openclose') && !has('orders', 'pos')) throw bad('Open / close is on the Orders and Counter screens: give one of them too');
          if (has('stock') && !has('pos', 'kitchen', 'menu_items'))
            throw bad('Sold out is marked on the Counter, Kitchen or Menu screens: give Counter, Kitchen or Menu items too');
          if (has('reports_csv') && !has('reports')) throw bad('The orders CSV is on the Reports screen: give Reports too');
          return sameSet(l, defaultsOf([kind, ...also])) ? null : JSON.stringify({ v: 2, f: l });
        }
        // a new main job or other jobs: back to the defaults of the jobs they now have
        return before[id] && (before[id].kind || 'manager') === kind && sameSet(alsoOf(before[id]), also) ? before[id].perms : null;
      };
      const rowsIn = [
        [ids, 'manager'],
        [kit || [], 'kitchen'],
        [ctr || [], 'counter'],
        [own || [], 'owner'],
        [inv || [], 'inventory'],
      ].flatMap(([l, k]: [string[], string]) =>
        l.map(id => {
          const al = alsoFor(id, k);
          return [id, k, permsFor(id, k, al), al];
        }),
      ); // checked before anything is changed
      // people whose job list was not sent keep their job; their other jobs (and features) can still change
      const kept = Object.values(before as Obj)
        .filter(r => !kinds.includes(r.kind || 'manager') && !all3.includes(r.user_id))
        .map(r => {
          const k = r.kind || 'manager',
            touch = Object.hasOwn(alsoSent, r.user_id) || Object.hasOwn(sent, r.user_id),
            al = alsoFor(r.user_id, k);
          return [r.user_id, k, touch ? permsFor(r.user_id, k, al) : r.perms, al, touch];
        });
      const hasJob = new Set([...rowsIn, ...kept].map(r => r[0]));
      for (const [id, l] of Object.entries(alsoSent) as [string, any][])
        if ((l || []).length && !hasJob.has(id)) throw bad('Give a person a main canteen job before other jobs they also work');
      // anyone who works as a manager, or has every feature, counts as a manager
      const fullSets = [...rowsIn, ...kept].filter(
        ([, k, pp, al]) => k === 'manager' || al.includes('manager') || FKEYS.every(f => (permList(pp) || defaultsOf([k, ...al])).includes(f)),
      ).length;
      if (fullSets > MAX_MANAGERS) throw bad(`At most ${MAX_MANAGERS} people can have every canteen feature (managers)`);
      await tx(async () => {
        // all or nothing
        await run('UPDATE tenants SET canteen_on=?, canteen_name=? WHERE id=?', on ? 1 : 0, str(req.body.name, 60) || null, req.tenantId);
        if (!on) await run('UPDATE tenants SET canteen_open_day=NULL WHERE id=?', req.tenantId); // switched off: closed too
        await run(`DELETE FROM canteen_managers WHERE tenant_id=? AND coalesce(kind,'manager') = ANY(?::text[])`, req.tenantId, kinds);
        await run('DELETE FROM canteen_managers WHERE tenant_id=? AND user_id = ANY(?::text[])', req.tenantId, all3); // one job each: a new job replaces the old
        const alsoTxt = l => (l.length ? JSON.stringify(l) : null);
        for (const [id, k, pp, al] of rowsIn)
          await run(
            'INSERT INTO canteen_managers (tenant_id, user_id, created_at, kind, perms, also) VALUES (?,?,?,?,?,?)',
            req.tenantId,
            id,
            now(),
            k,
            pp,
            alsoTxt(al),
          );
        for (const [id, , pp, al, touch] of kept)
          if (touch) await run('UPDATE canteen_managers SET perms=?, also=? WHERE tenant_id=? AND user_id=?', pp, alsoTxt(al), req.tenantId, id);
      });
      return {
        on,
        managers: ids,
        kitchen: kit,
        counter: ctr,
        owner: own,
        inventory: inv,
        also: Object.fromEntries([...rowsIn, ...kept].filter(r => r[3].length).map(r => [r[0], r[3]])),
      };
    }),
  );

  // rename: the super admin, the canteen managers and the campus admin (not other providers)
  S.put(
    '/canteen/name',
    wrap(async req => {
      const a = await needCan(req, 'settings_name');
      const name = str(req.body.name, 60);
      if (name && name.length < 2) throw bad('The name is too short');
      await run('UPDATE tenants SET canteen_name=? WHERE id=?', name || null, req.tenantId);
      return { name: canteenName({ ...a.tenant, canteen_name: name || null }) };
    }),
  );
  S.put(
    '/canteen/hours',
    wrap(async req => {
      await needCan(req, 'settings_hours');
      const b = req.body;
      if (b.clear) {
        await run('UPDATE tenants SET canteen_hours=NULL WHERE id=?', req.tenantId);
        return { hours: null };
      }
      if (!HM.test(b.open || '') || !HM.test(b.close || '')) throw bad('Enter opening and closing times');
      if (toMin(b.close) <= toMin(b.open)) throw bad('Closing time must be after opening time');
      const days = [...new Set<number>((b.days || []).map(Number))].filter(d => d >= 0 && d <= 6).sort();
      if (!days.length) throw bad('Pick at least one day');
      const last = Math.max(0, Math.min(120, Math.floor(Number(b.last_order_min) || 0)));
      if (last >= toMin(b.close) - toMin(b.open)) throw bad('The last-order cut-off is longer than the opening hours');
      const h = { open: b.open, close: b.close, days, last_order_min: last };
      await run('UPDATE tenants SET canteen_hours=? WHERE id=?', JSON.stringify(h), req.tenantId);
      return { hours: h };
    }),
  );
  // time menus (Morning, Night …): their times and items. Managers of the timings or of the menu items set them.
  S.put(
    '/canteen/time-menus',
    wrap(async req => {
      const a = await needCan(req, 'settings_hours', 'menu_items'),
        list = Array.isArray(req.body?.menus) ? req.body.menus : null;
      if (!list) throw bad('Send the list of time menus');
      if (list.length > MAX_MENUS) throw bad(`At most ${MAX_MENUS} time menus`);
      const known = new Set((await all('SELECT id FROM canteen_items WHERE tenant_id=?', req.tenantId)).map(r => r.id)),
        old = menusOf(a.tenant),
        names = new Set<any>(),
        out: any[] = [];
      for (const m of list) {
        const name = str(m?.name, 30);
        if (!name) throw bad('Give each time menu a name, like Morning or Night');
        if (names.has(name.toLowerCase())) throw bad(`Two time menus are called ${name}`);
        names.add(name.toLowerCase());
        if (!HM.test(m.from || '') || !HM.test(m.to || '')) throw bad(`Enter the start and end time of the ${name} menu`);
        if (m.from === m.to) throw bad(`The ${name} menu starts and ends at the same time`);
        const items = [...new Set((Array.isArray(m.items) ? m.items : []).map(String))].filter(id => known.has(id));
        if (!items.length) throw bad(`Pick at least one item for the ${name} menu`);
        const mode = MENU_MODES.includes(m.mode) ? m.mode : 'auto';
        out.push({ id: old.some(o => o.id === m.id) ? String(m.id) : uid(), name, from: m.from, to: m.to, items, ...(mode === 'auto' ? {} : { mode }) });
      }
      const tn = { ...a.tenant, canteen_menus: JSON.stringify(out) },
        t = timedOf(tn),
        today = dayOf(tn.timezone);
      // a menu running as it is saved counts as started: saving does not put sold-out items back
      let marks;
      try {
        marks = JSON.parse(a.tenant.canteen_menu_marks || '[]');
      } catch {
        marks = [];
      }
      for (const m of t.now) marks.push(runKey(m, t, today));
      await run(
        'UPDATE tenants SET canteen_menus=?, canteen_menu_marks=? WHERE id=?',
        out.length ? JSON.stringify(out) : null,
        JSON.stringify([...new Set(marks)].slice(-30)),
        req.tenantId,
      );
      return { menus: out, now: t.now };
    }),
  );
  // switch one time menu on or off by hand, or back to its times ('auto'). A menu switched on puts its items back in stock
  // as a start by its times does (once a day); switched off, its items wait until it is switched on or set back to auto.
  S.patch(
    '/canteen/time-menus/:id',
    wrap(async req => {
      const a = await needCan(req, 'settings_hours', 'menu_items'),
        mode = req.body?.mode;
      if (!MENU_MODES.includes(mode)) throw bad('Choose auto, on or off');
      const list = menusOf(a.tenant),
        m = list.find(x => x.id === req.params.id);
      if (!m) throw new HttpErr(404, 'No such time menu');
      if (mode === 'auto') delete m.mode;
      else m.mode = mode;
      await run('UPDATE tenants SET canteen_menus=? WHERE id=?', JSON.stringify(list), req.tenantId);
      const tn = { ...a.tenant, canteen_menus: JSON.stringify(list) };
      await menuTick(tn);
      return { menu: { ...m, mode }, now: timedOf(tn).now };
    }),
  );
  // payments and delivery (same people as the name and timings)
  S.put(
    '/canteen/payments',
    wrap(async req => {
      await needCan(req, 'settings_payments');
      const b = req.body,
        p = {
          cash: true, // cash is always taken at the counter (and only there)
          upi_id: str(b.upi_id, 100),
          upi_name: str(b.upi_name, 60),
          delivery: !!b.delivery,
          delivery_fee: Number(b.delivery_fee) || 0,
          delivery_note: str(b.delivery_note, 120),
          pay_window_min: Math.floor(Number(b.pay_window_min) || 20),
          delivery_blocks: [
            ...new Set(
              (Array.isArray(b.delivery_blocks) ? b.delivery_blocks : String(b.delivery_blocks || '').split('\n')).map(x => str(x, 60)).filter(Boolean),
            ),
          ].slice(0, 100),
          tagline: str(b.tagline, 80),
          delivery_cash: false,
          kot_at_counter: b.kot_at_counter === undefined ? true : !!b.kot_at_counter,
          prep_sla_min: Math.floor(Number(b.prep_sla_min) || 15),
          delivery_sla_min: Math.floor(Number(b.delivery_sla_min) || 20),
          paper: b.paper === '58' ? '58' : '80',
          auto_kot: !!b.auto_kot && !b.kot_at_counter,
          /* KOTs print in one place */ auto_bill: b.auto_bill === undefined ? true : !!b.auto_bill,
          bill_footer: b.bill_footer === undefined ? PAY_DEFAULT.bill_footer : str(b.bill_footer, 120),
        };
      if (p.upi_id && !UPI_ID.test(p.upi_id)) throw bad('Enter a UPI ID like canteen@okhdfcbank');
      if (p.prep_sla_min < 1 || p.prep_sla_min > 180) throw bad('Kitchen target must be 1 to 180 minutes');
      if (p.delivery_sla_min < 1 || p.delivery_sla_min > 180) throw bad('Delivery target must be 1 to 180 minutes');
      if (p.delivery && !p.upi_id) throw bad('Delivery orders are paid by UPI: add the canteen UPI ID first');
      if (p.delivery_fee < 0 || p.delivery_fee > 500) throw bad('Delivery charge must be ₹0 to ₹500');
      if (p.pay_window_min < 5 || p.pay_window_min > 120) throw bad('Time to pay must be 5 to 120 minutes');
      await run('UPDATE tenants SET canteen_pay=? WHERE id=?', JSON.stringify(p), req.tenantId);
      return p;
    }),
  );
}
