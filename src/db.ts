// The database: PostgreSQL 16 through one pg pool, which Knex runs on too (one pool for the whole app). The tables are
// made and brought up to date here, at start. Code queries either with the small helpers below (one, all, run, insert
// with ? placeholders, and tx() for a transaction they all join) or with the Knex query builder: db() gives a builder
// that joins the transaction tx() opened, when there is one.
import pg from 'pg';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import knexFactory, { type Knex } from 'knex';

fs.mkdirSync(process.env.UPLOAD_DIR || 'data/uploads', { recursive: true });
// count()/sum() come back as int8 and round()/avg() as numeric; both arrive as strings unless parsed
pg.types.setTypeParser(20, Number);
pg.types.setTypeParser(1700, parseFloat);
pg.types.setTypeParser(1082, v => v); // DATE stays 'YYYY-MM-DD', not a JS Date at the server's own midnight
// 10 connections is right for one small server. Two guard rails so one stuck piece of work cannot take the pool with it:
// a request waits at most 10 s for a free connection (then fails, instead of hanging for ever), a transaction left open
// and idle for a minute is ended by the database (its connection comes back), and one query may run at most 30 s, so a
// runaway query (a huge report, a flood of searches) cannot hold connections that everyone else is waiting for.
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL || 'postgres://localhost/onedesk',
  max: 10,
  connectionTimeoutMillis: 10000,
  idle_in_transaction_session_timeout: 60000,
  statement_timeout: Number(process.env.DB_STATEMENT_TIMEOUT_MS) || 30000,
});
pool.on('error', e => console.error('postgres idle client', e.message));

