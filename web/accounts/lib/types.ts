// What the Accounts API sends (src/modules/accounts)
export type VType = 'debit' | 'onaccount' | 'credit';
export const TYPES: Record<VType, string> = { debit: 'Debit', onaccount: 'On account', credit: 'Credit' };
export const MODES = ['Cash', 'Cheque', 'NEFT', 'RTGS', 'UPI', 'DD', 'PhonePe'] as const;
export type Perm =
  | 'dashboard'
  | 'create'
  | 'view_all'
  | 'edit_own'
  | 'edit_all'
  | 'delete'
  | 'print'
  | 'export'
  | 'cash_book'
  | 'masters'
  | 'vendors_view'
  | 'vendors_manage'
  | 'audit'
  | 'people'
  | 'setup';
export interface Access {
  on: boolean;
  use: boolean;
  role: string | null;
  role_text: string | null;
  can: Record<Perm, boolean>;
  desk: boolean;
}
export interface Settings {
  voucher_code: string;
  inst_name: string;
  inst_lines: string;
  logo: string;
  sign_place: string;
  last_no: number;
}
export interface Boot {
  heads: { id: string; name: string; type: string }[];
  blocks: { id: string; name: string }[];
  vendors: { vendor_code: string; name: string }[];
  settings: Settings;
  campus: { id: string; code: string; name: string };
  people: { id: string; name: string }[];
  phones?: { phone: string; name: string }[];
}
export interface Voucher {
  id: string;
  voucher_no: string;
  type: VType;
  date: string;
  head: string;
  ac_name: string;
  received_from: string;
  paid_to: string;
  party: string;
  vendor_code: string;
  recipient_phone: string;
  cleared_on: string;
  oa_status: '' | 'pending' | 'cleared';
  towards: string;
  block: string;
  amount: number;
  amt_words: string;
  mode: string;
  cheque: string;
  prep_by: string;
  checked_by: string;
  remarks: string;
  created_by: string | null;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  can_edit?: boolean;
  can_delete?: boolean;
}
export interface Totals {
  n: number;
  debit: number;
  credit: number;
  onaccount: number;
  oa_pending: number;
}
export interface Vendor {
  id: string;
  vendor_code: string;
  company_name: string;
  contact_name: string;
  name: string;
  phone: string;
  pan: string;
  aadhaar: string;
  email: string;
  address: string;
  gst_number: string;
  bank_details: string;
  work: string;
  agreed: number;
  amt_words: string;
  period_start: string;
  period_end: string;
  auth_by: string;
  auth_role: string;
  auth_place: string;
  remarks: string;
  closed: string;
  paid: number;
  balance: number;
  paid_pct: number;
  payments: number;
  pay_status: 'unpaid' | 'partial' | 'paid';
  agreement: 'active' | 'expiring' | 'expired' | 'not_started' | 'completed' | 'terminated';
}
export interface VendorDetail extends Vendor {
  ledger: {
    id: string;
    voucher_no: string;
    date: string;
    amount: number;
    towards: string;
    mode: string;
    cheque: string;
    counted: boolean;
    balance: number | null;
  }[];
  files: { file_name: string; mime_type: string; size_bytes: number; storage_key: string }[];
  can_manage: boolean;
}
export const AGREEMENT: Record<Vendor['agreement'], string> = {
  active: 'Active',
  expiring: 'Expiring soon',
  expired: 'Expired',
  not_started: 'Not started',
  completed: 'Completed',
  terminated: 'Terminated',
};
export const PAY: Record<Vendor['pay_status'], string> = { unpaid: 'Unpaid', partial: 'Partly paid', paid: 'Fully paid' };
