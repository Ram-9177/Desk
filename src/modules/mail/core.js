// Mail desk (#/c/mail): the shared mailboxes (reach@, apply@, hr@ …) handled inside ONE Desk, beside the ticket desk.
// Loaded by default; MAIL_ENABLED=false is the emergency off (server.js then never imports this file).
// Each campus has it off until a super admin turns it on (Tenants → Features → Mail desk): off, that campus's /maildesk
// routes answer 404 (/maildesk/me: no role) and the background rounds skip its mailboxes.
//
// Kept apart from the desk, so the desk never notices:
//  • Every mail table lives in its own Postgres schema "mail". No desk table is altered; desk tables are only referenced.
//    Rollback: Mail desk off per campus, or MAIL_ENABLED=false for all (this file is not even loaded), then if wanted: DROP SCHEMA mail CASCADE.
//  • A mail is its own work item, a mail thread (MAIL-1001), handled by the mailbox's nodal officers. A desk ticket is made
//    only when an officer presses Forward to service, through the desk's own createTicket (channel "mail"), so the desk
//    flow, its status mails and its reports stay exactly as they are.
//  • Same app, login, campuses, roles and email queue. Same single process: the jobs (reading new mail, sending replies,
//    the SLA minute tick, renewing the Graph subscription, catch-up) run on timers here, from a job table in Postgres.
//  • Microsoft Graph and the AI providers are called with fetch: no new packages.
// Claude (Anthropic) as an AI provider, through its official SDK: loaded on first use, so a server where the SDK is
// missing or cannot load still starts (only Claude calls then fail, and the next AI provider is tried)
let anthropicSdk;
export const Anthropic = async () => (anthropicSdk ??= (await import('@anthropic-ai/sdk')).default);
 // the desk's own spelling check (on this server, no AI, no cost)
 // the desk's own file check (photos and PDFs), used when attachments go with a forwarded mail
 // addresses typed into settings never reach this server or its network
 // the desk's own switches: Tenants → Features (per campus) and People → Features (per campus admin)

// a campus has the Mail desk on (Tenants → Features), for queries joining that campus as "n"
export const MAIL_ON = `coalesce(n.features_on, '[]')::jsonb @> '["mail"]'::jsonb AND NOT coalesce(n.features_off, '[]')::jsonb @> '["mail"]'::jsonb`;

