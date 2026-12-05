import crypto from 'node:crypto';
import { uid, now, one, run, insert, hashPw, SAME_ORG } from '../db.ts';
import { getSettings, setSetting, mailConfig, cleanBase } from '../lib/mailer.ts';
import { isEmail, DEFAULT_HOURS } from '../../public/shared.js';
import fs from 'node:fs';
import path from 'node:path';
import { BASE, ROOT, SECRET } from '../core/app.ts';
import { UNIVERSITY, notify, staffVars } from '../core/notify.ts';
import { leaveTeams } from '../core/sign-in.ts';
import { OWNER, tempPw } from '../core/auth.ts';
import { cleanSchema } from '../desk/domain.ts';

// also served at the root, e.g. https://stmarys-desk.supercxo.ai
// Super admins on every start (deploy):
//   OWNER (built in, sriram@smru.edu.in; OWNER_EMAIL in .env overrides it, empty turns it off) and SUPER_ADMIN_EMAIL from .env.
//   An existing account is simply made an active super admin (password unchanged). A missing one is created with a temporary password that is
//   emailed to it AND written to this server's log (pm2 logs), so it can sign in even when email is not working yet; the first
//   sign-in must choose a new password. An account that already is an active super admin is left alone.
//   SUPER_ADMIN_PASSWORD (optional) is used as SUPER_ADMIN_EMAIL's temporary password instead, applied once per email + password.
async function ensureSuperAdmin(email, envPw = '') {
  if (!isEmail(email)) return console.log(`"${email}" is not an email address; no super admin set up for it.`);
  if (envPw && envPw.length < 10)
    return console.log(`SUPER_ADMIN_PASSWORD is shorter than 10 characters; leave it out to have a temporary password generated for ${email}.`);
  const u = await one('SELECT * FROM users WHERE lower(email)=lower(?)', email),
    isSa = u?.role === 'super_admin' && u.is_active;
  const mark = crypto.createHmac('sha256', SECRET).update(`${email.toLowerCase()}\n${envPw}`).digest('hex');
  if (envPw ? getSettings().super_admin_env === mark : isSa)
    return console.log(`Super admin ${email}: already set up. To get a new temporary password (shown here and emailed): npm run add-super-admin -- ${email}`);
  // the owner's account already exists (e.g. as a campus admin) with a password they chose themselves: it becomes a super
  // admin and keeps that password. A password someone else issued (a new or reset account that never signed in and chose
  // its own) is not trusted with every campus: a fresh temporary one is emailed to the address instead.
  if (u && !envPw && !u.must_change_pw && u.is_active) {
    await run("UPDATE users SET role='super_admin', tenant_id=NULL, is_active=1, token_v=coalesce(token_v,0)+1 WHERE id=?", u.id);
    await leaveTeams(u.id);
    return console.log(`Super admin ${email}: made super admin (was ${u.role}); password unchanged. Sign in as before; you now see every campus.`);
  }
  const pw = envPw || tempPw(),
    issued = envPw ? null : now(); // a made-up temporary password (it is also in the server log) works for 14 days, like an invite's; a restart makes a new one
  if (!u)
    await insert('users', {
      id: uid(),
      tenant_id: null,
      name: process.env.SUPER_ADMIN_NAME || 'Super admin',
      email,
      role: 'super_admin',
      password_hash: await hashPw(pw),
      is_active: 1,
      must_change_pw: 1,
      pw_issued_at: issued,
    });
  else {
    await run(
      "UPDATE users SET role='super_admin', tenant_id=NULL, password_hash=?, is_active=1, must_change_pw=1, temp_pw_hash=NULL, temp_pw_expires=NULL, pw_issued_at=?, token_v=coalesce(token_v,0)+1 WHERE id=?",
      await hashPw(pw),
      issued,
      u.id,
    );
    await leaveTeams(u.id);
  }
  if (envPw) await setSetting('super_admin_env', mark);
  const acct = await one('SELECT * FROM users WHERE lower(email)=lower(?)', email);
  await notify({ tenant_id: null }, [acct.email], u ? 'password_reset' : 'invite', await staffVars(acct, pw)).catch(e =>
    console.error('super admin email', e.message),
  );
  console.log(
    `Super admin ${email}: ${u ? 'temporary password set' : 'created'}; the sign-in details were emailed (see Email → Delivery log).${envPw ? '' : ` Temporary password: ${pw}`} They choose their own password at first sign-in.`,
  );
}
{
  const envEmail = String(process.env.SUPER_ADMIN_EMAIL || '').trim(),
    envPw = String(process.env.SUPER_ADMIN_PASSWORD || '');
  if (OWNER && OWNER !== envEmail.toLowerCase()) await ensureSuperAdmin(OWNER);
  if (envEmail) await ensureSuperAdmin(envEmail, envPw);
  if (!OWNER && !envEmail && !(await one('SELECT 1 FROM users LIMIT 1')))
    console.log('No users yet. Set SUPER_ADMIN_EMAIL in .env and restart: the super admin is created and their temporary password emailed.');
}
// the tenant that campuses with none go in (every campus from before tenants existed, and ones from provision/ files): St. Mary's, made once
export const defaultOrg = async () =>
  (
    (await one("SELECT id FROM orgs WHERE code='SMRU'")) ||
    (await insert('orgs', { id: uid(), code: 'SMRU', name: UNIVERSITY, is_active: 1, created_at: now() }))
  ).id;