// After a reboot the app may start before Postgres is ready: wait for it (about a minute) instead of exiting at once.
async function firstClient() {
  for (let i = 0; ; i++) {
    try {
      return await pool.connect();
    } catch (e) {
      const er = e as { code?: string; message?: string };
      if (i >= 30 || !/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|57P03|starting up|timeout/i.test(`${er.code} ${er.message}`)) throw e;
      if (!i) console.log('Waiting for the database to accept connections…');
      await new Promise(r => setTimeout(r, 2000));
    }
  }
}
// The tables are created and brought up to date here. One process at a time: the server starting and a helper script
// (npm run add-super-admin) run it too, and two at once used to deadlock each other and requests in flight.
const boot = await firstClient();
await boot.query('SELECT pg_advisory_lock(746100)');
// Timestamps are ISO-8601 text (as before), so string comparisons like due_at < now() keep working.
try {
  await boot.query(`
CREATE TABLE IF NOT EXISTS tenants (id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL,
  timezone TEXT DEFAULT 'Asia/Kolkata', show_provider_contact INT DEFAULT 1, reopen_window_days INT DEFAULT 7, is_active INT DEFAULT 1,
  work_start TEXT DEFAULT '09:00', work_end TEXT DEFAULT '17:00', work_days TEXT DEFAULT '1,2,3,4,5,6', hold_reasons TEXT,
  escalate_after_days DOUBLE PRECISION DEFAULT 0, escalate_holds INT DEFAULT 1);
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, tenant_id TEXT REFERENCES tenants(id), name TEXT NOT NULL, email TEXT NOT NULL,
  phone TEXT, password_hash TEXT, role TEXT NOT NULL CHECK (role IN ('super_admin','tenant_admin','provider')),
  is_active INT DEFAULT 1, last_login_at TEXT, must_change_pw INT DEFAULT 0, CHECK ((role='super_admin') = (tenant_id IS NULL)));
CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(lower(email));
CREATE TABLE IF NOT EXISTS services (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), code TEXT NOT NULL, name TEXT NOT NULL,
  description TEXT, form_schema TEXT DEFAULT '{"fields":[]}', is_active INT DEFAULT 1, sort_order INT DEFAULT 0, escalation_user_id TEXT,
  UNIQUE (tenant_id, code));
CREATE TABLE IF NOT EXISTS service_members (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, service_id TEXT NOT NULL REFERENCES services(id),
  user_id TEXT NOT NULL REFERENCES users(id), created_at TEXT, UNIQUE (service_id, user_id));
CREATE TABLE IF NOT EXISTS sla_policies (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, service_id TEXT, priority TEXT NOT NULL, target_hours INT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS sla_u ON sla_policies(tenant_id, coalesce(service_id,''), priority);
CREATE TABLE IF NOT EXISTS requestors (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, email TEXT, phone TEXT,
  requestor_type TEXT, identifier TEXT, department TEXT, CHECK (email IS NOT NULL OR phone IS NOT NULL));
CREATE TABLE IF NOT EXISTS ticket_counters (tenant_id TEXT, year INT, last_number INT, PRIMARY KEY (tenant_id, year));
CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, ticket_no TEXT NOT NULL, service_id TEXT NOT NULL,
  requestor_id TEXT NOT NULL, subject TEXT NOT NULL, description TEXT, location TEXT, form_data TEXT DEFAULT '{}',
  priority TEXT DEFAULT 'medium', status TEXT DEFAULT 'open', channel TEXT DEFAULT 'portal', is_internal INT DEFAULT 0,
  created_by_user_id TEXT, due_at TEXT, hold_started_at TEXT, held_minutes INT DEFAULT 0, closed_at TEXT, closed_by TEXT,
  reopen_count INT DEFAULT 0, tracking_token TEXT, idempotency_key TEXT, created_at TEXT, updated_at TEXT,
  hold_reason TEXT, hold_due_at TEXT, hold_by TEXT, escalated_at TEXT, escalated_to TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS t_no ON tickets(tenant_id, ticket_no);
CREATE INDEX IF NOT EXISTS t_ts ON tickets(tenant_id, service_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS t_idem ON tickets(tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS ticket_events (id INT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, tenant_id TEXT NOT NULL, ticket_id TEXT NOT NULL,
  actor_type TEXT, actor_id TEXT, actor_name TEXT, event_type TEXT NOT NULL, from_value TEXT, to_value TEXT, body TEXT,
  is_internal INT DEFAULT 0, meta TEXT DEFAULT '{}', created_at TEXT);
CREATE INDEX IF NOT EXISTS ev_t ON ticket_events(ticket_id, created_at);
CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, ticket_id TEXT NOT NULL, event_id INT,
  uploaded_by_type TEXT, source TEXT, file_name TEXT, mime_type TEXT, size_bytes INT, stamped_at TEXT, storage_key TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, tenant_id TEXT, ticket_id TEXT, recipient TEXT, template_key TEXT,
  subject TEXT, body TEXT, status TEXT DEFAULT 'queued', attempts INT DEFAULT 0, last_error TEXT, sent_at TEXT, created_at TEXT,
  html TEXT, text_body TEXT);
CREATE TABLE IF NOT EXISTS audit_logs (id TEXT PRIMARY KEY, tenant_id TEXT, actor_id TEXT, action TEXT, entity TEXT, entity_id TEXT,
  meta TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS provider_points (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, ticket_id TEXT,
  points INT NOT NULL, reason TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS pp_u ON provider_points(tenant_id, user_id);
CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT);
-- columns added after the first release (existing databases get them on start-up)
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS daily_limits TEXT;
-- same-day duplicate reports: the first report is the ticket, later ones join it as more requestors (see merge.js)
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS location_key TEXT;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS problem_key TEXT;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS problem_label TEXT;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS created_date DATE;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS affected_count INT DEFAULT 1;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS priority_by_staff INT DEFAULT 0;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS not_merged INT DEFAULT 0;
-- a team's daily intake: a service may take N tickets a day; the rest wait in its queue (queued=1) and land on queue_day at lands_at
ALTER TABLE services ADD COLUMN IF NOT EXISTS daily_cap INT DEFAULT 0;
-- sub-teams: a service may sit under a parent team (Maintenance → Electrical, Plumbing …); each has its own providers, limit and queue
ALTER TABLE services ADD COLUMN IF NOT EXISTS parent_id TEXT;
-- a team's own escalation time: working hours past the target before it escalates (NULL = the campus setting)
ALTER TABLE services ADD COLUMN IF NOT EXISTS escalate_after_hours DOUBLE PRECISION;
-- a department's own working hours and days (all NULL = the campus's; a sub-team without its own uses its main team's)
ALTER TABLE services ADD COLUMN IF NOT EXISTS work_start TEXT;
ALTER TABLE services ADD COLUMN IF NOT EXISTS work_end TEXT;
ALTER TABLE services ADD COLUMN IF NOT EXISTS work_days TEXT;
-- a department's own "also escalate holds past their limit" (NULL = the campus setting)
ALTER TABLE services ADD COLUMN IF NOT EXISTS escalate_holds INT;
-- a suggestion (Suggestion box on the raise form) is a ticket with kind='suggestion': no target time, never overdue or escalated
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS kind TEXT DEFAULT 'issue';
-- reopen is a request: the provider who closed the ticket accepts (it reopens) or declines (it stays closed)
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS reopen_requested_at TEXT;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS reopen_request_note TEXT;
CREATE TABLE IF NOT EXISTS ticket_reminders (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, ticket_id TEXT NOT NULL REFERENCES tickets(id), user_id TEXT NOT NULL REFERENCES users(id),
  remind_at TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT, fired_at TEXT, done_at TEXT);
CREATE INDEX IF NOT EXISTS ticket_reminders_due ON ticket_reminders (remind_at) WHERE fired_at IS NULL;
CREATE INDEX IF NOT EXISTS ticket_reminders_user ON ticket_reminders (user_id) WHERE done_at IS NULL;
-- escalation officers: any number per service (escalation_user_id stays the first, for older code paths)
CREATE TABLE IF NOT EXISTS service_escalations (service_id TEXT NOT NULL REFERENCES services(id), user_id TEXT NOT NULL REFERENCES users(id), PRIMARY KEY (service_id, user_id));
INSERT INTO service_escalations (service_id, user_id) SELECT id, escalation_user_id FROM services WHERE escalation_user_id IS NOT NULL ON CONFLICT DO NOTHING;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS queued INT DEFAULT 0;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS queue_day DATE;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS lands_at TEXT;
UPDATE tickets t SET created_date = (t.created_at::timestamptz AT TIME ZONE coalesce(n.timezone, 'Asia/Kolkata'))::date
  FROM tenants n WHERE n.id = t.tenant_id AND t.created_date IS NULL AND t.created_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS t_queue ON tickets(service_id, queue_day) WHERE queue_day IS NOT NULL;
CREATE INDEX IF NOT EXISTS t_match ON tickets(tenant_id, service_id, location_key, problem_key, created_date, status);
CREATE TABLE IF NOT EXISTS ticket_requestors (id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id), requestor_id TEXT,
  name TEXT NOT NULL, contact TEXT NOT NULL, photo_url TEXT, event_id INT, raised_at TEXT, is_first INT DEFAULT 0, UNIQUE (ticket_id, contact));
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS joined_into TEXT;
-- every ticket's original requestor is its first row (not a ticket joined into another: its people may all have moved, keeping their numbers)
INSERT INTO ticket_requestors (id, ticket_id, requestor_id, name, contact, raised_at, is_first)
  SELECT md5(t.id || ':first'), t.id, r.id, r.name, coalesce(lower(r.email), r.phone), t.created_at, 1 FROM tickets t JOIN requestors r ON r.id = t.requestor_id
  WHERE t.joined_into IS NULL AND NOT EXISTS (SELECT 1 FROM ticket_requestors x WHERE x.ticket_id = t.id) ON CONFLICT DO NOTHING;
-- each report on a ticket can carry its own number, token and complaint; a ticket can be joined into another
ALTER TABLE ticket_requestors ADD COLUMN IF NOT EXISTS tenant_id TEXT;
ALTER TABLE ticket_requestors ADD COLUMN IF NOT EXISTS ticket_no TEXT;
ALTER TABLE ticket_requestors ADD COLUMN IF NOT EXISTS tracking_token TEXT;
ALTER TABLE ticket_requestors ADD COLUMN IF NOT EXISTS subject TEXT;
ALTER TABLE ticket_requestors ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE ticket_requestors ADD COLUMN IF NOT EXISTS form_data TEXT;
ALTER TABLE ticket_requestors ADD COLUMN IF NOT EXISTS detached_at TEXT;
ALTER TABLE ticket_requestors ADD COLUMN IF NOT EXISTS detached_to TEXT;
-- one live row per number: a row split out keeps a copy of its number and token, and the new ticket's first row carries them
-- (an index from before split out, without the detached_at clause, is replaced once; a current one is kept, not rebuilt on every start)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'tr_no' AND indexdef NOT LIKE '%detached_at IS NULL%') THEN DROP INDEX tr_no; END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS tr_no ON ticket_requestors(tenant_id, ticket_no) WHERE ticket_no IS NOT NULL AND detached_at IS NULL;
-- the first report of each ticket owns that ticket's number, token and complaint; later reports keep working under the shared number
UPDATE ticket_requestors r SET tenant_id = t.tenant_id, ticket_no = t.ticket_no, tracking_token = t.tracking_token, subject = t.subject, description = t.description, form_data = t.form_data
  FROM tickets t WHERE t.id = r.ticket_id AND r.is_first = 1 AND r.ticket_no IS NULL;
UPDATE ticket_requestors r SET tenant_id = t.tenant_id FROM tickets t WHERE t.id = r.ticket_id AND r.is_first = 0 AND r.tenant_id IS NULL;
-- a later report from before own numbers (no number of its own) gets one now, from the campus counter, and a token of its own:
-- the shared number and token open the first student's page. Only rows still without one, so it runs once per row.
WITH need AS (SELECT id, tenant_id, row_number() OVER (PARTITION BY tenant_id ORDER BY raised_at, id) n FROM ticket_requestors
    WHERE is_first = 0 AND ticket_no IS NULL AND detached_at IS NULL AND tenant_id IS NOT NULL),
  tot AS (SELECT tenant_id, count(*)::int c FROM need GROUP BY tenant_id),
  top AS (INSERT INTO ticket_counters (tenant_id, year, last_number) SELECT tenant_id, 0, c FROM tot
    ON CONFLICT (tenant_id, year) DO UPDATE SET last_number = ticket_counters.last_number + EXCLUDED.last_number RETURNING tenant_id, last_number)
UPDATE ticket_requestors r SET ticket_no = lpad((top.last_number - tot.c + need.n)::text, greatest(4, length((top.last_number - tot.c + need.n)::text)), '0'),
    tracking_token = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
  FROM need JOIN tot USING (tenant_id) JOIN top USING (tenant_id) WHERE r.id = need.id;
-- one live row per person on a ticket: someone split out and later joined back gets a live row beside their detached one
ALTER TABLE ticket_requestors DROP CONSTRAINT IF EXISTS ticket_requestors_ticket_id_contact_key;
CREATE UNIQUE INDEX IF NOT EXISTS tr_contact ON ticket_requestors(ticket_id, contact) WHERE detached_at IS NULL;
CREATE INDEX IF NOT EXISTS t_joined ON tickets(joined_into) WHERE joined_into IS NOT NULL;
-- Food & catering: rate a meal (feedback, never a ticket) or report a serious problem (a normal ticket)
CREATE TABLE IF NOT EXISTS food_locations (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL,
  active INT DEFAULT 1, sort_order INT DEFAULT 0, UNIQUE (tenant_id, name));
CREATE TABLE IF NOT EXISTS meal_windows (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
  meal TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','snacks','dinner')), start_time TEXT NOT NULL, end_time TEXT NOT NULL, UNIQUE (tenant_id, meal));
CREATE TABLE IF NOT EXISTS food_feedback (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), location_id TEXT REFERENCES food_locations(id),
  meal TEXT NOT NULL CHECK (meal IN ('breakfast','lunch','snacks','dinner')), rating INT CHECK (rating BETWEEN 1 AND 5),
  chips TEXT[] DEFAULT '{}', comment TEXT CHECK (length(comment) <= 300), requester_name TEXT, device_key TEXT, meal_date DATE NOT NULL,
  converted_from_complaint BOOLEAN DEFAULT false, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ff_time ON food_feedback(tenant_id, created_at);
CREATE INDEX IF NOT EXISTS ff_loc ON food_feedback(tenant_id, location_id, meal);
CREATE INDEX IF NOT EXISTS ff_day ON food_feedback(tenant_id, meal_date);
-- one rating per meal per device per day (the device key is a random code the phone keeps)
CREATE UNIQUE INDEX IF NOT EXISTS ff_once ON food_feedback(tenant_id, device_key, meal_date, meal) WHERE device_key IS NOT NULL;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS food_location_id TEXT;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS meal TEXT;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS food_category TEXT;
CREATE INDEX IF NOT EXISTS t_food ON tickets(tenant_id, food_location_id, meal) WHERE meal IS NOT NULL;
-- meals and feedback tags are set by the admin per campus (Food scores → Settings); breakfast, lunch and dinner apply until then (and Snacks where a campus used it before)
ALTER TABLE food_feedback DROP CONSTRAINT IF EXISTS food_feedback_meal_check;
ALTER TABLE meal_windows DROP CONSTRAINT IF EXISTS meal_windows_meal_check;
CREATE TABLE IF NOT EXISTS food_meals (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), key TEXT NOT NULL, name TEXT NOT NULL,
  color TEXT, start_time TEXT NOT NULL, end_time TEXT NOT NULL, sort_order INT DEFAULT 0, active INT DEFAULT 1, UNIQUE (tenant_id, key));
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS food_chips TEXT;
-- Forgot password: a temporary password emailed to the person, good for an hour, next to their own (so nobody is locked out)
ALTER TABLE users ADD COLUMN IF NOT EXISTS temp_pw_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS temp_pw_expires TEXT;
-- Fair Score: when the ticket reached the team that has it now (moved in from another team, or reopened), and the working
-- minutes it has been on hold since then. Empty = since it was raised (or landed from the queue).
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS work_from TEXT;
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS work_held INT DEFAULT 0;
-- When an admin issued the temporary password a new or reset account signs in with: it stops working after 14 days
ALTER TABLE users ADD COLUMN IF NOT EXISTS pw_issued_at TEXT;
-- Sign-in sessions: a session carries this number, and stops working when it changes (password changed or reset, account switched off)
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_v INT DEFAULT 0;
-- The password an email carries, kept only until that email is handed over: then it is masked in the stored copy and this is emptied
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS secret TEXT;
-- Fair Score settings per campus (weights, minimum tickets, windows); empty = the defaults
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS fair_cfg TEXT;
-- Ready-made reply sentences per campus, with optional per-team lists: { "*": { step: [..] }, "<service id>": { .. } }
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS reply_phrases TEXT;
-- Which of the campus's feedback tags are praise (the rest are counted as issues on the kitchen dashboard and in its reports)
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS food_chips_good TEXT;
-- Notice board: notices by a team (service) or the whole campus (service_id NULL), shown on the student home page and
-- before a ticket is raised for that team. Files: images, PDF, Word, Excel.
CREATE TABLE IF NOT EXISTS notices (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), service_id TEXT REFERENCES services(id),
  title TEXT NOT NULL, body TEXT, audience TEXT DEFAULT 'all', important INT DEFAULT 0, status TEXT DEFAULT 'draft', starts_at TEXT, ends_at TEXT,
  views INT DEFAULT 0, answered INT DEFAULT 0, raised INT DEFAULT 0, created_by TEXT, created_by_name TEXT, updated_by_name TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
-- a team's policies (rules, fees, procedures) live next to its notices: kind='policy', no dates, shown on the team's form
ALTER TABLE notices ADD COLUMN IF NOT EXISTS kind TEXT DEFAULT 'notice';
-- a campus admin's features turned off by the super admin (JSON list of keys; NULL / [] = all features)
ALTER TABLE users ADD COLUMN IF NOT EXISTS perm_off TEXT;
-- parts of the app switched off for a whole campus (JSON list: canteen, notices, policies; NULL = all on)
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS features_off TEXT;
-- campus features that stay off until the super admin turns them on (the Mail desk): JSON list of the ones turned on
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS features_on TEXT;
-- how many provider replies shared this notice / policy with a requester
ALTER TABLE notices ADD COLUMN IF NOT EXISTS shared INT DEFAULT 0;
CREATE INDEX IF NOT EXISTS notices_live ON notices (tenant_id, status, starts_at) WHERE deleted_at IS NULL;
-- when a notice went up (a draft published later is dated and listed by the day it was published)
ALTER TABLE notices ADD COLUMN IF NOT EXISTS published_at TEXT;
UPDATE notices SET published_at=coalesce(created_at, updated_at) WHERE published_at IS NULL AND status='published';
CREATE TABLE IF NOT EXISTS notice_files (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, notice_id TEXT NOT NULL REFERENCES notices(id), file_name TEXT, mime_type TEXT, size_bytes INT, storage_key TEXT UNIQUE, created_at TEXT);
-- tenants (organisations) above campuses: a tenants row is a campus; orgs is the tenant it belongs to (e.g. St. Mary's)
CREATE TABLE IF NOT EXISTS orgs (id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, is_active INT DEFAULT 1, created_at TEXT);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS org_id TEXT REFERENCES orgs(id);
CREATE INDEX IF NOT EXISTS tenants_org ON tenants (org_id);
-- the same department on several campuses of a tenant (a reused department and its copies) shares a key
ALTER TABLE services ADD COLUMN IF NOT EXISTS dept_key TEXT;
UPDATE services SET dept_key=id WHERE dept_key IS NULL;
-- the ticket history and the points ledger are append-only
CREATE OR REPLACE FUNCTION append_only() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
CREATE OR REPLACE TRIGGER ev_no_change BEFORE UPDATE OR DELETE ON ticket_events FOR EACH ROW EXECUTE FUNCTION append_only();
CREATE OR REPLACE TRIGGER pp_no_upd BEFORE UPDATE ON provider_points FOR EACH ROW EXECUTE FUNCTION append_only();
-- look-ups that used to read whole tables: a person's closed tickets (points, Fair Score), a ticket's files, a notice's files
CREATE INDEX IF NOT EXISTS t_closed_by ON tickets (closed_by) WHERE status='closed';
CREATE INDEX IF NOT EXISTS att_ticket ON attachments (ticket_id);
CREATE INDEX IF NOT EXISTS att_key ON attachments (storage_key);
CREATE INDEX IF NOT EXISTS nf_notice ON notice_files (notice_id);
CREATE INDEX IF NOT EXISTS ntf_ticket ON notifications (ticket_id);
CREATE INDEX IF NOT EXISTS ntf_queue ON notifications (status) WHERE status='queued';
-- lookups that ran over the whole table as it grew: a campus's tickets by day (the daily limit on every public ticket, reports),
-- a ticket's people (the partial tr_contact does not serve "everyone on this ticket"), a person by email, the audit page
CREATE INDEX IF NOT EXISTS t_created ON tickets (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS tr_ticket ON ticket_requestors (ticket_id);
CREATE INDEX IF NOT EXISTS tr_person ON ticket_requestors (requestor_id);
CREATE INDEX IF NOT EXISTS req_email ON requestors (tenant_id, lower(email));
CREATE INDEX IF NOT EXISTS audit_time ON audit_logs (tenant_id, created_at DESC);
`);
} finally {
  await boot.query('SELECT pg_advisory_unlock(746100)').catch(() => {});
  boot.release();
}