export const SCHEMA = `
CREATE SCHEMA IF NOT EXISTS mail;
CREATE SEQUENCE IF NOT EXISTS mail.thread_ref_seq START 1001;
CREATE TABLE IF NOT EXISTS mail.settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS mail.integrations (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('ai','storage','notify','lead_sink')),
  provider TEXT NOT NULL, name TEXT NOT NULL, config TEXT NOT NULL DEFAULT '{}', secret_enc TEXT, priority INT NOT NULL DEFAULT 1, active INT NOT NULL DEFAULT 0,
  last_test_at TEXT, last_test_result TEXT, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS mail.channels (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  address TEXT NOT NULL, display_name TEXT, signature TEXT, office_hours TEXT,
  mode TEXT NOT NULL DEFAULT 'off' CHECK (mode IN ('off','shadow','live')), ack_mode TEXT NOT NULL DEFAULT 'approve' CHECK (ack_mode IN ('approve','auto')),
  default_service_id TEXT REFERENCES public.services(id) ON DELETE SET NULL, graph_sub_id TEXT, sub_expires_at TEXT, last_synced_at TEXT, last_error TEXT,
  created_at TEXT, updated_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS mch_addr ON mail.channels (lower(address));
CREATE TABLE IF NOT EXISTS mail.user_roles (user_id TEXT PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin','manager')), created_at TEXT);
-- a mailbox's officers: any number of nodal officers (all get its mail and its reminders) and of escalation officers
CREATE TABLE IF NOT EXISTS mail.mailbox_officers (channel_id TEXT NOT NULL REFERENCES mail.channels(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE, role TEXT NOT NULL CHECK (role IN ('nodal','escalation')),
  backup_user_id TEXT REFERENCES public.users(id) ON DELETE SET NULL, created_at TEXT, PRIMARY KEY (channel_id, user_id, role));
CREATE INDEX IF NOT EXISTS mbo_u ON mail.mailbox_officers (user_id);
CREATE INDEX IF NOT EXISTS mbo_b ON mail.mailbox_officers (backup_user_id);
-- the first version kept two fixed nodal officers per mailbox: moved over once
DO $$ BEGIN IF to_regclass('mail.channel_officers') IS NOT NULL THEN
  INSERT INTO mail.mailbox_officers (channel_id, user_id, role, backup_user_id, created_at)
    SELECT channel_id, user_id, CASE WHEN role='escalation' THEN 'escalation' ELSE 'nodal' END, backup_user_id, created_at FROM mail.channel_officers ON CONFLICT DO NOTHING;
  DROP TABLE mail.channel_officers; END IF; END $$;
CREATE TABLE IF NOT EXISTS mail.channel_members (channel_id TEXT NOT NULL REFERENCES mail.channels(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE, role TEXT NOT NULL DEFAULT 'replier' CHECK (role IN ('viewer','replier','hr')),
  PRIMARY KEY (channel_id, user_id));
CREATE TABLE IF NOT EXISTS mail.officer_leave (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  from_day TEXT NOT NULL, to_day TEXT NOT NULL, created_at TEXT);
CREATE TABLE IF NOT EXISTS mail.routes (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE, category TEXT NOT NULL,
  service_id TEXT NOT NULL REFERENCES public.services(id) ON DELETE CASCADE, auto_forward INT NOT NULL DEFAULT 0, created_at TEXT, UNIQUE (tenant_id, category));
CREATE TABLE IF NOT EXISTS mail.rules (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  channel_id TEXT REFERENCES mail.channels(id) ON DELETE CASCADE, match TEXT NOT NULL CHECK (match IN ('sender','domain','subject_contains','header')),
  value TEXT NOT NULL, action TEXT NOT NULL CHECK (action IN ('noise','important','auto','skip_ai')), active INT NOT NULL DEFAULT 1, created_at TEXT);
CREATE TABLE IF NOT EXISTS mail.reply_templates (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('auto_ack','status','manual')),
  tenant_id TEXT REFERENCES public.tenants(id) ON DELETE CASCADE, channel_id TEXT REFERENCES mail.channels(id) ON DELETE CASCADE,
  category TEXT, thread_status TEXT, name TEXT NOT NULL, subject TEXT, body TEXT NOT NULL, active INT NOT NULL DEFAULT 1, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS mail.sla_policies (id TEXT PRIMARY KEY, name TEXT NOT NULL, channel_id TEXT REFERENCES mail.channels(id) ON DELETE CASCADE, lane TEXT,
  first_response_mins INT NOT NULL CHECK (first_response_mins > 0), warn_at_pct INT NOT NULL DEFAULT 75, escalate_at_pct INT NOT NULL DEFAULT 100,
  second_escalate_at_pct INT, business_hours_only INT NOT NULL DEFAULT 1, pause_on_hold INT NOT NULL DEFAULT 1, active INT NOT NULL DEFAULT 1, created_at TEXT);
CREATE TABLE IF NOT EXISTS mail.threads (id TEXT PRIMARY KEY, ref_no INT NOT NULL UNIQUE DEFAULT nextval('mail.thread_ref_seq'),
  channel_id TEXT NOT NULL REFERENCES mail.channels(id) ON DELETE CASCADE, conversation_id TEXT, subject TEXT, requester_email TEXT NOT NULL, requester_name TEXT,
  lane TEXT NOT NULL DEFAULT 'review' CHECK (lane IN ('important','needs_reply','auto','noise','review')), category TEXT, summary TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','hold','closed','rejected','forwarded')), owner_user_id TEXT,
  sla_policy_id TEXT REFERENCES mail.sla_policies(id) ON DELETE SET NULL, first_response_due_at TEXT, first_responded_at TEXT,
  paused_mins INT NOT NULL DEFAULT 0, paused_since TEXT,
  sla_state TEXT CHECK (sla_state IN ('on_track','warning','escalated','escalated_2','met','breached_met')), warned_at TEXT, escalated_at TEXT, escalated_2_at TEXT,
  desk_ticket_id TEXT UNIQUE REFERENCES public.tickets(id) ON DELETE SET NULL, forwarded_service_id TEXT REFERENCES public.services(id) ON DELETE SET NULL,
  forwarded_at TEXT, forwarded_by_user_id TEXT, closed_at TEXT, created_at TEXT, updated_at TEXT);
CREATE INDEX IF NOT EXISTS mth_c ON mail.threads (channel_id, lane, status);
CREATE INDEX IF NOT EXISTS mth_sla ON mail.threads (sla_state, first_response_due_at);
CREATE INDEX IF NOT EXISTS mth_conv ON mail.threads (channel_id, conversation_id);
CREATE INDEX IF NOT EXISTS mth_req ON mail.threads (lower(requester_email));
CREATE TABLE IF NOT EXISTS mail.inbound_emails (id TEXT PRIMARY KEY, channel_id TEXT NOT NULL REFERENCES mail.channels(id) ON DELETE CASCADE,
  thread_id TEXT REFERENCES mail.threads(id) ON DELETE CASCADE, provider_message_id TEXT NOT NULL UNIQUE, internet_message_id TEXT, conversation_id TEXT,
  from_email TEXT NOT NULL, from_name TEXT, to_list TEXT NOT NULL DEFAULT '[]', cc_list TEXT NOT NULL DEFAULT '[]', subject TEXT, body_text TEXT,
  has_attachments INT NOT NULL DEFAULT 0, headers TEXT NOT NULL DEFAULT '{}', received_at TEXT NOT NULL, ai_json TEXT, ai_provider TEXT, rule_ids TEXT,
  state TEXT NOT NULL DEFAULT 'received' CHECK (state IN ('received','filtered','classified','threaded','failed')), error TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS min_t ON mail.inbound_emails (thread_id, received_at);
CREATE TABLE IF NOT EXISTS mail.outbound_emails (id TEXT PRIMARY KEY, channel_id TEXT NOT NULL REFERENCES mail.channels(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL REFERENCES mail.threads(id) ON DELETE CASCADE, reply_to_email_id TEXT REFERENCES mail.inbound_emails(id) ON DELETE SET NULL,
  origin TEXT NOT NULL CHECK (origin IN ('ui','auto_ack','status')), template_id TEXT REFERENCES mail.reply_templates(id) ON DELETE SET NULL,
  sent_by_user_id TEXT, to_list TEXT NOT NULL, cc_list TEXT NOT NULL DEFAULT '[]', subject TEXT, body_text TEXT NOT NULL, body_html TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending_approval' CHECK (state IN ('pending_approval','queued','sending','cancelled','sent','failed')),
  send_after TEXT, approved_by_user_id TEXT, approved_at TEXT, attempts INT NOT NULL DEFAULT 0, provider_message_id TEXT, error TEXT, sent_at TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS mout_s ON mail.outbound_emails (state, send_after);
CREATE INDEX IF NOT EXISTS mout_t ON mail.outbound_emails (thread_id);
CREATE TABLE IF NOT EXISTS mail.sla_events (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES mail.threads(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('started','warned','escalated','escalated_2','paused','resumed','met','reassigned','forwarded')),
  notified_user_ids TEXT NOT NULL DEFAULT '[]', detail TEXT NOT NULL DEFAULT '{}', at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS mse_t ON mail.sla_events (thread_id, at);
CREATE TABLE IF NOT EXISTS mail.thread_notes (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES mail.threads(id) ON DELETE CASCADE,
  author_user_id TEXT, author_name TEXT, body TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mail.jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '{}', dedupe_key TEXT UNIQUE,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','done','failed')), run_after TEXT NOT NULL, attempts INT NOT NULL DEFAULT 0,
  last_error TEXT, created_at TEXT, finished_at TEXT);
CREATE INDEX IF NOT EXISTS mjob_q ON mail.jobs (state, run_after);
CREATE TABLE IF NOT EXISTS mail.ai_usage (day TEXT NOT NULL, provider TEXT NOT NULL, calls INT NOT NULL DEFAULT 0, tokens_in BIGINT NOT NULL DEFAULT 0,
  tokens_out BIGINT NOT NULL DEFAULT 0, failures INT NOT NULL DEFAULT 0, PRIMARY KEY (day, provider));
CREATE TABLE IF NOT EXISTS mail.audit_log (id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, tenant_id TEXT, user_id TEXT, action TEXT NOT NULL,
  entity TEXT NOT NULL, entity_id TEXT, detail TEXT NOT NULL DEFAULT '{}', at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS mau_e ON mail.audit_log (entity, entity_id);
-- the reply clock starts when the mail arrives, and again when a closed thread is opened by a new message
ALTER TABLE mail.threads ADD COLUMN IF NOT EXISTS sla_started_at TEXT;
-- the mail number both sides quote, per campus: SMRU-0001 (the first version showed MAIL-1001)
ALTER TABLE mail.threads ADD COLUMN IF NOT EXISTS ref TEXT;
UPDATE mail.threads SET ref='MAIL-L' || ref_no WHERE ref IS NULL; -- the first version's mail: the L keeps them apart from any campus's numbers
CREATE UNIQUE INDEX IF NOT EXISTS mth_ref ON mail.threads (upper(ref));
CREATE TABLE IF NOT EXISTS mail.ref_counters (tenant_id TEXT PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE, last INT NOT NULL);
-- HR: a job-applications mailbox turns each applicant into a candidate; resumes and CVs are kept in OneDrive
ALTER TABLE mail.channels ADD COLUMN IF NOT EXISTS is_hr INT NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS mail.stored_files (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store TEXT NOT NULL DEFAULT 'onedrive', account TEXT NOT NULL, external_id TEXT NOT NULL, path TEXT NOT NULL, file_name TEXT NOT NULL, mime TEXT NOT NULL,
  size_bytes BIGINT NOT NULL, sha256 TEXT NOT NULL, source_email_id TEXT REFERENCES mail.inbound_emails(id) ON DELETE SET NULL, created_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS msf_sha ON mail.stored_files (tenant_id, sha256);
CREATE TABLE IF NOT EXISTS mail.candidates (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE, email TEXT NOT NULL,
  full_name TEXT, phone TEXT, location TEXT, highest_qualification TEXT, experience_years NUMERIC(4,1), current_org TEXT, skills TEXT NOT NULL DEFAULT '[]', summary TEXT,
  created_at TEXT, updated_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS mca_e ON mail.candidates (tenant_id, lower(email));
CREATE TABLE IF NOT EXISTS mail.candidate_applications (id TEXT PRIMARY KEY, candidate_id TEXT NOT NULL REFERENCES mail.candidates(id) ON DELETE CASCADE,
  channel_id TEXT REFERENCES mail.channels(id) ON DELETE SET NULL, post TEXT NOT NULL, department TEXT,
  stage TEXT NOT NULL DEFAULT 'new' CHECK (stage IN ('new','shortlisted','interview','offered','hired','rejected','on_hold')),
  thread_id TEXT REFERENCES mail.threads(id) ON DELETE SET NULL, resume_file_id TEXT REFERENCES mail.stored_files(id) ON DELETE SET NULL,
  rating INT CHECK (rating BETWEEN 1 AND 5), interview_at TEXT, stage_by TEXT, stage_at TEXT, created_at TEXT, updated_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS mcap_u ON mail.candidate_applications (candidate_id, lower(post));
CREATE INDEX IF NOT EXISTS mcap_s ON mail.candidate_applications (channel_id, stage);
CREATE TABLE IF NOT EXISTS mail.candidate_files (application_id TEXT NOT NULL REFERENCES mail.candidate_applications(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES mail.stored_files(id) ON DELETE CASCADE, created_at TEXT, PRIMARY KEY (application_id, file_id));
CREATE TABLE IF NOT EXISTS mail.candidate_notes (id TEXT PRIMARY KEY, application_id TEXT NOT NULL REFERENCES mail.candidate_applications(id) ON DELETE CASCADE,
  author_user_id TEXT, author_name TEXT, body TEXT NOT NULL, created_at TEXT NOT NULL);
-- AI spending per month, mailbox, provider and use (sorting, reply drafts, reply checks), against the monthly budget
CREATE TABLE IF NOT EXISTS mail.ai_spend (month TEXT NOT NULL, channel_id TEXT NOT NULL DEFAULT '', provider TEXT NOT NULL, purpose TEXT NOT NULL,
  calls INT NOT NULL DEFAULT 0, tokens_in BIGINT NOT NULL DEFAULT 0, tokens_out BIGINT NOT NULL DEFAULT 0, cost_usd NUMERIC(12,6) NOT NULL DEFAULT 0,
  PRIMARY KEY (month, channel_id, provider, purpose));
-- mail attachments kept in OneDrive (per mailbox), and the backups of the desk sent to OneDrive
ALTER TABLE mail.channels ADD COLUMN IF NOT EXISTS is_files INT NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS mail.message_files (inbound_id TEXT NOT NULL REFERENCES mail.inbound_emails(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES mail.stored_files(id) ON DELETE CASCADE, PRIMARY KEY (inbound_id, file_id));
CREATE TABLE IF NOT EXISTS mail.backup_files (key TEXT PRIMARY KEY, size_bytes BIGINT NOT NULL, uploaded_at TEXT NOT NULL);
-- a reply's effects wait until it has really gone (Undo leaves the thread as it was)
ALTER TABLE mail.outbound_emails ADD COLUMN IF NOT EXISTS close_after INT NOT NULL DEFAULT 0;
ALTER TABLE mail.outbound_emails ADD COLUMN IF NOT EXISTS started_at TEXT;
`;

export const DEFAULT_ACK = `Dear {{first_name}},

Thank you for writing to {{mailbox_name}}, {{campus}}. We have received your message (Ref: {{ref}}).
Our team will get back to you {{eta}}.

To add details, simply reply to this mail.
This is an automated message.

Regards,
{{mailbox_name}}`;
// Default response targets for a new mailbox (the admin changes them on the mailbox's settings)
export const DEFAULT_SLA = [
  { lane: null, name: 'Needs reply', first_response_mins: 450 },
  { lane: 'important', name: 'Important', first_response_mins: 240 },
];
export const NO_SLA_LANES = ['auto', 'noise']; // auto-handled and noise mail have no human response target
