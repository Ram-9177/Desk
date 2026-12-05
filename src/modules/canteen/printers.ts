import { canteenName, dayOf, kotRole, payOf, printCfg, sha, stationOn, stations, str, tokenLabel } from './core.ts';
import { all, now, one, run, tx, uid } from '../../db.ts';
import crypto from 'node:crypto';
import { HttpErr, S, app, bad, limit, notFound, tenantRow, wrap } from './ctx.ts';
import { needCan } from './access.ts';
import { pub, withCashier } from './kit.ts';

// ---- kitchen sections and their network printers (Set up → Printers), and the print helper's job queue ----
let PRINT_RETRY_MS, PRINT_CLAIM_MS, PRINT_TRIES; // set in register() below, in the original order
// the first send and 3 retries
const HELPER_ONLINE_MS = 60000;
// a kitchen printer is on the campus network: a private IPv4 address (10.x, 172.16-31.x, 192.168.x, 169.254.x, 127.x) or a local
// name (one word, or ending .local / .lan / .internal / .home.arpa). Slips carry names and notes: they never go to an internet address.
const ipOk = v => {
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(v)) {
    const [a, b] = v.split('.').map(Number);
    if (v.split('.').some(n => +n > 255)) return false;
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return (
    /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(v) ||
    /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.(local|lan|internal|home\.arpa)$/i.test(v)
  );
};
const secFields = (b, partial) => {
  const f: Obj = {};
  if (!partial || b.name !== undefined) {
    f.name = str(b.name, 40).replace(/\s+/g, ' ');
    if (!f.name) throw bad('Section name required, e.g. Biryani');
  }
  if (b.printer_ip !== undefined) {
    const ip = str(b.printer_ip, 120);
    if (ip && !ipOk(ip))
      throw bad(
        "Printer address: the printer's IP on the campus network, like 192.168.1.50 (or its local name, e.g. kitchen-printer.local). Internet addresses are not used: slips carry names and notes.",
      );
    f.printer_ip = ip || null;
  }
  if (b.printer_port !== undefined) {
    const pt = b.printer_port === '' || b.printer_port == null ? 9100 : Math.floor(Number(b.printer_port));
    if (!(pt >= 1 && pt <= 65535)) throw bad('Printer port: 1 to 65535 (usually 9100)');
    f.printer_port = pt;
  }
  if (b.paper !== undefined) {
    if (!['58', '80'].includes(String(b.paper))) throw bad('Paper: 58 or 80 mm');
    f.paper = String(b.paper);
  }
  if (b.active !== undefined) f.active = b.active ? 1 : 0;
  if (Number.isInteger(b.sort_order)) f.sort_order = b.sort_order;
  return f;
};
const insert = async (table, row) => {
  await run(
    `INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(row)
      .map(() => '?')
      .join(',')})`,
    ...Object.values(row),
  );
  return row;
};
const sectionsOf = tid => all('SELECT * FROM canteen_sections WHERE tenant_id=? ORDER BY is_default DESC, sort_order, name', tid);
const secIn = async (req, id) => {
  const x = await one('SELECT * FROM canteen_sections WHERE id=? AND tenant_id=?', id, req.tenantId);
  if (!x) throw notFound();
  return x;
};
// where a section's slips print: its own printer, else the default section's (a section is never dropped)
const printerFor = (secs, id) => {
  const s = secs.find(x => x.id === id),
    d = secs.find(x => x.is_default);
  return s && s.active && s.printer_ip ? s : d && d.active && d.printer_ip ? d : null;
};
const queueJob = (tid, j) =>
  insert('canteen_print_jobs', {
    id: uid(),
    tenant_id: tid,
    status: 'queued',
    tries: 0,
    prints: 0,
    reprint: 0,
    created_at: now(),
    ...j,
    lines: JSON.stringify(j.lines),
  });
