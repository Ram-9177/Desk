// Shapes shared by the Leads files: what ONE Desk hands in at start, the campus and the rows.
import type { Express, Request, RequestHandler, Response, Router } from 'express';
import type { DeskUser, Tenant as DeskTenant } from '../accounts/types.ts';

export type { DeskUser };
export interface Tenant extends DeskTenant {
  is_active: number;
  leads_on: number | null;
  leads_key: string | null;
  leads_cfg: string | null;
  work_start?: string | null;
}
export type Status = 'new' | 'trying' | 'callback' | 'interested' | 'won' | 'lost' | 'invalid';
export type Outcome = 'no_answer' | 'callback' | 'interested' | 'won' | 'lost' | 'invalid';
export type Source = 'whatsapp' | 'import' | 'manual';
export interface Lead {
  id: string;
  tenant_id: string;
  lead_no: number;
  name: string | null;
  phone: string;
  email: string | null;
  course: string | null;
  city: string | null;
  message: string | null;
  source: Source;
  extra: string | null;
  status: Status;
  assigned_to: string | null;
  assigned_at: string | null;
  due_at: string | null;
  next_call_at: string | null;
  attempts: number | null;
  first_call_at: string | null;
  last_call_at: string | null;
  last_message_at: string | null;
  unread: number | null;
  closed_at: string | null;
  closed_by: string | null;
  close_reason: string | null;
  created_at: string;
  updated_at: string | null;
}
// one lead as the bot, a spreadsheet row or a tele-caller gives it
export interface Item {
  phone: string;
  name: string;
  message: string;
  course: string;
  email: string;
  city: string;
  id?: string;
  at?: string | null;
  extra: Record<string, string>;
}
export interface Cfg {
  first_call_min: number;
  retry_min: number;
  country_code: string;
  app_secret: string;
}
export interface Person {
  id: string;
  name: string;
}
export type Handler<T = unknown> = (req: Request, res: Response) => Promise<T> | T;
// what ONE Desk hands to Leads once at start (see leads.ts)
export interface Ctx {
  app: Express;
  S: Router;
  wrap: (fn: Handler) => RequestHandler;
  bad: (message: string) => Error;
  notFound: () => Error;
  HttpErr: new (status: number, code: string, message: string) => Error;
  limit: (key: string, max: number, ms?: number) => void;
  tenantRow: (id: string) => Promise<Tenant | undefined>;
  base: () => string;
}