// ---------- start-up provisioning ----------
// provision/*.json (committed: campuses and services) and provision/*.private.json (git-ignored: staff and who serves what)
// are applied on every start. Each item is added once and remembered, so anything an admin later edits or removes in the
// app is left alone. Staff invites are held (Email → Delivery log → Resend) rather than sent automatically.
export async function provision() {
  const dir = process.env.PROVISION_DIR || path.join(ROOT, 'provision');
  if (!fs.existsSync(dir)) return;
  const files = fs
    .readdirSync(dir)
    .filter(f => f.endsWith('.json'))
    .sort((a, b) => +a.includes('.private.') - +b.includes('.private.') || a.localeCompare(b));
  const row = await one("SELECT value FROM app_settings WHERE key='provision_applied'");
  const applied = new Set(row ? JSON.parse(row.value) : []),
    before = applied.size;
  for (const f of files) {
    let spec;
    try {
      spec = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    } catch (e) {
      console.error(`provision ${f}: unreadable (${e.message})`);
      continue;
    }
    const added: any[] = [],
      invites: any[] = [],
      step = async (key, label, fn) => {
        if (applied.has(key)) return;
        try {
          if ((await fn()) !== false) added.push(label);
          applied.add(key);
        } catch (e) {
          console.error(`provision ${f}: ${label}: ${e.message}`);
        }
      };
    // email connection (private files only): used only if this server has none yet, so the Email page stays in charge
    const m = spec.mail;
    if (m?.url && m?.key)
      await step('mail:connection', 'email connection', async () => {
        if (mailConfig(BASE).url) return false;
        if (!/^https:\/\/\S+$/.test(m.url) || String(m.key).length < 16) throw new Error('mail.url must be https and mail.key 16+ characters');
        await setSetting('pa_url', m.url);
        await setSetting('pa_key', String(m.key));
        await setSetting('mail_enabled', m.sending === false ? '0' : '1');
      });
    if (m?.base)
      await step('mail:base', 'public address for email links', async () => {
        if (getSettings().public_base_url) return false;
        if (!/^https?:\/\//i.test(m.base) || !cleanBase(m.base)) throw new Error('mail.base must be a plain web address that starts with http(s)://');
        await setSetting('public_base_url', cleanBase(m.base));
      });
    const code = String(spec.campus?.code || '').toUpperCase();
    if (!code) continue;
    let tn = await one('SELECT * FROM tenants WHERE code=?', code);
    if (!tn) {
      const c = spec.campus;
      if (!c.name || !/^[a-z0-9-]{2,30}$/.test(c.slug || '') || (await one('SELECT 1 FROM tenants WHERE slug=?', c.slug))) {
        console.error(`provision ${f}: campus ${code} is missing and its name/slug are unusable`);
        continue;
      }
      tn = await insert('tenants', {
        id: uid(),
        org_id: await defaultOrg(),
        code,
        name: c.name,
        slug: c.slug,
        timezone: 'Asia/Kolkata',
        show_provider_contact: 1,
        reopen_window_days: 7,
        is_active: 1,
      });
      for (const [p, h] of Object.entries(DEFAULT_HOURS))
        await insert('sla_policies', { id: uid(), tenant_id: tn.id, service_id: null, priority: p, target_hours: h });
      added.push(`campus ${code}`);
    }
    for (const s of spec.services || [])
      await step(`${code}:service:${s.code}`, `service ${s.code}`, async () => {
        if (!/^[A-Z0-9-]{2,12}$/.test(String(s.code)) || !s.name)
          throw new Error('code must be 2–12 capital letters or digits, and the name must be filled in');
        if (await one('SELECT 1 FROM services WHERE tenant_id=? AND code=?', tn.id, s.code)) return false;
        await insert('services', {
          id: uid(),
          tenant_id: tn.id,
          code: s.code,
          name: s.name,
          description: s.description || null,
          form_schema: JSON.stringify(cleanSchema(s.form_schema || {})),
          is_active: 1,
          sort_order: Number(s.sort_order) || 0,
          escalation_user_id: null,
        });
      });
    for (const p of spec.people || [])
      await step(`person:${String(p.email).toLowerCase()}`, `staff ${p.email}`, async () => {
        const email = String(p.email).trim();
        if (!/^\S+@\S+\.\S+$/.test(email) || !p.name || (await one('SELECT 1 FROM users WHERE lower(email)=lower(?)', email))) return false;
        const pw = tempPw(),
          u = await insert('users', {
            id: uid(),
            tenant_id: tn.id,
            name: String(p.name).trim(),
            email,
            phone: p.phone || null,
            role: 'provider',
            password_hash: await hashPw(pw),
            is_active: 1,
            must_change_pw: 1,
          });
        invites.push([u, pw]);
      });
    const userId = async e =>
      e &&
      (
        await one(
          `SELECT id FROM users WHERE lower(email)=lower(?) AND is_active=1 AND ((role='provider' AND ${SAME_ORG('tenant_id')}) OR (role='tenant_admin' AND tenant_id=?))`,
          e,
          tn.id,
          tn.id,
        )
      )?.id;
    for (const [sc, a] of Object.entries((spec.assign || {}) as Record<string, Obj>)) {
      const svc = await one('SELECT * FROM services WHERE tenant_id=? AND code=?', tn.id, sc);
      if (!svc) continue;
      await step(`${code}:providers:${sc}`, `providers for ${sc}`, async () => {
        if (await one('SELECT 1 FROM service_members WHERE service_id=?', svc.id)) return false;
        const ids = [...new Set((await Promise.all((a.providers || []).slice(0, 2).map(userId))).filter(Boolean))];
        for (const id of ids) await insert('service_members', { id: uid(), tenant_id: tn.id, service_id: svc.id, user_id: id, created_at: now() });
        return ids.length > 0;
      });
      if (a.escalation)
        await step(`${code}:escalation:${sc}`, `escalation for ${sc}`, async () => {
          const id = await userId(a.escalation);
          if (svc.escalation_user_id || !id) return false;
          await run('UPDATE services SET escalation_user_id=? WHERE id=?', id, svc.id);
          await run('INSERT INTO service_escalations (service_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING', svc.id, id);
        });
    }
    for (const [u, pw] of invites) await notify({ tenant_id: tn.id }, [u.email], 'invite', await staffVars(u, pw), { hold: true });
    if (added.length) {
      console.log(`provision ${f}: added ${added.join(', ')}`);
      await insert('audit_logs', {
        id: uid(),
        tenant_id: tn.id,
        actor_id: null,
        action: 'provision',
        entity: 'file',
        entity_id: f,
        meta: JSON.stringify({ added }),
        created_at: now(),
      });
    }
  }
  if (applied.size !== before)
    await run(
      "INSERT INTO app_settings (key, value) VALUES ('provision_applied', ?) ON CONFLICT (key) DO UPDATE SET value=excluded.value",
      JSON.stringify([...applied]),
    );
}