// "Other" problems are matched by similarity with pg_trgm when it can be enabled (a trusted extension the database owner may add)
export const trgm = await pool.query('CREATE EXTENSION IF NOT EXISTS pg_trgm').then(
  () => true,
  e => {
    console.error('pg_trgm not available, using the built-in similarity:', e.message);
    return false;
  },
);

export const uid = () => crypto.randomUUID();
// A person belongs to the tenant (org) of their home campus (users.tenant_id) and may work on any campus of it.
// SAME_ORG(col): SQL true when the campus id in col is a campus of the same tenant as the campus given as its one ? parameter.
export const SAME_ORG = (col: string, ref = '?') =>
  `${col} IN (SELECT o2.id FROM tenants o2 WHERE o2.org_id=(SELECT o3.org_id FROM tenants o3 WHERE o3.id=${ref}))`;
export const orgOf = async (tenantId: string | null | undefined): Promise<string | null> =>
  tenantId ? (await one('SELECT org_id FROM tenants WHERE id=?', tenantId))?.org_id || null : null;
export const sameOrg = async (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && (a === b || (await one(`SELECT 1 x FROM tenants WHERE id=? AND ${SAME_ORG('id')}`, b, a)) != null);
export const now = () => new Date().toISOString();

// Queries use ? placeholders (turned into $1, $2 …). Inside tx() every helper runs on the transaction's client.
const toPg = (sql: string) => {
  let i = 0;
  return sql.replace(/\?/g, () => '$' + ++i);
};
type TxClient = pg.PoolClient & { afterCommit?: (() => void)[] };
const txClient = new AsyncLocalStorage<TxClient>();

export type Row = Record<string, any>;
const query = (sql: string, a: unknown[]) =>
  (txClient.getStore() || pool).query(
    toPg(sql),
    a.map(v => (typeof v === 'boolean' ? Number(v) : v)),
  );

export const one = async <T = any>(sql: string, ...a: unknown[]): Promise<T | undefined> => (await query(sql, a)).rows[0];

export const all = async <T = any>(sql: string, ...a: unknown[]): Promise<T[]> => (await query(sql, a)).rows;
export const run = async (sql: string, ...a: unknown[]) => ({ changes: (await query(sql, a)).rowCount ?? 0 });
export async function tx<T>(fn: () => Promise<T>): Promise<T> {
  if (txClient.getStore()) return fn(); // already inside a transaction
  const c: TxClient = await pool.connect();
  // a connection that drops in the middle of a transaction (Postgres restarted, a backend ended) must fail this one
  // request, not the whole server: without a listener Node treats the client's 'error' event as fatal
  let lost: Error | null = null;
  const onLost = (e: Error) => {
    lost = e;
    console.error('postgres connection lost in a transaction:', e.message);
  };
  c.on('error', onLost);
  c.afterCommit = [];
  try {
    await c.query('BEGIN');
    const r = await txClient.run(c, fn);
    await c.query('COMMIT');
    for (const f of c.afterCommit) {
      try {
        f();
      } catch (e) {
        console.error('after commit', (e as Error).message);
      }
    }
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.removeListener('error', onLost);
    delete c.afterCommit;
    c.release(lost || undefined);
  } // a broken connection is thrown away, not reused
}
// Run fn once the surrounding transaction has been saved (at once when there is none): for things that must not happen for
// work that was rolled back, or before the rows exist for others (handing a new email to the sender).
export const afterCommit = (fn: () => void) => {
  const c = txClient.getStore();
  if (c?.afterCommit) c.afterCommit.push(fn);
  else fn();
};
// returns the stored row, including defaults and generated ids
export const insert = (table: string, row: Record<string, unknown>) => {
  const k = Object.keys(row);
  return one(`INSERT INTO ${table} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')}) RETURNING *`, ...k.map(x => row[x] ?? null));
};
export { hashPw, checkPw } from './core/passwords.ts'; // bcrypt; old scrypt hashes still checked

// Knex on the same pool: the query builder for the new-stack code. db('table') joins the transaction tx() opened, if any.
export const knex = knexFactory({ client: 'pg', connectionPool: pool });
export const db = (table?: string): Knex.QueryBuilder => {
  const c = txClient.getStore(),
    q = table ? knex(table) : knex.queryBuilder();
  return c ? q.connection(c) : q;
};
export type { Knex };
