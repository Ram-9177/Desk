// What the Leads API sends (src/modules/leads/): one lead, the lists, a lead's page, the reports and set up.
export type Status = 'new' | 'trying' | 'callback' | 'interested' | 'won' | 'lost' | 'invalid';
export type Outcome = 'no_answer' | 'callback' | 'interested' | 'won' | 'lost' | 'invalid';
export interface Lead {
  id: string;
  no: number;
  ref: string;
  name: string;
  phone: string;
  phone_text: string;
  email: string;
  course: string;
  city: string;
  message: string;
  source: 'whatsapp' | 'import' | 'manual';
  source_text: string;
  extra: Record<string, string>;
  status: Status;
  status_text: string;
  open: boolean;
  assigned_to: string | null;
  caller: string | null;
  due_at: string | null;
  next_call_at: string | null;
  attempts: number;
  first_call_at: string | null;
  last_call_at: string | null;
  last_message_at: string | null;
  unread: boolean;
  created_at: string;
  closed_at: string | null;
  close_reason: string | null;
  late: boolean;
}
export interface Access {
  on: boolean;
  admin: boolean;
  caller: boolean;
  use: boolean;
  setup: boolean;
  desk: boolean;
  due: number;
  unread: number;
}
export interface ToCall {
  view: 'tocall';
  rows: Lead[];
  pool: Lead[];
  later: number;
  later_next: string | null;
  counts: { late: number; new: number; due: number; today: number; total: number };
}
export interface AllPage {
  view: 'all';
  total: number;
  offset: number;
  rows: Lead[];
}
export interface LeadEvent {
  kind: string;
  outcome: string | null;
  body: string | null;
  actor_name: string | null;
  next_call_at: string | null;
  created_at: string;
}
export interface Detail {
  lead: Lead;
  events: LeadEvent[];
  callers: { id: string; name: string }[];
  outcomes: Record<Outcome, string>;
  lost_reasons: string[];
  retry_min: number;
  can: { assign: boolean; take: boolean; log: boolean };
}
export interface Provider {
  id: string;
  name: string;
  email: string;
  team: boolean;
}
export interface Setup {
  on: boolean;
  link: string;
  key: string | null;
  callers: string[];
  providers: Provider[];
  cfg: { first_call_min: number; retry_min: number; country_code: string; has_app_secret: boolean };
  counts: { open: number; unassigned: number; total: number };
  max_callers: number;
}
export interface Report {
  from: string;
  to: string;
  scope: 'campus' | 'mine';
  received: number;
  by_source: Record<string, number>;
  status: Record<string, number>;
  won: number;
  conv_pct: number | null;
  first_call: { called: number; of: number; median_min: number | null; on_time_pct: number | null; target_min: number; waiting: number };
  calls: number;
  outcomes: Record<string, number>;
  open_now: number;
  late_now: number;
  unassigned: number;
  days: { day: string; received: number; won: number }[];
  callers: {
    id: string;
    name: string;
    caller: boolean;
    leads: number;
    calls: number;
    reached: number;
    won: number;
    conv_pct: number | null;
    open: number;
    late: number;
  }[];
  courses: { course: string; leads: number; won: number }[];
  lost_reasons: { reason: string; n: number }[];
}
export interface Parsed {
  phone: string | null;
  phone_text: string;
  name: string;
  message: string;
  course: string;
  extra: Record<string, string>;
  ok: boolean;
}
