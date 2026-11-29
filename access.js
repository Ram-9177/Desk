// Settings → Roles & access: every app's permissions in one place, read from the same rules each app enforces.
//   RBAC (who): each app's roles and what each role can do (the desk's admin features, the canteen's jobs and their actions,
//     Leads, AI Mail, Food scores, Accounts' roles and permissions).
//   ABAC (where / under which conditions): which apps are on for this campus, and each person's own scope
//     (their teams, their mailboxes, their canteen jobs, their Accounts colleges).
// Read-only here, except the campus switches (super admin, the same rule as Tenants → Features): every change is made where it
// already lives (People, Canteen → Set up, Leads → Set up, Mail → Settings, Settings → Accounts access), so there is one rule each.
import { ADMIN_FEATURES, CAMPUS_FEATURES, campusOn, featuresOff } from './public/shared.js';
import { FEATURES as CANTEEN_FEATURES, JOBS as CANTEEN_JOBS } from './canteen.js';

const CANTEEN_JOB_NAMES = { manager: 'Manager', counter: 'Counter', kitchen: 'Kitchen', owner: 'Owner', inventory: 'Store' };
const jsonList = v => { try { const x = JSON.parse(v || 'null'); return Array.isArray(x) ? x : x && Array.isArray(x.f) ? x.f : null; } catch { return null; } };