// the print helper (no sign-in: the campus print key). It takes up to 10 jobs at a time; one taken but not reported in 2 minutes is given out again
// only wrong keys are counted (a helper polls all day long; a key guesser is stopped after 60 tries an hour from one address)
const helperTenant = async req => {
  const k = String(req.headers['x-print-key'] || '');
  const t = k.length >= 20 ? await one('SELECT * FROM tenants WHERE canteen_print_key_hash=?', sha(k)) : null;
  if (!t) {
    limit('cprint-bad:' + req.ip, 60);
    throw new HttpErr(401, 'UNAUTHORIZED', 'Unknown print key');
  }
  await run('UPDATE tenants SET canteen_print_seen=? WHERE id=?', now(), t.id);
  return t;
};
// A paid order's KOT as one slip per kitchen section (its category's section; none: the default section). A combo prints as its
// parts, each on its own section's slip. Slips are kept with their lines, so a category moved later does not change them.
async function queueKots(tid, o, { reprint = false, only = null }: Obj = {}) {
  // only: a Set of section ids to (re)send
  const tn = await tenantRow(tid);
  if (!tn?.canteen_kot_sections) return 0;
  const secs = await sectionsOf(tid),
    def = secs.find(x => x.is_default);
  if (!def) return 0;
  const lines: any[] = [];
  for (const l of typeof o.items === 'string' ? JSON.parse(o.items) : o.items || []) {
    if (Array.isArray(l.parts) && l.parts.length)
      for (const p of l.parts) lines.push({ id: p.id, name: p.name, qty: p.qty * l.qty, of: l.name, booked: l.booked });
    else lines.push({ id: l.id, name: l.name, qty: l.qty, booked: l.booked });
  }
  if (!lines.length) return 0;
  const where = Object.fromEntries(
    (
      await all(
        'SELECT i.id, c.section_id FROM canteen_items i LEFT JOIN canteen_categories c ON c.id=i.category_id WHERE i.tenant_id=? AND i.id = ANY(?::text[])',
        tid,
        [...new Set(lines.map(l => String(l.id)))],
      )
    ).map(r => [r.id, secs.some(x => x.id === r.section_id) ? r.section_id : def.id]),
  );
  const groups = new Map<any, any>();
  for (const l of lines) {
    const sid = where[l.id] || def.id;
    groups.set(sid, [...(groups.get(sid) || []), l]);
  }
  const at = new Date(o.accepted_at || o.paid_at || Date.now()).toLocaleTimeString('en-IN', {
    timeZone: tn.timezone || 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
  });
  const how =
    o.fulfil === 'delivery'
      ? `Delivery: ${o.deliver_to || ''}`
      : o.service === 'dine_in'
        ? `Dine in${o.table_no ? ` · table ${o.table_no}` : ''}`
        : o.channel === 'counter'
          ? 'Takeaway'
          : 'Pickup';
  for (const [sid, ls] of groups) {
    const x = secs.find(s => s.id === sid);
    if (only && !only.has(sid)) continue;
    await queueJob(tid, {
      order_id: o.id,
      section_id: sid,
      kind: 'kot',
      reprint: reprint ? 1 : 0,
      title: `KOT ${tokenLabel(o.token_no)} · ${x.name}`,
      lines: [
        { t: x.name, center: true, bold: true },
        { t: `KOT ${tokenLabel(o.token_no)}`, big: true, center: true },
        { t: `${at} · ${how}`, center: true },
        { hr: true },
        ...ls.map(l => ({ t: `${l.qty} x ${l.name}${l.of ? ` (${l.of})` : ''}${l.booked ? ' - was out of stock' : ''}`, bold: true })),
        ...(o.note ? [{ hr: true }, { t: `Note: ${o.note}` }] : []),
        { hr: true },
        { t: o.name || '' },
      ],
    });
  }
  return only ? [...groups.keys()].filter(k => only.has(k)).length : groups.size;
}
// after a payment is saved, its slips never turn it into an error (the sale stands; the Kitchen screen can print again)
export const kotsSafe = async (tid, o) => {
  try {
    await queueKots(tid, o);
  } catch (e) {
    console.error('canteen KOT slips', o.id, e.message);
  }
};
// the Kitchen screen: how each order's slips went (latest per section)
export const slipsOf = async (tid, ids) => {
  if (!ids.length) return {};
  const secs = await sectionsOf(tid),
    m: Obj = {};
  for (const j of await all(
    'SELECT DISTINCT ON (order_id, section_id) order_id, section_id, status, error FROM canteen_print_jobs WHERE tenant_id=? AND order_id = ANY(?::text[]) ORDER BY order_id, section_id, created_at DESC',
    tid,
    ids,
  ))
    (m[j.order_id] ||= []).push({ section: secs.find(x => x.id === j.section_id)?.name || 'Kitchen', status: j.status, error: j.error });
  return m;
};

