// Shapes shared by the Accounts files: the signed-in person and campus ONE Desk puts on each request, and the rows.
import type { NextFunction, Request, RequestHandler, Response, Router } from 'express';

export interface DeskUser {
  id: string;
  tenant_id: string | null;
  name: string;
  email: string;
  role: 'super_admin' | 'tenant_admin' | 'provider';
  is_active: number;
}
export interface Tenant {
  id: string;
  code: string;
  name: string;
  slug: string;
  timezone: string | null;
  features_off: string | null;
  features_on: string | null;
}
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user: DeskUser;
      tenantId: string | null;
    }
  }
}
export type Handler<T = unknown> = (req: Request, res: Response) => Promise<T> | T;
// what ONE Desk hands to Accounts once at start (see accounts.ts)
export interface Ctx {
  S: Router;
  wrap: (fn: Handler) => RequestHandler;
  mw: (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) => RequestHandler;
  bad: (message: string) => Error;
  notFound: () => Error;
  HttpErr: new (status: number, code: string, message: string) => Error;
  tenantRow: (id: string) => Promise<Tenant | undefined>;
  UPLOAD_DIR: string;
}
export type Type = 'debit' | 'onaccount' | 'credit';
export type Role = 'admin' | 'accountant' | 'clerk' | 'viewer';
export interface Member {
  tenant_id: string;
  user_id: string;
  role: Role;
  add_perms: string | null;
  remove_perms: string | null;
}
export interface Voucher {
  id: string;
  tenant_id: string;
  voucher_no: string;
  type: Type;
  date: string;
  head: string;
  ac_name: string | null;
  received_from: string | null;
  paid_to: string | null;
  vendor_code: string | null;
  recipient_phone: string | null;
  cleared_on: string | null;
  towards: string;
  block: string | null;
  amount: string | number;
  amt_words: string | null;
  mode: string;
  cheque: string | null;
  prep_by: string | null;
  checked_by: string | null;
  remarks: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
  updated_by_name: string | null;
  updated_at: string | null;
  deleted_at: string | null;
}
export interface Vendor {
  id: string;
  tenant_id: string;
  vendor_code: string;
  company_name: string | null;
  contact_name: string | null;
  phone: string | null;
  pan: string | null;
  aadhaar: string | null;
  email: string | null;
  address: string | null;
  gst_number: string | null;
  bank_details: string | null;
  work: string | null;
  agreed: string | number;
  amt_words: string | null;
  period_start: string | null;
  period_end: string | null;
  auth_by: string | null;
  auth_role: string | null;
  auth_place: string | null;
  remarks: string | null;
  closed: 'completed' | 'terminated' | null;
  created_by_name: string | null;
  created_at: string;
  updated_at: string | null;
}
export interface Settings {
  tenant_id: string;
  voucher_code: string | null;
  inst_name: string | null;
  inst_lines: string | null;
  logo: string | null;
  sign_place: string | null;
  last_no: number;
  last_vendor_no: number;
}