export function accessOverview({ S, wrap, may, bad, one, all, tenantRow, accountsOn }) {
  const exists = async rel => !!(await one('SELECT to_regclass(?) r', rel))?.r;

  S.get('/access/overview', may('people'), wrap(async req => {
    const tid = req.tenantId; if (!tid) throw bad('Pick a campus first');
    const tn = await tenantRow(tid), sa = req.user.role === 'super_admin';
    const mailOn = await exists('mail.user_roles'), accOn = accountsOn() && await exists('accounts.users');
    const food = await one("SELECT id, name FROM services WHERE tenant_id=? AND is_active=1 AND form_schema::jsonb->>'form_type'='food' LIMIT 1", tid);
    const college = accOn ? (await (await import('./accounts/desk.js')).campusCollegeOf(tn)).college : null; // as Settings → Accounts access works it out

    // ---- where: the apps of this campus (ABAC) ----
    const apps = [
      { key: 'desk', name: 'Tickets', on: true, why: 'Always on', fixed: true },
      { key: 'canteen', name: 'Canteen & food', on: campusOn(tn, 'canteen'), switch: 'canteen', why: CAMPUS_FEATURES.find(f => f[0] === 'canteen')[2] },
      { key: 'food', name: 'Food scores', on: campusOn(tn, 'canteen') && !!food, why: food ? `Ratings for ${food.name}` : 'Needs a service whose form type is Food (Services)', link: '#/c/services' },
      { key: 'notices', name: 'Notice board', on: campusOn(tn, 'notices'), switch: 'notices', why: CAMPUS_FEATURES.find(f => f[0] === 'notices')[2] },
      { key: 'policies', name: 'Policies', on: campusOn(tn, 'policies'), switch: 'policies', why: CAMPUS_FEATURES.find(f => f[0] === 'policies')[2] },
      { key: 'leads', name: 'Leads', on: !!tn.leads_on, why: 'Enquiries from the WhatsApp bot for tele-callers (switched in Leads → Set up)', link: '#/c/leads' },
      mailOn && { key: 'mail', name: 'AI Mail', on: campusOn(tn, 'mail'), switch: 'mail', optIn: true, why: CAMPUS_FEATURES.find(f => f[0] === 'mail')[2] },
      accOn && { key: 'accounts', name: 'Accounts', on: true, why: college ? `Voucher system · this campus is ${college.toUpperCase()}` : 'Voucher system · campus not matched to a college yet', link: '#/c/acc-access' },
    ].filter(Boolean);

    // ---- who: each app's roles × what they can do (RBAC) ----
    const roles = [
      { app: 'desk', name: 'Tickets & admin', cols: ['Super admin', 'Campus admin', 'Provider'], note: 'A campus admin has each of these unless the super admin turned it off for them (People → Edit → Features).',
        rows: [['Work tickets of their teams', [1, 1, 1]], ['See and work every ticket of the campus', [1, 1, 0]],
          ...ADMIN_FEATURES.map(([k, l]) => [l, [1, 'each', 0], k]), ['Tenants and campus switches', [1, 0, 0]]] },
      { app: 'canteen', name: 'Canteen', cols: Object.values(CANTEEN_JOB_NAMES), note: 'Campus and super admins can do all of it. A person can also be given their own set (Canteen → Set up → People).',
        rows: CANTEEN_FEATURES.map(([k, l, g]) => [l, Object.keys(CANTEEN_JOB_NAMES).map(j => CANTEEN_JOBS[j].includes(k) ? 1 : 0), g]) },
      { app: 'leads', name: 'Leads', cols: ['Campus admin', 'Tele-caller'], rows: [['Set up, import, assign, reports', [1, 0]], ['Their own call list: call, WhatsApp, log the outcome', [1, 1]], ['Every lead of the campus', [1, 0]]] },
      { app: 'food', name: 'Food scores', cols: ['Admins', 'Food team', 'Others'], rows: [['Food dashboard and reports', [1, 1, 0]], ['Food settings (meals, places, tags)', [1, 0, 0]]] },
      mailOn && { app: 'mail', name: 'AI Mail', cols: ['Mail admin', 'Mail manager', 'Nodal officer', 'Escalation', 'Member'], note: 'Officers and members see only their own mailboxes, and only once a mailbox is live.',
        rows: [['Microsoft 365, AI keys and budget', [1, 0, 0, 0, 0]], ['Mailboxes, officers, templates (campus)', [1, 1, 0, 0, 0]], ['Every mailbox of the campus', [1, 1, 0, 0, 0]],
          ['Reply and close their mailboxes\' mail', [1, 1, 1, 1, 0]], ['Escalations and reminders', [1, 1, 0, 1, 0]], ['Read / reply as a member (viewer · replier · HR)', [1, 1, 1, 1, 1]]] },
    ].filter(Boolean);
    if (accOn) { const { ROLES, PERMISSIONS } = await import('./accounts/rbac.js');
      roles.push({ app: 'accounts', name: 'Accounts', cols: ROLES.map(r => r[1]), note: 'Defaults for each role; each person\'s permissions and colleges are set in Settings → Accounts access.',
        rows: PERMISSIONS.map(([k, l, g]) => [l, ROLES.map(r => r[3].includes(k) ? 1 : 0), g]) }); }

    // ---- people: what each person of the campus has, app by app ----
    const people = await all('SELECT id, name, email, role, is_active, perm_off FROM users WHERE tenant_id=? ORDER BY is_active DESC, role DESC, name', tid);
    const ids = people.map(p => p.id), byUser = (rows, k = 'user_id') => rows.reduce((m, r) => ((m[r[k]] ||= []).push(r), m), {});
    const teams = byUser(await all('SELECT m.user_id, s.name, s.form_schema FROM service_members m JOIN services s ON s.id=m.service_id WHERE s.tenant_id=? AND s.is_active=1 ORDER BY s.name', tid));
    const cant = byUser(await all('SELECT user_id, kind, perms, also FROM canteen_managers WHERE tenant_id=?', tid));
    const callers = new Set((await all('SELECT user_id FROM lead_callers WHERE tenant_id=?', tid)).map(r => r.user_id));
    let mailRole = {}, mailBox = {};
    if (mailOn && ids.length) {
      mailRole = Object.fromEntries((await all('SELECT user_id, role FROM mail.user_roles WHERE user_id = ANY(?::text[])', ids)).map(r => [r.user_id, r.role]));
      mailBox = byUser(await all(`SELECT o.user_id, o.role, c.address FROM mail.mailbox_officers o JOIN mail.channels c ON c.id=o.channel_id WHERE c.tenant_id=?
        UNION ALL SELECT m.user_id, m.role, c.address FROM mail.channel_members m JOIN mail.channels c ON c.id=m.channel_id WHERE c.tenant_id=?`, tid, tid));
    }
    let acc = {};
    if (accOn && ids.length) acc = Object.fromEntries((await all("SELECT desk_user_id, role, custom_role, permissions, college_access, status FROM accounts.users WHERE desk_user_id = ANY(?::text[]) AND status='active'", ids))
      .map(r => [r.desk_user_id, { role: r.custom_role === 'head' ? 'head' : r.role, perms: String(r.permissions || '').split(',').filter(Boolean).length, colleges: String(r.college_access || '').split(',').filter(Boolean) }]));

    const out = people.map(p => {
      const admin = p.role !== 'provider', off = featuresOff(p), t = teams[p.id] || [];
      const isFood = t.some(x => { try { return JSON.parse(x.form_schema || '{}').form_type === 'food'; } catch { return false; } });
      const c = (cant[p.id] || [])[0], jobs = c ? [c.kind || 'manager', ...(jsonList(c.also) || [])] : [], own = c ? jsonList(c.perms) : null;
      const boxes = mailBox[p.id] || [];
      const cell = {
        desk: { label: p.role === 'tenant_admin' ? (off.length ? `Admin · ${ADMIN_FEATURES.length - off.length} of ${ADMIN_FEATURES.length}` : 'Admin') : t.length ? 'Provider' : 'No team', detail: admin ? (off.length ? 'Turned off: ' + ADMIN_FEATURES.filter(f => off.includes(f[0])).map(f => f[1]).join(', ') : 'Every admin feature') : t.map(x => x.name).join(', ') || 'In no team yet', tone: admin ? 'violet' : t.length ? 'blue' : 'slate', link: '#/c/users' },
        canteen: admin ? { label: 'All', detail: 'Admins run every part of the canteen', tone: 'green', link: '#/c/canteen' }
          : c ? { label: jobs.map(j => CANTEEN_JOB_NAMES[j] || j).join(' + '), detail: own ? `Own set: ${own.length} of ${CANTEEN_FEATURES.length} actions` : 'Their jobs\' defaults', tone: 'green', link: '#/c/canteen' } : null,
        food: admin ? (p.role === 'tenant_admin' && off.includes('food') ? null : { label: 'All', detail: 'Dashboard and settings', tone: 'green', link: '#/c/food' }) : isFood ? { label: 'Food team', detail: 'Dashboard', tone: 'green', link: '#/c/food' } : null,
        leads: admin ? { label: 'Admin', detail: 'Set up and every lead', tone: 'violet', link: '#/c/leads' } : callers.has(p.id) ? { label: 'Tele-caller', detail: 'Their call list', tone: 'blue', link: '#/c/leads' } : null,
        mail: !mailOn ? undefined : mailRole[p.id] === 'admin' ? { label: 'Mail admin', tone: 'violet', link: '#/c/mail' } : mailRole[p.id] === 'manager' || (p.role === 'tenant_admin' && !off.includes('mail')) ? { label: 'Manager', detail: 'Every mailbox', tone: 'violet', link: '#/c/mail' }
          : boxes.length ? { label: [...new Set(boxes.map(b => ({ nodal: 'Nodal', escalation: 'Escalation', viewer: 'Viewer', replier: 'Replier', hr: 'HR' })[b.role] || b.role))].join(' + '), detail: [...new Set(boxes.map(b => b.address))].join(', '), tone: 'blue', link: '#/c/mail' } : null,
        accounts: !accOn ? undefined : acc[p.id] ? { label: { user: 'User', admin: 'Admin', head: 'Head' }[acc[p.id].role], detail: `${acc[p.id].perms} permissions · ${acc[p.id].colleges.map(x => x.toUpperCase()).join(', ')}`, tone: { user: 'blue', admin: 'green', head: 'violet' }[acc[p.id].role], link: '#/c/acc-access' } : null,
      };
      return { id: p.id, name: p.name, email: p.email, role: p.role, is_active: p.is_active, cells: cell };
    });
    return { campus: { id: tn.id, name: tn.name, features_off: tn.features_off, features_on: tn.features_on }, superAdmin: sa, apps, roles, people: out,
      columns: apps.filter(a => a.key !== 'policies' && a.key !== 'notices').map(a => ({ key: a.key, name: a.name, on: a.on })) };
  }));
}