// Runs once at start, in order with the other canteen files (see canteen.js).
export function register() {
  // ---- kitchen sections and their network printers (Set up → Printers), and the print helper's job queue ----
  PRINT_RETRY_MS = Number(process.env.PRINT_RETRY_MS) || 10000;
  PRINT_CLAIM_MS = Number(process.env.PRINT_CLAIM_MS) || 120000;
  PRINT_TRIES = 4;
  S.get(
    '/canteen/printers',
    wrap(async req => {
      const a = await needCan(req, 'settings_print'),
        t = a.tenant;
      const secs = await sectionsOf(req.tenantId),
        cats = await all('SELECT id, name, section_id FROM canteen_categories WHERE tenant_id=? ORDER BY sort_order, name', req.tenantId);
      // per section: slips waiting, and slips still failed (the latest slip of an order for that section; one printed on a reprint is done)
      const counts = await all(
        `SELECT section_id, count(*) FILTER (WHERE status IN ('queued','sent'))::int waiting, count(*) FILTER (WHERE status='failed')::int failed
      FROM (SELECT DISTINCT ON (coalesce(order_id, id), section_id) section_id, status FROM canteen_print_jobs WHERE tenant_id=? ORDER BY coalesce(order_id, id), section_id, created_at DESC) last GROUP BY section_id`,
        req.tenantId,
      );
      return {
        on: !!t.canteen_kot_sections,
        has_key: !!t.canteen_print_key_hash,
        helper: { seen_at: t.canteen_print_seen, online: !!t.canteen_print_seen && Date.now() - Date.parse(t.canteen_print_seen) < HELPER_ONLINE_MS },
        sections: secs.map(x => ({
          ...x,
          is_default: !!x.is_default,
          active: !!x.active,
          ...(counts.find(c => c.section_id === x.id) || { waiting: 0, failed: 0 }),
        })),
        categories: cats,
      };
    }),
  );
  S.post(
    '/canteen/sections',
    wrap(async req => {
      await needCan(req, 'settings_print');
      const f = secFields(req.body || {}, false);
      if ((await one('SELECT count(*)::int n FROM canteen_sections WHERE tenant_id=?', req.tenantId)).n >= 20) throw bad('Up to 20 sections');
      if (await one('SELECT 1 FROM canteen_sections WHERE tenant_id=? AND lower(name)=lower(?)', req.tenantId, f.name))
        throw new HttpErr(409, 'CONFLICT', `There is already a ${f.name} section`);
      const first = !(await one('SELECT 1 FROM canteen_sections WHERE tenant_id=?', req.tenantId));
      return await insert('canteen_sections', {
        id: uid(),
        tenant_id: req.tenantId,
        printer_port: 9100,
        paper: '80',
        active: 1,
        ...f,
        is_default: first ? 1 : 0,
        created_at: now(),
      });
    }),
  );
  S.patch(
    '/canteen/sections/:id',
    wrap(async req => {
      await needCan(req, 'settings_print');
      const x = await secIn(req, req.params.id),
        b = req.body || {},
        f = secFields(b, true);
      if (f.name && (await one('SELECT 1 FROM canteen_sections WHERE tenant_id=? AND lower(name)=lower(?) AND id<>?', req.tenantId, f.name, x.id)))
        throw new HttpErr(409, 'CONFLICT', `There is already a ${f.name} section`);
      if (b.is_default) f.is_default = 1;
      const t = (await one('SELECT canteen_kot_sections FROM tenants WHERE id=?', req.tenantId)).canteen_kot_sections;
      if (t && x.is_default && (f.printer_ip === null || f.active === 0))
        throw bad('Section printers are on: the default section needs its printer. Make another section the default first, or switch section printers off.');
      if (t && f.is_default && !x.is_default && (!(f.printer_ip ?? x.printer_ip) || (f.active ?? x.active) === 0))
        throw bad('Give this section its printer first (the default section prints whatever has no printer)');
      await tx(async () => {
        if (f.is_default) await run('UPDATE canteen_sections SET is_default=0 WHERE tenant_id=?', req.tenantId);
        if (Object.keys(f).length)
          await run(
            `UPDATE canteen_sections SET ${Object.keys(f)
              .map(k => k + '=?')
              .join(',')} WHERE id=?`,
            ...Object.values(f),
            x.id,
          );
      });
      return await one('SELECT * FROM canteen_sections WHERE id=?', x.id);
    }),
  );
  S.delete(
    '/canteen/sections/:id',
    wrap(async req => {
      await needCan(req, 'settings_print');
      const x = await secIn(req, req.params.id);
      const t = (await one('SELECT canteen_kot_sections FROM tenants WHERE id=?', req.tenantId)).canteen_kot_sections,
        rest = (await sectionsOf(req.tenantId)).filter(s => s.id !== x.id);
      if (x.is_default && t && !rest.some(s => s.printer_ip)) throw bad('Section printers are on: switch them off first, or give another section a printer');
      await tx(async () => {
        await run('UPDATE canteen_categories SET section_id=NULL WHERE tenant_id=? AND section_id=?', req.tenantId, x.id);
        await run('DELETE FROM canteen_sections WHERE id=?', x.id);
        if (x.is_default && rest.length) {
          const next = rest.find(s => s.printer_ip) || rest[0];
          await run('UPDATE canteen_sections SET is_default=1 WHERE id=?', next.id);
        }
      });
      return { ok: true };
    }),
  );
  S.put(
    '/canteen/categories/:id/section',
    wrap(async req => {
      await needCan(req, 'settings_print');
      const c = await one('SELECT id FROM canteen_categories WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      if (!c) throw notFound();
      const sid = req.body?.section_id || null;
      if (sid) await secIn(req, sid);
      await run('UPDATE canteen_categories SET section_id=? WHERE id=?', sid, c.id);
      return { ok: true };
    }),
  );
  // section printers on: KOTs print as section slips through the helper (and no longer at the print stations)
  S.put(
    '/canteen/printers',
    wrap(async req => {
      await needCan(req, 'settings_print');
      const on = !!req.body?.on;
      if (on && !(await one("SELECT 1 FROM canteen_sections WHERE tenant_id=? AND is_default=1 AND active=1 AND coalesce(printer_ip,'')<>''", req.tenantId)))
        throw bad('Give the default section its printer first: it prints the items of any section without one');
      await run('UPDATE tenants SET canteen_kot_sections=? WHERE id=?', on ? 1 : 0, req.tenantId);
      return { on };
    }),
  );
  // the helper's key: shown once, kept only as a hash; making a new one stops the old one
  S.post(
    '/canteen/printers/key',
    wrap(async req => {
      await needCan(req, 'settings_print');
      const key = crypto.randomBytes(24).toString('base64url');
      await run('UPDATE tenants SET canteen_print_key_hash=? WHERE id=?', sha(key), req.tenantId);
      return { key };
    }),
  );
  S.post(
    '/canteen/sections/:id/test',
    wrap(async req => {
      const a = await needCan(req, 'settings_print');
      const x = await secIn(req, req.params.id);
      if (!printerFor(await sectionsOf(req.tenantId), x.id)) throw bad('Give this section (or the default section) a printer first');
      const at = new Date().toLocaleString('en-IN', { timeZone: a.tenant.timezone || 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
      await queueJob(req.tenantId, {
        section_id: x.id,
        kind: 'test',
        title: `Test print · ${x.name}`,
        lines: [
          { t: 'Test print', big: true, center: true },
          { t: `${canteenName(a.tenant)} · ${x.name}`, center: true },
          { hr: true },
          { t: at },
          { t: 'If you can read this, the printer works.' },
        ],
      });
      return { ok: true };
    }),
  );
  app.get(
    '/api/canteen-print/jobs',
    wrap(async req => {
      const t = await helperTenant(req),
        n = now(),
        stale = new Date(Date.now() - PRINT_CLAIM_MS).toISOString();
      const jobs = await all(
        `UPDATE canteen_print_jobs SET status='sent', claimed_at=?, tries=tries+1, reprint=CASE WHEN status='sent' THEN 1 ELSE reprint END
      WHERE id IN (SELECT id FROM canteen_print_jobs WHERE tenant_id=? AND ((status='queued' AND (next_at IS NULL OR next_at<=?)) OR (status='sent' AND claimed_at<?)) ORDER BY created_at LIMIT 10 FOR UPDATE SKIP LOCKED)
      RETURNING *`,
        n,
        t.id,
        n,
        stale,
      );
      if (!jobs.length) return [];
      const secs = await sectionsOf(t.id),
        out: any[] = [];
      for (const j of jobs.sort((x, y) => x.created_at.localeCompare(y.created_at))) {
        const p = printerFor(secs, j.section_id);
        if (!p) {
          await run("UPDATE canteen_print_jobs SET status='failed', error=? WHERE id=?", 'No printer for this section or the default section', j.id);
          continue;
        }
        out.push({
          id: j.id,
          title: j.title,
          ip: p.printer_ip,
          port: p.printer_port || 9100,
          paper: p.paper || '80',
          lines: JSON.parse(j.lines),
          reprint: !!(j.reprint || j.prints > 0),
        });
      }
      return out;
    }),
  );
  app.post(
    '/api/canteen-print/jobs/:id',
    wrap(async req => {
      const t = await helperTenant(req),
        j = await one('SELECT * FROM canteen_print_jobs WHERE id=? AND tenant_id=?', req.params.id, t.id);
      if (!j) throw notFound();
      const okd = !!req.body?.ok,
        err = str(req.body?.error, 300) || 'Could not print',
        n = now();
      // only a job still out with a helper takes a report (a late one, after it was given out again and printed, changes nothing)
      if (j.status !== 'sent' && !(okd && j.status !== 'printed')) return { ok: true, stale: true };
      if (okd) await run("UPDATE canteen_print_jobs SET status='printed', prints=prints+1, printed_at=?, error=NULL WHERE id=?", n, j.id);
      else if (j.tries < PRINT_TRIES)
        await run(
          "UPDATE canteen_print_jobs SET status='queued', error=?, next_at=? WHERE id=? AND status='sent'",
          err,
          new Date(Date.now() + PRINT_RETRY_MS).toISOString(),
          j.id,
        );
      else await run("UPDATE canteen_print_jobs SET status='failed', error=? WHERE id=? AND status='sent'", err, j.id);
      if (j.section_id)
        await run('UPDATE canteen_sections SET last_status=?, last_error=?, last_at=? WHERE id=?', okd ? 'ok' : 'error', okd ? null : err, n, j.section_id);
      return { ok: true };
    }),
  );
  // Print KOT again (Kitchen screen): with section printers on, the order's section slips go again, marked REPRINT
  S.post(
    '/canteen/orders/:id/kot',
    wrap(async req => {
      const a = await needCan(req, 'kitchen', 'print_bill');
      const o = await one('SELECT * FROM canteen_orders WHERE id=? AND tenant_id=?', req.params.id, req.tenantId);
      if (!o) throw notFound();
      if (!a.tenant.canteen_kot_sections) throw bad('Section printers are off: print the KOT from this screen');
      if (o.pay_status !== 'paid') throw bad('A KOT is printed once the order is paid');
      // after a printer failed: only the failed slips again (the cooks of the sections that printed are not asked twice); else every slip
      const failed = new Set(
        (await all('SELECT DISTINCT ON (section_id) section_id, status FROM canteen_print_jobs WHERE order_id=? ORDER BY section_id, created_at DESC', o.id))
          .filter(j => j.status === 'failed')
          .map(j => j.section_id),
      );
      return { slips: await queueKots(req.tenantId, o, { reprint: true, only: failed.size ? failed : null }) };
    }),
  );
  // a print station's queue: the bills and KOTs this computer should print now. role = counter or kitchen; since = when it became a station
  S.get(
    '/canteen/print/queue',
    wrap(async req => {
      const role = req.query.role === 'kitchen' ? 'kitchen' : 'counter',
        a = await needCan(req, ...(role === 'kitchen' ? ['kitchen', 'print_bill'] : ['print_bill']));
      stations.set(req.tenantId + ':' + role, Date.now());
      const pr = payOf(a.tenant),
        kr = kotRole(pr, req.tenantId),
        day = dayOf(a.tenant.timezone);
      const since = new Date(Math.max(Date.parse(req.query.since) || Date.now(), Date.now() - 6 * 3600e3)).toISOString(); // a station prints what came after it was switched on (by the server's clock; never more than 6 hours back)
      const bills =
        role === 'counter'
          ? await all(
              `SELECT * FROM canteen_orders WHERE tenant_id=? AND pay_status='paid' AND status NOT IN ('rejected','cancelled') AND (bill_ask=1 OR (? AND coalesce(bill_prints,0)=0 AND paid_at >= ?)) ORDER BY paid_at LIMIT 10`,
              req.tenantId,
              !!pr.auto_bill,
              since,
            )
          : [];
      const autoKot = role === 'kitchen' ? pr.auto_kot : pr.kot_at_counter && !pr.auto_kot;
      const kots =
        !a.tenant.canteen_kot_sections && (kr === role || autoKot)
          ? await all(
              `SELECT * FROM canteen_orders WHERE tenant_id=? AND status IN ('accepted','ready','out','collected') AND ((kot_ask=1 AND ?) OR (? AND status='accepted' AND coalesce(kot_prints,0)=0 AND accepted_at >= ?)) ORDER BY accepted_at LIMIT 10`,
              req.tenantId,
              kr === role,
              !!autoKot,
              since,
            )
          : [];
      const withC = await withCashier([...bills, ...kots]);
      return {
        name: canteenName(a.tenant),
        print: printCfg(pr, a.tenant),
        day,
        jobs: [...bills.map(o => ({ kind: 'bill', order: pub(withC.find(x => x.id === o.id) || o) })), ...kots.map(o => ({ kind: 'kot', order: pub(o) }))],
        since,
        other: { counter: stationOn(req.tenantId, 'counter'), kitchen: stationOn(req.tenantId, 'kitchen') },
        kot_to: pr.auto_kot ? 'kitchen' : pr.kot_at_counter ? 'counter' : 'none',
      };
    }),
  );
  // the cashier's shift: what this person took today (cash drawer check)
  S.get(
    '/canteen/shift',
    wrap(async req => {
      const a = await needCan(req, 'pos', 'pay'),
        day = dayOf(a.tenant.timezone);
      const rows = (
        await all(
          `SELECT * FROM canteen_orders WHERE tenant_id=? AND paid_by=? AND pay_status='paid' AND paid_at > ?`,
          req.tenantId,
          req.user.id,
          new Date(Date.now() - 40 * 3600e3).toISOString(),
        )
      ).filter(o => dayOf(a.tenant.timezone, new Date(o.paid_at)) === day); // paid today, whatever day it was ordered
      const keep = rows.filter(o => o.status !== 'rejected'),
        refunds = rows.filter(o => o.status === 'rejected');
      return {
        day,
        orders: keep.length,
        cash_paise: keep.filter(o => o.pay_mode !== 'upi').reduce((s, o) => s + o.total_paise, 0),
        upi_paise: keep.filter(o => o.pay_mode === 'upi').reduce((s, o) => s + o.total_paise, 0),
        counter_orders: keep.filter(o => o.channel === 'counter').length,
        refunds_paise: refunds.reduce((s, o) => s + o.total_paise, 0),
      };
    }),
  );
}
