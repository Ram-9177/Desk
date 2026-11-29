// Accounts roles and permissions, as the voucher system defines them (admin1-users.js: ALL_PERMS, USER_DEFAULTS, ADMIN_DEFAULTS;
// voucher.js: publicUser, voucherScopedPermissions). The desk's Settings → Accounts access uses these names and defaults.

// [key, label, group] in the voucher system's own order and wording
export const PERMISSIONS = [
  ['view_dashboard', 'View Dashboard', 'Overview'], ['view_analytics', 'View Analytics', 'Overview'],
  ['create_voucher', 'Create Voucher', 'Vouchers'], ['view_own_vouchers', 'View Own Vouchers', 'Vouchers'], ['view_all_vouchers', 'View All Vouchers', 'Vouchers'],
  ['edit_voucher', 'Edit Voucher', 'Vouchers'], ['delete_voucher', 'Delete Voucher', 'Vouchers'], ['print_voucher', 'Print Voucher', 'Vouchers'],
  ['export_excel', 'Export Excel', 'Reports & tools'], ['cash_book', 'Cash Book', 'Reports & tools'], ['link_excel', 'Link Excel', 'Reports & tools'],
  ['printer_setup', 'Printer Setup', 'Reports & tools'], ['account_heads', 'Account Heads', 'Reports & tools'],
  ['view_vendor_ledger', 'View Vendor Ledger', 'Vendors'], ['manage_vendors', 'Manage Vendors & Agreements', 'Vendors'],
  ['create_users', 'Create Users', 'Users'], ['reset_passwords', 'Reset Passwords', 'Users'], ['block_users', 'Block Users', 'Users'],
  ['create_admin', 'Create Admin', 'Administration'], ['manage_permissions', 'Manage Permissions', 'Administration'],
  ['manage_colleges', 'Manage Colleges', 'Administration'], ['change_admin_key', 'Change Admin Key', 'Administration'], ['view_audit', 'View Audit', 'Administration'],
];
export const PERMISSION_KEYS = PERMISSIONS.map(p => p[0]);
const USER_DEFAULTS = ['create_voucher', 'view_own_vouchers', 'print_voucher', 'view_vendor_ledger'];
const ADMIN_DEFAULTS = ['view_dashboard', 'view_analytics', 'create_voucher', 'view_own_vouchers', 'view_all_vouchers', 'edit_voucher', 'print_voucher',
  'export_excel', 'cash_book', 'link_excel', 'printer_setup', 'account_heads', 'view_vendor_ledger', 'manage_vendors', 'create_users', 'reset_passwords', 'block_users'];
// [key, label, what it means, its default permissions, every college?]
export const ROLES = [
  ['user', 'User', 'Makes and prints their own vouchers; sees on-account vouchers', USER_DEFAULTS, false],
  ['admin', 'Admin', "Every voucher of their colleges, reports, vendors, and the college's users", ADMIN_DEFAULTS, false],
  ['head', 'Head', 'Everything, in every college', PERMISSION_KEYS, true],
];
// RBAC: what a campus admin of the desk may give (the super admin may give everything). The Administration permissions and
// the Head role change who runs Accounts itself: only the super admin gives those.
export const SUPER_ONLY_PERMISSIONS = ['create_admin', 'manage_permissions', 'manage_colleges', 'change_admin_key', 'view_audit'];
export const SUPER_ONLY_ROLES = ['head'];

// The voucher system's own rule (voucher.js voucherScopedPermissions): an admin always sees all vouchers, a user only their own
export function scoped(role, perms) {
  let p = [...new Set(perms.filter(k => PERMISSION_KEYS.includes(k)))];
  if (role === 'user') { p = p.filter(k => k !== 'view_all_vouchers'); if (!p.includes('view_own_vouchers')) p.push('view_own_vouchers'); }
  else if (!p.includes('view_all_vouchers')) p.push('view_all_vouchers');
  return PERMISSION_KEYS.filter(k => p.includes(k)); // in the list's order
}
