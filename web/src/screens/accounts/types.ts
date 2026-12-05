export type VType = 'debit' | 'credit' | 'onaccount';
export type Perm = 'view_dashboard' | 'create_voucher' | 'view_all_vouchers' | 'edit_voucher' | 'delete_voucher' | 'print_voucher' | 'export_excel' | 'cash_book' | 'account_heads' | 'view_vendor_ledger' | 'manage_vendors';
export interface Voucher {
  id: string;
  voucher_no: string;
  type: VType;
  type_text: string;
  date: string;
  head: string;
  ac_name: string;
  received_from: string;
  paid_to: string;
  party: string;
  vendor_id: string;
  recipient_phone: string;
  reversal_date: string;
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
}
export interface Lists {
  can: Record<Perm, boolean>;
  admin: boolean;
  types: Record<VType, string>;
  modes: string[];
  perms: [Perm, string, string][];
  heads: { id: string; name: string; type: string }[];
  blocks: { id: string; name: string }[];
  vendors: { vendor_id: string; name: string }[];
  campus: { name: string; code: string };
}
export interface Page {
  page: number;
  size: number;
  total: number;
  sums: { credit: number; debit: number; onaccount: number; pending: number };
  rows: Voucher[];
}
