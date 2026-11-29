// Copied from stmarys-accounts functions/api/public/voucher/x.js. The only change: the CREATE TABLE / ALTER TABLE lines in
// initializeSchema are in accounts/d1.js (PostgreSQL). Keep the rest in step with that repository.
const SESSION_DAYS = 14;
const MIN_PASSWORD_LENGTH = 8;
const RESERVED_USERNAMES = ['admin', 'admin1', 'admin_stmw', 'admin_smhyd', 'baji', 'superadmin'];
const MAX_VENDOR_JSON_BYTES = 1900000; // D1 rows are limited to ~2MB
const MAX_BULK_VENDORS = 500;
const ALLOWED_FILE_TYPES = ['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'image/png', 'image/jpeg'];
const PBKDF2_ITERATIONS = 100000;
const LEGACY_SHA256 = 'legacy-sha256';
const API_VERSION = 'voucher-api-ddmmyyyy-slash-v16';
const schemaReady = new WeakMap();

// Permission constants
const VIEW_DASHBOARD = 'view_dashboard';
const VIEW_ANALYTICS = 'view_analytics';
const CREATE_VOUCHER = 'create_voucher';
const VIEW_OWN_VOUCHERS = 'view_own_vouchers';
const VIEW_ALL_VOUCHERS = 'view_all_vouchers';
const EDIT_VOUCHER = 'edit_voucher';
const DELETE_VOUCHER = 'delete_voucher';
const PRINT_VOUCHER = 'print_voucher';
const EXPORT_EXCEL = 'export_excel';
const CASH_BOOK = 'cash_book';
const LINK_EXCEL = 'link_excel';
const PRINTER_SETUP = 'printer_setup';
const ACCOUNT_HEADS = 'account_heads';
const CREATE_USERS = 'create_users';
const RESET_PASSWORDS = 'reset_passwords';
const BLOCK_USERS = 'block_users';
const CREATE_ADMIN = 'create_admin';
const MANAGE_PERMISSIONS = 'manage_permissions';
const MANAGE_COLLEGES = 'manage_colleges';
const CHANGE_ADMIN_KEY = 'change_admin_key';
const VIEW_AUDIT = 'view_audit';
const VIEW_VENDOR_LEDGER = 'view_vendor_ledger';
const MANAGE_VENDORS = 'manage_vendors';
const USERNAME_RE = /^[a-z0-9._@-]{1,64}$/;

export async function onRequest(context) {
  const request = context.request;
  if (request.method === 'OPTIONS') return new Response('', { status: 204 });
  if (request.method !== 'POST') return send({ error: 'Method not allowed', version: API_VERSION }, 405);
  if (!sameOrigin(request)) return send({ error: 'Cross-origin request rejected', version: API_VERSION }, 403);
  try {
    return await handle(context);
  } catch (err) {
    const status = err && err.expose ? safeStatus(err.status) : 500;
    // Only messages we threw on purpose reach the client; internal errors
    // (SQL, runtime) are logged server-side and replaced with a generic message.
    if (status >= 500) console.error('voucher api error', err && err.stack ? err.stack : err);
    return send({
      error: err && err.expose ? String(err.message) : 'Server error. Please try again.',
      status: status,
      version: API_VERSION
    }, status);
  }
}

function sameOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) return true; // non-browser clients / same-origin requests in some browsers
  try { return new URL(origin).host === new URL(request.url).host; } catch (e) { return false; }
}

async function handle(context) {
  const request = context.request;
  const env = context.env || {};
  const body = await request.json().catch(function () { return {}; });
  const action = String(body.action || '');
  const ip = request.headers.get('cf-connecting-ip') || '';

  if (action === 'health') return send({ ok: true, version: API_VERSION, db: !!env.DB });
  if (!env.DB) throwError('D1 binding DB missing. Binding name must be DB.', 500);

  await ensureSchema(env.DB, env);

  if (action === 'listAdmins') return await listAdmins(env.DB, body);
  if (action === 'signup' || action === 'bootstrapAdmin') {
    await rateLimit(env.DB, 'bootstrap:' + ip, 5, 3600);
    return await bootstrapAdmin(env.DB, body, ip);
  }
  if (action === 'login') return await login(env.DB, request, body, ip);
  if (action === 'logout') return await logout(env.DB, request, body.token);

  const session = await requireSession(env.DB, request, body.token);
  const user = session.user;
  const isAdmin1 = isSuperAdmin(user);

  if (action === 'validateSession') return await validateSession(env.DB, session);
  if (action === 'changeOwnPassword') {
    await rateLimit(env.DB, 'pwchange:' + user.username, 10, 3600);
    return await changeOwnPassword(env.DB, session, body, ip);
  }
  if (Number(user.must_change_password || 0) === 1) {
    throwError('Password change required before continuing.', 403);
  }

  if (action === 'syncData') return await syncData(env.DB, user, body);

  if (action === 'listVouchers') {
    return await listVouchers(env.DB, user, body);
  }
  if (action === 'saveVoucher') {
    const v = body.voucher || {};
    const id = Number(v.id || 0);
    const canUpdate = id > 0 && id < 100000000000;
    if (canUpdate) {
      if (!isAdmin1 && !hasPermission(user, 'edit_voucher') && v.type !== 'onaccount') {
        throwError('Access denied. Missing edit_voucher permission.', 403);
      }
    } else {
      if (!isAdmin1 && !hasPermission(user, 'create_voucher')) {
        throwError('Access denied. Missing create_voucher permission.', 403);
      }
    }
    return await saveVoucher(env.DB, user, body.voucher, ip);
  }
  if (action === 'deleteVoucher') {
    if (!isAdmin1 && !hasPermission(user, 'delete_voucher')) {
      throwError('Access denied. Missing delete_voucher permission.', 403);
    }
    return await deleteVoucher(env.DB, user, body.id, ip);
  }
  if (action === 'listHeads') return await listHeads(env.DB, user, body);
  if (action === 'listVendors') return await listVendors(env.DB, user, body);
  if (action === 'saveVendor') {
    if (!isAdmin1 && !hasPermission(user, 'manage_vendors')) {
      throwError('Access denied. Missing manage_vendors permission.', 403);
    }
    return await saveVendor(env.DB, user, body, ip);
  }
  if (action === 'saveVendorsBulk') {
    if (!isAdmin1 && !hasPermission(user, 'manage_vendors')) {
      throwError('Access denied. Missing manage_vendors permission.', 403);
    }
    await rateLimit(env.DB, 'vendorbulk:' + user.username, 20, 3600);
    return await saveVendorsBulk(env.DB, user, body, ip);
  }
  if (action === 'deleteVendor') {
    if (!isAdmin1 && !hasPermission(user, 'manage_vendors')) {
      throwError('Access denied. Missing manage_vendors permission.', 403);
    }
    return await deleteVendor(env.DB, user, body, ip);
  }
  if (action === 'addHead') {
    if (!isAdmin1 && !hasPermission(user, 'account_heads')) {
      throwError('Access denied. Missing account_heads permission.', 403);
    }
    return await addHead(env.DB, user, body, ip);
  }
  if (action === 'listBlocks') return await listBlocks(env.DB, user, body);
  if (action === 'addBlock') {
    if (!isAdmin1 && !hasPermission(user, 'account_heads')) {
      throwError('Access denied. Missing block permission.', 403);
    }
    return await addBlock(env.DB, user, body, ip);
  }
  if (action === 'listUsers') {
    if (!isAdmin1 && !hasPermission(user, 'create_users') && !hasPermission(user, 'create_admin') && !hasPermission(user, 'manage_permissions') && !hasPermission(user, 'reset_passwords') && !hasPermission(user, 'block_users') && !hasPermission(user, 'manage_colleges') && !hasPermission(user, 'change_admin_key') && !hasPermission(user, 'view_audit')) {
      throwError('Access denied. Missing permissions.', 403);
    }
    return await listUsers(env.DB, user);
  }
  if (action === 'createUser') {
    const requestedRole = body.role === 'admin' ? 'admin' : 'user';
    if (!isAdmin1) {
      if (requestedRole === 'admin') {
        if (!hasPermission(user, 'create_admin')) {
          throwError('Access denied. Missing create_admin permission.', 403);
        }
      } else {
        if (!hasPermission(user, 'create_users')) {
          throwError('Access denied. Missing create_users permission.', 403);
        }
      }
    }
    await rateLimit(env.DB, 'createuser:' + user.username, 60, 3600);
    return await createUser(env.DB, user, body, ip);
  }
  if (action === 'updateUserPermissions') {
    if (!isAdmin1) {
      if (!hasPermission(user, 'manage_permissions')) {
        throwError('Access denied. Missing manage_permissions permission.', 403);
      }
      if (body.role === 'admin' && !hasPermission(user, 'create_admin')) {
        throwError('Access denied. Missing create_admin permission to promote to admin.', 403);
      }
    }
    return await updateUserPermissions(env.DB, user, body, ip);
  }
  if (action === 'setUserStatus') {
    if (!isAdmin1 && !hasPermission(user, 'block_users')) {
      throwError('Access denied. Missing block_users permission.', 403);
    }
    return await setUserStatus(env.DB, user, body, ip);
  }
  if (action === 'deleteUser') {
    if (!isAdmin1 && !hasPermission(user, 'block_users')) {
      throwError('Access denied. Missing block_users permission.', 403);
    }
    return await deleteUser(env.DB, user, body, ip);
  }
  if (action === 'resetPassword') {
    const target = actualUsername(body.username);
    if (isSuperAdmin(target)) {
      if (!isAdmin1 && !hasPermission(user, 'change_admin_key')) {
        throwError('Access denied. Missing change_admin_key permission.', 403);
      }
    } else {
      if (!isAdmin1 && !hasPermission(user, 'reset_passwords')) {
        throwError('Access denied. Missing reset_passwords permission.', 403);
      }
    }
    await rateLimit(env.DB, 'pwreset:' + user.username, 30, 3600);
    return await resetUserPassword(env.DB, user, body, ip);
  }
  if (action === 'listAudit') {
    if (!isAdmin1 && !hasPermission(user, 'view_audit')) {
      throwError('Access denied. Missing view_audit permission.', 403);
    }
    return await listAudit(env.DB);
  }

  return send({ error: 'Unknown action', action: action, version: API_VERSION }, 400);
}

function send(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status: safeStatus(status || 200),
    headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, headers || {})
  });
}
function safeStatus(status) { const n = Number(status); return Number.isInteger(n) && n >= 200 && n <= 599 ? n : 500; }
function throwError(message, status) { const e = new Error(message); e.status = status || 400; e.expose = true; throw e; }
async function adminOnly(user, fn) { if (!user || user.role !== 'admin') throwError('Access denied. Only admin1 can do this.', 403); return await fn(); }
function now() { return new Date().toISOString(); }
function clean(v, max) { return String(v == null ? '' : v).trim().replace(/\s+/g, ' ').slice(0, max || 2000); }
function norm(v) { return clean(v, 250).toLowerCase(); }
function amount(v) { return Math.round(Number(v || 0)); }
function isSuperAdmin(user) { const username = norm(typeof user === 'string' ? user : user && user.username); return username === 'admin' || username === 'admin_stmw' || username === 'admin_smhyd' || username === 'baji'; }
function actualUsername(name) { const u = norm(name); if (u === 'admin' || u === 'admin1') return 'admin'; if (u === 'admin2') return 'user2'; if (u === 'admin3') return 'user3'; return u; }
function uiUsername(name) { const u = norm(name); if (u === 'admin' || u === 'admin_stmw' || u === 'admin_smhyd') return 'admin1'; if (u === 'user2') return 'admin2'; if (u === 'user3') return 'admin3'; return u; }

function parsePerms(user) {
  if (isSuperAdmin(user)) return ['*'];
  let permsStr = user.permissions || '';
  if (!permsStr) {
    permsStr = user.role === 'admin' ? 
      'view_dashboard,view_analytics,create_voucher,view_own_vouchers,view_all_vouchers,edit_voucher,print_voucher,export_excel,cash_book,link_excel,printer_setup,account_heads,view_vendor_ledger,manage_vendors,create_users,reset_passwords,block_users' :
      'create_voucher,view_own_vouchers,print_voucher,view_vendor_ledger';
  }
  return permsStr.split(',').map(p => p.trim()).filter(Boolean);
}
function parseCollegeAccess(user) {
  if (isSuperAdmin(user)) return ['*'];
  let accessStr = user.college_access || '';
  if (!accessStr) accessStr = user.college || 'smgg';
  return accessStr.split(',').map(c => { let x = c.trim().toLowerCase(); return x === 'smg' ? 'smgg' : x; }).filter(Boolean);
}
function hasPerm(user, perm) {
  if (isSuperAdmin(user)) return true;
  return parsePerms(user).includes(perm);
}
function hasPermission(user, perm) { return hasPerm(user, perm); }
function isVoucherAdmin(user) {
  return !!user && (
    isSuperAdmin(user) ||
    user.role === 'admin' ||
    user.custom_role === 'head'
  );
}
function need(user, permission) {
  if (!hasPerm(user, permission)) throwError('Access denied. Missing ' + permission, 403);
}
function needAny(user, permissions) {
  if (isSuperAdmin(user)) return;
  const perms = parsePerms(user);
  if (!permissions.some(p => perms.includes(p))) throwError('Access denied. Missing required permissions.', 403);
}

function publicUser(u) {
  const isMain = isSuperAdmin(u);
  const allPerms = [
    'view_dashboard', 'view_analytics', 'create_voucher', 'view_own_vouchers', 'view_all_vouchers',
    'edit_voucher', 'delete_voucher', 'print_voucher', 'export_excel', 'cash_book', 'link_excel',
    'printer_setup', 'account_heads', 'view_vendor_ledger', 'manage_vendors', 'create_users', 'reset_passwords', 'block_users', 'create_admin',
    'manage_permissions', 'manage_colleges', 'change_admin_key', 'view_audit'
  ].join(',');
  return {
    username: uiUsername(u.username),
    fullName: u.username === 'baji' ? (u.full_name || 'Baji') : (isMain ? 'Main Administrator' : (u.full_name || '')),
    role: u.custom_role || u.role,
    status: u.status,
    college: u.college === 'smg' ? 'smgg' : u.college,
    collegeAccess: isMain ? 'smgg,smwec,smhyd' : parseCollegeAccess(u).join(','),
    permissions: isMain ? allPerms : voucherScopedPermissions(u.role, parsePerms(u).join(',')),
    mustChangePassword: Number(u.must_change_password || 0) === 1
  };
}

function allowedCollege(user, requested) {
  const req = clean(requested || user.college || 'smgg', 20);
  if (isSuperAdmin(user)) return req;
  const allowed = parseCollegeAccess(user);
  if (!allowed.length) {
    const primary = clean(user.college || 'smgg', 20);
    if (req !== primary) throwError('Access denied. College is outside your access.', 403);
    return primary;
  }
  if (!allowed.includes('*') && !allowed.includes(req)) throwError('Access denied. College is outside your access.', 403);
  return req;
}

function csvList(v) {
  return clean(v || '', 2000).split(',').map(function (p) { return p.trim(); }).filter(Boolean);
}
function voucherScopedPermissions(role, value) {
  let permissions = csvList(value);
  if (role === 'admin') {
    if (!permissions.includes(VIEW_ALL_VOUCHERS)) permissions.push(VIEW_ALL_VOUCHERS);
  } else {
    permissions = permissions.filter(function (permission) { return permission !== VIEW_ALL_VOUCHERS; });
    if (!permissions.includes(VIEW_OWN_VOUCHERS)) permissions.push(VIEW_OWN_VOUCHERS);
  }
  return Array.from(new Set(permissions)).join(',');
}
function normalizeCollegeAccess(college, value) {
  return Array.from(new Set([clean(college || 'smgg', 20).toLowerCase()].concat(csvList(value).map(function(c){return c.toLowerCase();})))).join(',');
}
function assertPassword(password) {
  const p = String(password || '');
  if (p.length < MIN_PASSWORD_LENGTH) throwError('Password must be at least ' + MIN_PASSWORD_LENGTH + ' characters', 400);
  if (p.length > 256) throwError('Password is too long', 400);
  if (/^stmarys@1234$/i.test(p)) throwError('This default password is not allowed. Choose a unique password.', 400);
}
function assertAssignableAccess(actor, role, college, collegeAccess, permissions, customRole) {
  if (isSuperAdmin(actor)) return;
  const actorPerms = parsePerms(actor);
  const actorColleges = parseCollegeAccess(actor);
  const requestedColleges = Array.from(new Set([college].concat(csvList(collegeAccess || college)).filter(Boolean)));
  if (!actorColleges.includes('*')) {
    requestedColleges.forEach(function (c) {
      if (!actorColleges.includes(c)) throwError('Access denied. Cannot assign college outside your access.', 403);
    });
  }
  if (role === 'admin' && !actorPerms.includes('create_admin')) {
    throwError('Access denied. Missing create_admin permission.', 403);
  }
  if (customRole === 'head' && actor.custom_role !== 'head') {
    throwError('Access denied. Only a main administrator or Head can assign the Head role.', 403);
  }
  csvList(permissions).forEach(function (p) {
    if (p === VIEW_OWN_VOUCHERS || p === VIEW_ALL_VOUCHERS) return;
    if (!actorPerms.includes(p)) throwError('Access denied. Cannot assign permission: ' + p, 403);
  });
}

function canManageTarget(actor, target) {
  if (isSuperAdmin(actor)) return true;
  if (!target || isSuperAdmin(target)) return false;
  if (target.custom_role === 'head' && actor.custom_role !== 'head') return false;
  const actorColleges = parseCollegeAccess(actor);
  const targetCollege = clean(target.college || 'smgg', 20).toLowerCase();
  return actorColleges.includes('*') || actorColleges.includes(targetCollege);
}

function assertManageTarget(actor, target) {
  if (!target) throwError('User not found', 404);
  if (target.custom_role === 'head' && !isSuperAdmin(actor) && actor.custom_role !== 'head') {
    throwError('Access denied. Only a main administrator or Head can manage a Head user.', 403);
  }
  if (!canManageTarget(actor, target)) {
    throwError('Access denied. User is outside your college access.', 403);
  }
  assertNotMorePrivileged(actor, target);
}

// A non-super admin must never be able to take over (reset, block, edit,
// delete) an account that holds permissions or roles they do not have.
function assertNotMorePrivileged(actor, target) {
  if (isSuperAdmin(actor)) return;
  if (isSuperAdmin(target)) throwError('Access denied. Main administrators can only be managed by a main administrator.', 403);
  if (target.role === 'admin' && !hasPerm(actor, CREATE_ADMIN)) throwError('Access denied. Missing create_admin permission to manage admins.', 403);
  const actorPerms = parsePerms(actor);
  const extra = parsePerms(target).filter(function (p) { return p !== VIEW_OWN_VOUCHERS && p !== VIEW_ALL_VOUCHERS && !actorPerms.includes(p); });
  if (extra.length) throwError('Access denied. Target user has permissions you do not have: ' + extra.join(', '), 403);
}

function assertResetTarget(actor, target) {
  if (!target) throwError('User not found', 404);
  if (isSuperAdmin(actor)) return;
  if (target.custom_role === 'head' && actor.custom_role !== 'head') {
    throwError('Access denied. Only a main administrator or Head can manage a Head user.', 403);
  }
  const actorColleges = parseCollegeAccess(actor);
  const targetCollege = clean(target.college || 'smgg', 20).toLowerCase();
  if (!actorColleges.includes('*') && !actorColleges.includes(targetCollege)) {
    throwError('Access denied. User is outside your college access.', 403);
  }
  if (isSuperAdmin(target)) {
    if (!hasPerm(actor, CHANGE_ADMIN_KEY)) throwError('Access denied. Missing change_admin_key permission.', 403);
    return;
  }
  assertNotMorePrivileged(actor, target);
}

function userListRow(row) {
  return Object.assign({}, row, {
    username: uiUsername(row.username),
    role: row.custom_role || row.role,
    permissions: voucherScopedPermissions(row.role, parsePerms(row).join(','))
  });
}

function cookieToken(request, bodyToken) { if (bodyToken) return String(bodyToken); const c = request.headers.get('cookie') || ''; const m = c.match(/(?:^|;\s*)SMV_SESSION=([^;]+)/); return m ? decodeURIComponent(m[1]) : ''; }
function sessionCookie(token, maxAgeSeconds) { return 'SMV_SESSION=' + encodeURIComponent(token || '') + '; Path=/; Max-Age=' + Number(maxAgeSeconds || 0) + '; HttpOnly; Secure; SameSite=Lax'; }

async function ensureSchema(DB, env) {
  const initialPassword = env && (env.ADMIN1_INITIAL_PASSWORD || env.ADMIN_BOOTSTRAP_PASSWORD);
  const ready = schemaReady.get(DB);
  if (ready && ready.initialPassword === initialPassword) return;
  // Cache only completed initialization; request I/O stays in its own invocation.
  await initializeSchema(DB, env);
  schemaReady.set(DB, { initialPassword: initialPassword });
}

async function initializeSchema(DB, env) {
  // ONE Desk: the tables are created in PostgreSQL by accounts/d1.js (createSchema) before the first request
  const initialPassword = env && (env.ADMIN1_INITIAL_PASSWORD || env.ADMIN_BOOTSTRAP_PASSWORD);
  const admin = await DB.prepare('SELECT username FROM users WHERE username=?').bind('admin').first();
  const adminStmw = await DB.prepare('SELECT username FROM users WHERE username=?').bind('admin_stmw').first();
  const adminSmhyd = await DB.prepare('SELECT username FROM users WHERE username=?').bind('admin_smhyd').first();
  if (initialPassword && (!admin || !adminStmw || !adminSmhyd)) {
    await createInitialAdmin(DB, String(initialPassword), '', 'smgg', 'env-bootstrap', '', !admin, !adminStmw, !adminSmhyd);
  } else {
    const createdAt = now();
    if (admin && !adminStmw) {
      await DB.prepare("INSERT INTO users(username,password_salt,password_hash,role,status,college,full_name,permissions,college_access,must_change_password,created_at,updated_at,custom_role) SELECT 'admin_stmw',password_salt,password_hash,'admin','active','smwec','Main Administrator (STMW)','*','*',0,?,?,NULL FROM users WHERE username='admin'").bind(createdAt,createdAt).run();
      await audit(DB,'system','bootstrap_admin','user','admin_stmw','STMW administrator created from main administrator credentials','');
    }
    if (admin && !adminSmhyd) {
      await DB.prepare("INSERT INTO users(username,password_salt,password_hash,role,status,college,full_name,permissions,college_access,must_change_password,created_at,updated_at,custom_role) SELECT 'admin_smhyd',password_salt,password_hash,'admin','active','smhyd','Main Administrator (SMHYD)','*','*',0,?,?,NULL FROM users WHERE username='admin'").bind(createdAt,createdAt).run();
      await audit(DB,'system','bootstrap_admin','user','admin_smhyd','SMHYD administrator created from main administrator credentials','');
    }
  }
}

async function addSchemaColumn(DB, sql) {
  try { await DB.prepare(sql).run(); }
  catch (error) {
    if (!/duplicate column name/i.test(error && error.message || '')) throw error;
  }
}

async function createInitialAdmin(DB, password, passwordHash, college, actor, ip, createAdmin = true, createAdminStmw = true, createAdminSmhyd = true) {
  if (String(password || '').length >= 6) {
    const hp = await hashPassword(String(password));
    if (createAdmin) await DB.prepare('INSERT INTO users(username,password_salt,password_hash,role,status,college,full_name,permissions,college_access,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind('admin',hp.salt,hp.hash,'admin','active',clean(college||'smgg',20),'Main Administrator','*','*',0,now(),now()).run();
    if (createAdminStmw) await DB.prepare('INSERT INTO users(username,password_salt,password_hash,role,status,college,full_name,permissions,college_access,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind('admin_stmw',hp.salt,hp.hash,'admin','active','smwec','Main Administrator (STMW)','*','*',0,now(),now()).run();
    if (createAdminSmhyd) await DB.prepare('INSERT INTO users(username,password_salt,password_hash,role,status,college,full_name,permissions,college_access,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind('admin_smhyd',hp.salt,hp.hash,'admin','active','smhyd','Main Administrator (SMHYD)','*','*',0,now(),now()).run();
  } else if (passwordHash) {
    if (createAdmin) await DB.prepare('INSERT INTO users(username,password_salt,password_hash,role,status,college,full_name,permissions,college_access,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind('admin',LEGACY_SHA256,clean(passwordHash,200),'admin','active',clean(college||'smgg',20),'Main Administrator','*','*',0,now(),now()).run();
    if (createAdminStmw) await DB.prepare('INSERT INTO users(username,password_salt,password_hash,role,status,college,full_name,permissions,college_access,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind('admin_stmw',LEGACY_SHA256,clean(passwordHash,200),'admin','active','smwec','Main Administrator (STMW)','*','*',0,now(),now()).run();
    if (createAdminSmhyd) await DB.prepare('INSERT INTO users(username,password_salt,password_hash,role,status,college,full_name,permissions,college_access,must_change_password,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').bind('admin_smhyd',LEGACY_SHA256,clean(passwordHash,200),'admin','active','smhyd','Main Administrator (SMHYD)','*','*',0,now(),now()).run();
  } else {
    throwError('Admin password must be at least 6 characters',400);
  }
  await audit(DB,actor||'system','bootstrap_admin','user','admin','Initial admin1 created',ip);
  return send({ok:true,user:'admin1',version:API_VERSION});
}

async function bootstrapAdmin(DB, body, ip) {
  const countRow = await DB.prepare('SELECT COUNT(*) AS c FROM users').first();
  if (Number((countRow && countRow.c) || 0) > 0) throwError('Public sign up is disabled. Only admin1 can create users.',403);
  const username = actualUsername(body.username);
  if (username !== 'admin') throwError('First account must be admin1.',400);
  assertPassword(body.password);
  return await createInitialAdmin(DB, String(body.password || ''), '', body.college || 'smgg', 'first-run', ip);
}

async function listAdmins(DB, body) {
  const college = clean(body.college || 'smgg', 20);
  const r = await DB.prepare("SELECT username,role,college,status FROM users WHERE status='active' ORDER BY username").all();
  const out = [];
  (r.results || []).forEach(function (u) {
    const mapped = uiUsername(u.username);
    const isCampusAdmin = college === 'smwec' ? u.username === 'admin_stmw' : (college === 'smhyd' ? u.username === 'admin_smhyd' : u.username === 'admin');
    if (mapped === 'admin1' && isCampusAdmin) out.push('admin1');
    else if (u.username === 'baji') out.push('baji');
    else if ((u.college || 'smgg') === college && ['admin2','admin3'].indexOf(mapped) !== -1) out.push(mapped);
  });
  return send({ usernames: Array.from(new Set(out)), version: API_VERSION });
}
async function login(DB, request, body, ip) {
  const requested = norm(body.username);
  // Throttle by IP and by account before doing any work.
  const ipKey = 'login-ip:' + ip, userKey = 'login-user:' + requested;
  const hits = await readHitsMany(DB, [ipKey, userKey], 900);
  if (hits[ipKey] >= 200 || hits[userKey] >= 10) throwError('Too many failed login attempts. Please wait 15 minutes and try again.', 429);
  const rootLogin = requested === 'superadmin';
  let user = null;
  if (['admin','admin1','admin_stmw','admin_smhyd'].indexOf(requested) === -1) {
    const candidates = rootLogin
      ? [clean(body.college,20) === 'smwec' ? 'admin_stmw' : (clean(body.college,20) === 'smhyd' ? 'admin_smhyd' : 'admin')]
      : Array.from(new Set([actualUsername(requested), requested]));
    for (const c of candidates) { user = await DB.prepare('SELECT * FROM users WHERE username=?').bind(c).first(); if (user) break; }
  }
  // Always run the password check so response time and message do not reveal
  // whether the account exists.
  const ok = user ? await verifyLogin(body, user) : (await hashPassword(String(body.password || 'x')), false);
  if (!ok) {
    await recordHit(DB, ipKey, 900);
    await recordHit(DB, userKey, 900);
    await audit(DB, requested || 'unknown', 'login_failed', 'user', requested, 'Invalid credentials', ip);
    throwError('Invalid username or password', 401);
  }
  if (user.status !== 'active') throwError('User is blocked. Contact admin1.', 403);
  if (hits[userKey] > 0) await clearHits(DB, userKey);
  if (user.password_salt === LEGACY_SHA256) {
    // Upgrade legacy unsalted SHA-256 hashes to PBKDF2 on successful login.
    const hp = await hashPassword(String(body.password));
    await DB.prepare('UPDATE users SET password_salt=?,password_hash=? WHERE username=?').bind(hp.salt, hp.hash, user.username).run();
  }
  const token = randomHex(32);
  const exp = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  await DB.prepare('INSERT INTO sessions(token,username,expires_at,created_at) VALUES(?,?,?,?)').bind(token, user.username, exp, now()).run();
  await DB.prepare('UPDATE users SET last_login=?,updated_at=? WHERE username=?').bind(now(), now(), user.username).run();
  await audit(DB, user.username, 'login', 'user', user.username, 'Login successful', ip);
  return send({ token: token, user: publicUser(user), version: API_VERSION }, 200, { 'set-cookie': sessionCookie(token, SESSION_DAYS * 86400) });
}
// Legacy accounts: only the plaintext password is accepted (a client-sent hash
// would let anyone holding a leaked hash log in without knowing the password).
async function verifyLogin(body, user) { const password = String(body.password || ''); if (!password || password.length > 256) return false; if (user.password_salt === LEGACY_SHA256) return safeEqual(await sha256Hex(password), user.password_hash); return await verifyPassword(password, user.password_salt, user.password_hash); }
async function logout(DB, request, bodyToken) { const token = cookieToken(request, bodyToken); if (token) await DB.prepare('DELETE FROM sessions WHERE token=? OR expires_at<?').bind(token, now()).run(); return send({ ok: true, version: API_VERSION }, 200, { 'set-cookie': sessionCookie('', 0) }); }
async function requireSession(DB, request, bodyToken) { const token = cookieToken(request, bodyToken); if (!token) throwError('Login required', 401); const row = await DB.prepare('SELECT u.* FROM sessions s JOIN users u ON u.username=s.username WHERE s.token=? AND s.expires_at>?').bind(token, now()).first(); if (!row) throwError('Session expired. Login again.', 401); if (row.status !== 'active') throwError('User is blocked. Contact admin1.', 403); return { user: row, token: token }; }
async function validateSession(DB, session){const exp=new Date(Date.now()+SESSION_DAYS*86400000).toISOString();await DB.prepare('UPDATE sessions SET expires_at=? WHERE token=?').bind(exp,session.token).run();return send({user:publicUser(session.user),version:API_VERSION},200,{'set-cookie':sessionCookie(session.token,SESSION_DAYS*86400)});}

async function listVouchers(DB, user, body) {
  const college = allowedCollege(user, body.college);
  const showAll = isVoucherAdmin(user) || hasPermission(user, 'view_all_vouchers') || hasPermission(user, 'view_vendor_ledger');
  const q = showAll ?
    DB.prepare('SELECT * FROM vouchers WHERE deleted_at IS NULL AND college=? ORDER BY date DESC,id DESC').bind(college) :
    DB.prepare('SELECT * FROM vouchers WHERE deleted_at IS NULL AND college=? AND (created_by=? OR type=\'onaccount\') ORDER BY date DESC,id DESC').bind(college, user.username);
  const r = await q.all();
  return send({ vouchers: (r.results || []).map(voucherToOld), version: API_VERSION });
}
async function syncData(DB,user,body){
  const college=allowedCollege(user,body.college);
  const showAll = isVoucherAdmin(user) || hasPermission(user, 'view_all_vouchers') || hasPermission(user, 'view_vendor_ledger');
  const canView=showAll||user.role==='user'||hasPermission(user,'view_own_vouchers');
  
  let fetchVouchers = canView;
  let vouchersHashMatch = false;
  let serverHash = null;

  if (canView) {
    const metaQuery = showAll ?
      DB.prepare('SELECT COUNT(id) as c, MAX(updated_at) as m FROM vouchers WHERE deleted_at IS NULL AND college=?').bind(college) :
      DB.prepare('SELECT COUNT(id) as c, MAX(updated_at) as m FROM vouchers WHERE deleted_at IS NULL AND college=? AND (created_by=? OR type=\'onaccount\')').bind(college,user.username);
    const meta = await metaQuery.first();
    serverHash = (meta.c || 0) + '|' + (meta.m || '');
    if (body.vouchersHash && serverHash === body.vouchersHash) {
      fetchVouchers = false;
      vouchersHashMatch = true;
    }
  }

  const voucherRequest=!fetchVouchers?Promise.resolve({results:[]}):(showAll?
    DB.prepare('SELECT * FROM vouchers WHERE deleted_at IS NULL AND college=? ORDER BY date DESC,id DESC').bind(college).all():
    DB.prepare('SELECT * FROM vouchers WHERE deleted_at IS NULL AND college=? AND (created_by=? OR type=\'onaccount\') ORDER BY date DESC,id DESC').bind(college,user.username).all());
    
  const results=await Promise.all([
    voucherRequest,
    DB.prepare('SELECT * FROM account_heads WHERE active=1 AND college=? ORDER BY name').bind(college).all(),
    DB.prepare('SELECT * FROM blocks WHERE active=1 AND college=? ORDER BY name').bind(college).all(),
    canViewVendors(user) ? DB.prepare('SELECT * FROM vendors WHERE deleted_at IS NULL AND college=? ORDER BY vendor_id ASC, created_at DESC').bind(college).all() : Promise.resolve({results:[]})
  ]);
  let users;
  if(body.includeUsers&&(user.username==='admin'||['create_users','create_admin','manage_permissions','reset_passwords','block_users','manage_colleges','change_admin_key','view_audit'].some(function(permission){return hasPermission(user,permission);}))){
    const userRows=await DB.prepare('SELECT username,role,status,college,full_name,permissions,college_access,must_change_password,created_at,updated_at,last_login,custom_role FROM users ORDER BY username').all();
    users=(userRows.results||[]).filter(function(row){return canManageTarget(user,row);}).map(userListRow);
  }
  return send({
    vouchers: fetchVouchers ? (results[0].results||[]).map(voucherToOld) : null,
    vouchersNotModified: vouchersHashMatch,
    newVouchersHash: (typeof serverHash !== 'undefined') ? serverHash : null,
    heads:results[1].results||[],
    blocks:results[2].results||[],
    vendors:(results[3].results||[]).map(vendorFromDb),
    user:publicUser(user),
    users:users,
    version:API_VERSION
  });
}
function voucherToOld(v) { const dateISO = isoFromAny(v.date); const reversalDateISO=v.reversal_date?isoFromAny(v.reversal_date):''; return { id:Number(v.id||0), voucherNo:v.voucher_no||'', voucher_no:v.voucher_no||'', date:dmyFromIso(dateISO), dateISO:dateISO, type:v.type||'debit', college:(v.college==='smg'?'smgg':v.college)||'smgg', head:v.head||'', acName:v.ac_name||'', ac_name:v.ac_name||'', receivedFrom:v.received_from||'', received_from:v.received_from||'', paidTo:v.paid_to||'', paid_to:v.paid_to||'', vendorId:v.vendor_id||'', vendor_id:v.vendor_id||'', recipientPhone:v.recipient_phone||'', recipient_phone:v.recipient_phone||'', reversalDate:reversalDateISO?dmyFromIso(reversalDateISO):'', reversalDateISO:reversalDateISO, reversal_date:reversalDateISO, towards:v.towards||'', block:v.block||'', amount:Number(v.amount||0), amtWords:v.amt_words||'', amt_words:v.amt_words||'', mode:v.mode||'Cash', cheque:v.cheque||'', prepBy:v.prep_by||'', prep_by:v.prep_by||'', checkedBy:v.checked_by||'', checked_by:v.checked_by||'', remarks:v.remarks||'', createdBy:uiUsername(v.created_by||''), created_by:v.created_by||'', createdAt:v.created_at||'', created_at:v.created_at||'', _u:v.updated_at||v.created_at||'', party:v.paid_to||v.received_from||v.ac_name||'' }; }
function isoFromAny(s) { s = clean(s,20).replace(/\//g, '-'); if(!s) return ''; if(/^\d{4}-\d{2}-\d{2}$/.test(s)) return s; const p=s.split('-'); if(p.length===3) { if(p[0].length===4) return p[0]+'-'+p[1].padStart(2,'0')+'-'+p[2].padStart(2,'0'); return p[2]+'-'+p[1].padStart(2,'0')+'-'+p[0].padStart(2,'0'); } return s; }
function dmyFromIso(s) { if(/^\d{4}-\d{2}-\d{2}$/.test(s)){ const p=s.split('-'); return p[2]+'/'+p[1]+'/'+p[0]; } return s; }
function normalizeVoucher(v,user) { const type=clean(v.type,20); if(['debit','onaccount','credit'].indexOf(type)===-1) throwError('Invalid voucher type',400); const reversalRaw=clean(v.reversal_date||v.reversalDateISO||v.reversalDate,20); return { college:allowedCollege(user,v.college), type:type, date:isoFromAny(v.dateISO||v.date), head:clean(v.head,250), ac_name:clean(v.ac_name||v.acName,250), received_from:clean(v.received_from||v.receivedFrom,250), paid_to:clean(v.paid_to||v.paidTo,250), vendor_id:clean(v.vendor_id||v.vendorId,50), recipient_phone:type==='onaccount'?clean(v.recipient_phone||v.recipientPhone,30):'', reversal_date:type==='onaccount'&&reversalRaw?isoFromAny(reversalRaw):'', towards:clean(v.towards,500), block:clean(v.block,250), amount:amount(v.amount), amt_words:clean(v.amt_words||v.amtWords,500), mode:clean(v.mode||'Cash',50), cheque:clean(v.cheque,120), prep_by:clean(v.prep_by||v.prepBy,120), checked_by:clean(v.checked_by||v.checkedBy,120), remarks:clean(v.remarks,500) }; }
async function saveVoucher(DB,user,v,ip) {
  if(!v||typeof v!=='object') throwError('Invalid voucher',400);
  const row=normalizeVoucher(v,user);
  if(!row.date||!row.head||!row.towards||!row.amount) throwError('Date, head, towards and amount are required',400);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(row.date)||isNaN(Date.parse(row.date))) throwError('Invalid voucher date',400);
  if(row.reversal_date&&(!/^\d{4}-\d{2}-\d{2}$/.test(row.reversal_date)||isNaN(Date.parse(row.reversal_date)))) throwError('Invalid reverse / cleared date',400);
  if(!Number.isFinite(row.amount)||row.amount<=0||row.amount>10000000000) throwError('Amount must be a positive number',400);
  if(row.type==='onaccount'&&!row.recipient_phone) throwError('Receiver phone number is required for On Account vouchers',400);
  if(row.reversal_date&&row.reversal_date<row.date) throwError('Reverse / cleared date cannot be before the voucher date',400);
  const id=Number(v.id||0), canUpdate=id>0&&id<100000000000;
  if(canUpdate){
    const existing=await getActiveVoucher(DB,id);
    const canEdit=hasPermission(user,'edit_voucher');
    if(!canEdit && existing.type!=='onaccount') throwError('Only authorized users can edit vouchers',403);
    if(!canEdit && row.type!=='onaccount') throwError('Only authorized users can change the voucher type',403);
    ensureVoucherMutationAccess(user,existing);
    await DB.prepare('UPDATE vouchers SET college=?,type=?,date=?,head=?,ac_name=?,received_from=?,paid_to=?,vendor_id=?,recipient_phone=?,reversal_date=?,towards=?,block=?,amount=?,amt_words=?,mode=?,cheque=?,prep_by=?,checked_by=?,remarks=?,updated_by=?,updated_at=? WHERE id=? AND deleted_at IS NULL AND college=?').bind(row.college,row.type,row.date,row.head,row.ac_name,row.received_from,row.paid_to,row.vendor_id,row.recipient_phone,row.reversal_date,row.towards,row.block,row.amount,row.amt_words,row.mode,row.cheque,row.prep_by,row.checked_by,row.remarks,user.username,now(),id,existing.college).run();
    await audit(DB,user.username,'update_voucher','voucher',String(id),JSON.stringify({amount:row.amount,head:row.head}),ip);
    return send({ok:true,id:id,version:API_VERSION});
  }
  const ins=await DB.prepare('INSERT INTO vouchers(college,type,date,head,ac_name,received_from,paid_to,vendor_id,recipient_phone,reversal_date,towards,block,amount,amt_words,mode,cheque,prep_by,checked_by,remarks,created_by,created_at,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(row.college,row.type,row.date,row.head,row.ac_name,row.received_from,row.paid_to,row.vendor_id,row.recipient_phone,row.reversal_date,row.towards,row.block,row.amount,row.amt_words,row.mode,row.cheque,row.prep_by,row.checked_by,row.remarks,user.username,now(),user.username,now()).run();
  const newId=ins.meta.last_row_id, voucherNo=voucherNumber(row.college,row.type,newId);
  await DB.prepare('UPDATE vouchers SET voucher_no=? WHERE id=?').bind(voucherNo,newId).run();
  await audit(DB,user.username,'create_voucher','voucher',String(newId),JSON.stringify({voucherNo:voucherNo,amount:row.amount,head:row.head}),ip);
  return send({ok:true,id:newId,voucher_no:voucherNo,version:API_VERSION});
}
function voucherNumber(college,type,id){const p={debit:'DV',onaccount:'OA',credit:'CV'}[type]||'VO';return String(college||'SMGG').toUpperCase()+'-'+p+'-'+new Date().getFullYear()+'-'+String(id).padStart(5,'0');}
async function getActiveVoucher(DB,id){const row=await DB.prepare('SELECT id,college,created_by,type FROM vouchers WHERE id=? AND deleted_at IS NULL').bind(id).first();if(!row)throwError('Voucher not found',404);return row;}
function ensureVoucherMutationAccess(user,v){const college=clean(v.college||'smgg',20);if(allowedCollege(user,college)!==college)throwError('Access denied. Voucher is outside your college access.',403);if(!isVoucherAdmin(user)&&v.created_by!==user.username&&v.type!=='onaccount')throwError('Access denied. You can only modify your own vouchers.',403);}
async function deleteVoucher(DB,user,id,ip){id=Number(id||0);if(!id)throwError('Invalid voucher id',400);const existing=await getActiveVoucher(DB,id);ensureVoucherMutationAccess(user,existing);await DB.prepare('UPDATE vouchers SET deleted_at=?,deleted_by=?,updated_by=?,updated_at=? WHERE id=? AND deleted_at IS NULL AND college=?').bind(now(),user.username,user.username,now(),id,existing.college).run();await audit(DB,user.username,'delete_voucher','voucher',String(id),'Soft delete',ip);return send({ok:true,version:API_VERSION});}
async function listHeads(DB,user,body){const college=allowedCollege(user,body.college);const r=await DB.prepare('SELECT * FROM account_heads WHERE active=1 AND college=? ORDER BY name').bind(college).all();return send({heads:r.results||[],version:API_VERSION});}
async function addHead(DB,user,body,ip){const name=clean(body.name,250);if(!name)throwError('Head name required',400);const type=['debit','onaccount','credit','common'].indexOf(body.type)!==-1?body.type:'common';const college=allowedCollege(user,body.college);await DB.prepare('INSERT OR IGNORE INTO account_heads(name,name_norm,type,college,created_by,created_at,active) VALUES(?,?,?,?,?,?,1)').bind(name,norm(name),type,college,user.username,now()).run();await audit(DB,user.username,'add_account_head','account_head',name,JSON.stringify({type:type,college:college}),ip);return await listHeads(DB,user,body);}

async function listBlocks(DB,user,body){const college=allowedCollege(user,body.college);const r=await DB.prepare('SELECT * FROM blocks WHERE active=1 AND college=? ORDER BY name').bind(college).all();return send({blocks:r.results||[],version:API_VERSION});}
async function addBlock(DB,user,body,ip){const name=clean(body.name,250);if(!name)throwError('Block name required',400);const college=allowedCollege(user,body.college);await DB.prepare('INSERT OR IGNORE INTO blocks(name,name_norm,college,created_by,created_at,active) VALUES(?,?,?,?,?,1)').bind(name,norm(name),college,user.username,now()).run();await audit(DB,user.username,'add_block','block',name,JSON.stringify({college:college}),ip);return await listBlocks(DB,user,body);}

async function listUsers(DB,actor){
  const r=await DB.prepare('SELECT username,role,status,college,full_name,permissions,college_access,must_change_password,created_at,updated_at,last_login,custom_role FROM users ORDER BY username').all();
  return send({users:(r.results||[]).filter(function(u){return canManageTarget(actor,u);}).map(userListRow),version:API_VERSION});
}

async function createUser(DB,actor,body,ip){
  const username=actualUsername(body.username);
  if(!USERNAME_RE.test(username))throwError('Username must be 1-64 letters/numbers or . _ - @',400);
  if(username==='admin')throwError('admin1 already exists as the main admin.',400);
  if(isSuperAdmin(username)||RESERVED_USERNAMES.indexOf(username)!==-1)throwError('This username is reserved.',400);
  const password=String(body.password||'');
  if(!password)throwError('Enter an initial password for the new user.',400);
  assertPassword(password);
  const existing=await DB.prepare('SELECT username FROM users WHERE username=?').bind(username).first();
  if(existing)throwError('Username already exists',409);
  const college=clean(body.college||actor.college||'smgg',20),hp=await hashPassword(password);
  
  const customRole = body.role === 'head' ? 'head' : '';
  const role = (body.role === 'admin' || body.role === 'head') ? 'admin' : 'user';
  const fullName = clean(body.fullName || body.full_name || '', 200);
  
  const collegeAccess = normalizeCollegeAccess(college, body.collegeAccess || body.college_access || '');
  
  let permissions = clean(body.permissions || '', 2000);
  if (!permissions) {
    permissions = role === 'admin' ? 
      'view_dashboard,view_analytics,create_voucher,view_own_vouchers,view_all_vouchers,edit_voucher,print_voucher,export_excel,cash_book,link_excel,printer_setup,account_heads,create_users,reset_passwords,block_users' :
      'create_voucher,view_own_vouchers,print_voucher';
  }
  permissions = voucherScopedPermissions(role, permissions);
  assertAssignableAccess(actor, role, college, collegeAccess, permissions, customRole);

  await DB.prepare('INSERT INTO users(username,password_salt,password_hash,role,status,college,full_name,permissions,college_access,must_change_password,created_at,updated_at,custom_role) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(username,hp.salt,hp.hash,role,'active',college,fullName,permissions,collegeAccess,1,now(),now(),customRole).run();
  await audit(DB,actor.username,'create_user','user',username,JSON.stringify({role:body.role,college:college}),ip);
  return send({ok:true,version:API_VERSION});
}

async function updateUserPermissions(DB,actor,body,ip){
  const username=actualUsername(body.username);
  if(!username)throwError('Username required',400);
  if(isSuperAdmin(username))throwError('Super administrators cannot be permission-reduced or modified.',400);
  const target=await DB.prepare('SELECT username,role,college,custom_role,permissions FROM users WHERE username=?').bind(username).first();
  assertManageTarget(actor,target);
  
  const customRole = body.role === 'head' ? 'head' : '';
  const role = (body.role === 'admin' || body.role === 'head') ? 'admin' : 'user';
  if (role === 'admin' && target.role !== 'admin' && !isSuperAdmin(actor) && !hasPermission(actor, 'create_admin')) {
    throwError('Access denied. Missing create_admin permission to promote to admin.', 403);
  }
  const fullName=clean(body.fullName||body.full_name||'',200);
  const college=clean(body.college||'smgg',20);
  const collegeAccess=normalizeCollegeAccess(college,body.collegeAccess||body.college_access||'');
  const permissions=voucherScopedPermissions(role, clean(body.permissions||'',2000));
  assertAssignableAccess(actor, role, college, collegeAccess || college, permissions, customRole);
  
  await DB.prepare('UPDATE users SET role=?,custom_role=?,full_name=?,college=?,college_access=?,permissions=?,updated_at=? WHERE username=?').bind(role,customRole,fullName,college,collegeAccess,permissions,now(),username).run();
  await audit(DB,actor.username,'update_user_permissions','user',username,JSON.stringify({role,college,permissions}),ip);
  return send({ok:true,version:API_VERSION});
}

async function resetUserPassword(DB,actor,body,ip){
  const username=actualUsername(body.username);
  if(!username)throwError('Username required',400);
  const password=String(body.password||'');
  assertPassword(password);
  const target=await DB.prepare('SELECT username,role,college,custom_role,permissions FROM users WHERE username=?').bind(username).first();
  assertResetTarget(actor,target);
  const hp=await hashPassword(password);
  const mustChange = isSuperAdmin(username) ? 0 : 1;
  await DB.prepare('UPDATE users SET password_salt=?,password_hash=?,must_change_password=?,updated_at=? WHERE username=?').bind(hp.salt,hp.hash,mustChange,now(),username).run();
  await DB.prepare('DELETE FROM sessions WHERE username=?').bind(username).run();
  await audit(DB,actor.username,'reset_user_password','user',username,'Password reset and sessions revoked',ip);
  return send({ok:true,version:API_VERSION});
}
async function changeOwnPassword(DB,session,body,ip){
  const user=session.user;
  const password=String(body.password||body.newPassword||'');
  assertPassword(password);
  if(user.password_salt!==LEGACY_SHA256&&await verifyPassword(password,user.password_salt,user.password_hash))throwError('New password must be different from the current password.',400);
  const hp=await hashPassword(password);
  await DB.prepare('UPDATE users SET password_salt=?,password_hash=?,must_change_password=0,updated_at=? WHERE username=?').bind(hp.salt,hp.hash,now(),user.username).run();
  // Sign out every other device that was using the old password.
  await DB.prepare('DELETE FROM sessions WHERE username=? AND token<>?').bind(user.username,session.token).run();
  await audit(DB,user.username,'change_own_password','user',user.username,'Password changed by user',ip);
  const fresh=await DB.prepare('SELECT * FROM users WHERE username=?').bind(user.username).first();
  return send({ok:true,user:publicUser(fresh||Object.assign({},user,{must_change_password:0})),version:API_VERSION});
}
async function setUserStatus(DB,actor,body,ip){
  const username=actualUsername(body.username),status=body.status==='blocked'?'blocked':'active';
  if(isSuperAdmin(username) && status==='blocked')throwError('Main admins cannot be blocked',400);
  const target=await DB.prepare('SELECT username,role,college,custom_role,permissions FROM users WHERE username=?').bind(username).first();
  assertManageTarget(actor,target);
  await DB.prepare('UPDATE users SET status=?,updated_at=? WHERE username=?').bind(status,now(),username).run();
  if(status==='blocked')await DB.prepare('DELETE FROM sessions WHERE username=?').bind(username).run();
  await audit(DB,actor.username,'set_user_status','user',username,status,ip);
  return send({ok:true,version:API_VERSION});
}
async function deleteUser(DB,actor,body,ip){
  const username=actualUsername(body.username);
  if(isSuperAdmin(username)||username==='admin1')throwError('Main admins cannot be deleted',400);
  if(username===actor.username)throwError('You cannot delete yourself',400);
  const target=await DB.prepare('SELECT username,role,college,custom_role,permissions FROM users WHERE username=?').bind(username).first();
  assertManageTarget(actor,target);
  await DB.prepare('DELETE FROM users WHERE username=?').bind(username).run();
  await DB.prepare('DELETE FROM sessions WHERE username=?').bind(username).run();
  await audit(DB,actor.username,'delete_user','user',username,'deleted',ip);
  return send({ok:true,version:API_VERSION});
}
function vendorFromDb(row) {
  if (!row) return null;
  let parsed = {};
  if (row.data_json) {
    try { parsed = JSON.parse(row.data_json); } catch(e) {}
  }
  return Object.assign({}, parsed, {
    id: row.id || row.vendor_id,
    vendorId: row.vendor_id || row.id,
    vendor_id: row.vendor_id || row.id,
    college: row.college || 'smgg',
    companyName: row.company_name || parsed.companyName || parsed.company || '',
    company: row.company_name || parsed.company || parsed.companyName || '',
    vendorName: row.vendor_name || parsed.vendorName || parsed.name || '',
    name: row.vendor_name || parsed.name || parsed.vendorName || '',
    phone: row.phone || parsed.phone || '',
    pan: row.pan || parsed.pan || '',
    aadhaar: row.aadhaar || parsed.aadhaar || '',
    email: row.email || parsed.email || '',
    gstNumber: row.gst_number || parsed.gstNumber || '',
    bankAccountDetails: row.bank_account_details || parsed.bankAccountDetails || '',
    workDescription: row.work_description || parsed.workDescription || parsed.workDesc || '',
    workDesc: row.work_description || parsed.workDesc || parsed.workDescription || '',
    agreedAmount: Number(row.agreed_amount || parsed.agreedAmount || parsed.amount || 0),
    amount: Number(row.agreed_amount || parsed.amount || parsed.agreedAmount || 0),
    amountInWords: row.amount_in_words || parsed.amountInWords || parsed.amtWords || '',
    amtWords: row.amount_in_words || parsed.amtWords || parsed.amountInWords || '',
    periodStart: row.period_start || parsed.periodStart || parsed.agreementDate || '',
    periodEnd: row.period_end || parsed.periodEnd || '',
    agreementDate: row.period_start || parsed.agreementDate || '',
    authBy: row.auth_by || parsed.authBy || '',
    authRole: row.auth_role || parsed.authRole || '',
    authPlace: row.auth_place || parsed.authPlace || 'Chebrolu / Guntur',
    remarks: row.remarks || parsed.remarks || '',
    agreement: parsed.agreement || {
      agreementNo: parsed.agreementNo || ('AGR-' + (row.vendor_id || row.id)),
      periodStart: row.period_start || parsed.periodStart || '',
      periodEnd: row.period_end || parsed.periodEnd || '',
      files: parsed.files || (parsed.agreement && parsed.agreement.files) || []
    },
    files: parsed.files || (parsed.agreement && parsed.agreement.files) || [],
    createdAt: row.created_at || parsed.createdAt || '',
    created_at: row.created_at || parsed.createdAt || '',
    createdBy: row.created_by || parsed.createdBy || '',
    created_by: row.created_by || parsed.createdBy || '',
    updatedAt: row.updated_at || parsed.updatedAt || '',
    updated_at: row.updated_at || parsed.updatedAt || ''
  });
}

function canViewVendors(user) {
  return isVoucherAdmin(user) || hasPermission(user, VIEW_VENDOR_LEDGER) || hasPermission(user, MANAGE_VENDORS);
}

async function listVendors(DB, user, body) {
  if (!canViewVendors(user)) throwError('Access denied. Missing view_vendor_ledger permission.', 403);
  const college = allowedCollege(user, body.college);
  const rows = await DB.prepare('SELECT * FROM vendors WHERE deleted_at IS NULL AND college=? ORDER BY vendor_id ASC, created_at DESC').bind(college).all();
  return send({ vendors: (rows.results || []).map(vendorFromDb), version: API_VERSION });
}

async function saveVendor(DB, user, body, ip) {
  const v = body.vendor || {};
  const college = allowedCollege(user, v.college || body.college);
  const vid = clean(v.vendorId || v.id || '', 50);
  if (!vid) throwError('Vendor ID is required', 400);
  const companyName = clean(v.companyName || v.company || '', 250);
  const vendorName = clean(v.vendorName || v.name || '', 250);
  if (!companyName && !vendorName) throwError('Vendor/Company name is required', 400);
  
  const phone = clean(v.phone || '', 50);
  const pan = clean(v.pan || '', 50);
  const aadhaar = clean(v.aadhaar || '', 50);
  const email = clean(v.email || '', 120);
  const gstNumber = clean(v.gstNumber || '', 50);
  const bankAccountDetails = clean(v.bankAccountDetails || '', 500);
  const workDescription = clean(v.workDescription || v.workDesc || '', 1000);
  const agreedAmount = Number(v.agreedAmount || v.amount || 0) || 0;
  if (agreedAmount < 0 || agreedAmount > 10000000000) throwError('Agreed amount is out of range', 400);
  const amountInWords = clean(v.amountInWords || v.amtWords || '', 500);
  const periodStart = clean(v.periodStart || v.agreementDate || '', 30);
  const periodEnd = clean(v.periodEnd || '', 30);
  const authBy = clean(v.authBy || '', 120);
  const authRole = clean(v.authRole || '', 120);
  const authPlace = clean(v.authPlace || 'Chebrolu / Guntur', 120);
  const remarks = clean(v.remarks || '', 1000);
  const files = sanitizeVendorFiles(v);
  const stored = Object.assign({}, v, { files: files });
  if (stored.agreement && typeof stored.agreement === 'object') stored.agreement = Object.assign({}, stored.agreement, { files: files });
  const dataJson = JSON.stringify(stored);
  if (dataJson.length > MAX_VENDOR_JSON_BYTES) throwError('Vendor record is too large. Attached files must total under about 1.4MB.', 413);
  const createdAt = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(String(v.createdAt || '')) ? String(v.createdAt) : now();
  const updatedAt = now();

  const existing = await DB.prepare('SELECT id, college FROM vendors WHERE (id=? OR vendor_id=?) AND college=? AND deleted_at IS NULL').bind(vid, vid, college).first();
  if (existing) {
    await DB.prepare('UPDATE vendors SET company_name=?,vendor_name=?,phone=?,pan=?,aadhaar=?,email=?,gst_number=?,bank_account_details=?,work_description=?,agreed_amount=?,amount_in_words=?,period_start=?,period_end=?,auth_by=?,auth_role=?,auth_place=?,remarks=?,data_json=?,updated_by=?,updated_at=? WHERE id=? AND college=?').bind(
      companyName, vendorName, phone, pan, aadhaar, email, gstNumber, bankAccountDetails, workDescription, agreedAmount, amountInWords, periodStart, periodEnd, authBy, authRole, authPlace, remarks, dataJson, user.username, updatedAt, existing.id, college
    ).run();
    await audit(DB, user.username, 'update_vendor', 'vendor', vid, JSON.stringify({ company: companyName, amount: agreedAmount }), ip);
    return send({ ok: true, vendorId: vid, version: API_VERSION });
  } else {
    await DB.prepare('INSERT INTO vendors(id,vendor_id,college,company_name,vendor_name,phone,pan,aadhaar,email,gst_number,bank_account_details,work_description,agreed_amount,amount_in_words,period_start,period_end,auth_by,auth_role,auth_place,remarks,data_json,created_by,created_at,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(
      vid, vid, college, companyName, vendorName, phone, pan, aadhaar, email, gstNumber, bankAccountDetails, workDescription, agreedAmount, amountInWords, periodStart, periodEnd, authBy, authRole, authPlace, remarks, dataJson, user.username, createdAt, user.username, updatedAt
    ).run();
    await audit(DB, user.username, 'create_vendor', 'vendor', vid, JSON.stringify({ company: companyName, amount: agreedAmount }), ip);
    return send({ ok: true, vendorId: vid, version: API_VERSION });
  }
}

const FILE_TYPE_BY_EXT = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };
function sanitizeVendorFiles(v) {
  const raw = (v.agreement && Array.isArray(v.agreement.files)) ? v.agreement.files : (Array.isArray(v.files) ? v.files : []);
  if (raw.length > 3) throwError('A vendor can have at most 3 attached files', 400);
  return raw.filter(function (f) { return f && typeof f === 'object'; }).map(function (f) {
    const name = clean(f.name, 200);
    const ext = (name.split('.').pop() || '').toLowerCase();
    const extType = FILE_TYPE_BY_EXT[ext];
    if (!extType) throwError('Only PDF, Word (.doc/.docx), PNG and JPEG files can be attached', 400);
    const dataUrl = String(f.dataUrl || '');
    if (dataUrl) {
      const m = /^data:([a-z0-9.+\/-]*);base64,[A-Za-z0-9+\/=]*$/i.exec(dataUrl);
      const declared = m ? m[1].toLowerCase() : '';
      if (!m || (declared !== extType && declared !== 'application/octet-stream' && declared !== '')) {
        throwError('Attached file "' + name + '" does not match an allowed file type', 400);
      }
    }
    // Re-label the stored data with the type implied by the extension so it is
    // never rendered as HTML/SVG/script when previewed.
    const safeDataUrl = dataUrl ? dataUrl.replace(/^data:[^;]*;/i, 'data:' + extType + ';') : '';
    return { name: name, size: Math.max(0, Math.round(Number(f.size) || 0)), type: extType, dataUrl: safeDataUrl };
  });
}

async function saveVendorsBulk(DB, user, body, ip) {
  const vendors = Array.isArray(body.vendors) ? body.vendors : [];
  if (vendors.length > MAX_BULK_VENDORS) throwError('At most ' + MAX_BULK_VENDORS + ' vendors can be saved at once', 400);
  const college = allowedCollege(user, body.college);
  for (const v of vendors) {
    try {
      await saveVendor(DB, user, { college: college, vendor: v }, ip);
    } catch(e) {
      console.error('saveVendorsBulk error for vendor', v && v.vendorId, e);
    }
  }
  return send({ ok: true, count: vendors.length, version: API_VERSION });
}

async function deleteVendor(DB, user, body, ip) {
  const id = clean(body.id || body.vendorId || '', 50);
  const college = allowedCollege(user, body.college);
  if (!id) throwError('Vendor ID is required', 400);
  await DB.prepare('UPDATE vendors SET deleted_at=?,deleted_by=? WHERE (id=? OR vendor_id=?) AND college=? AND deleted_at IS NULL').bind(now(), user.username, id, id, college).run();
  await audit(DB, user.username, 'delete_vendor', 'vendor', id, 'Deleted vendor ' + id, ip);
  return send({ ok: true, id: id, version: API_VERSION });
}
async function listAudit(DB){const r=await DB.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC,id DESC LIMIT 2000').all();return send({logs:r.results||[],version:API_VERSION});}
async function audit(DB,actor,action,entityType,entityId,details,ip){await DB.prepare('INSERT INTO audit_logs(actor,action,entity_type,entity_id,details,ip,created_at) VALUES(?,?,?,?,?,?,?)').bind(actor||'system',action,entityType,entityId||'',details||'',ip||'',now()).run();}
async function hashPassword(password,saltB64){const enc=new TextEncoder();const salt=saltB64?fromB64(saltB64):crypto.getRandomValues(new Uint8Array(16));const key=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveBits']);const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:salt,iterations:PBKDF2_ITERATIONS},key,256);return{salt:toB64(salt),hash:toB64(new Uint8Array(bits))};}
async function verifyPassword(password,salt,expected){const hp=await hashPassword(password,salt);return safeEqual(hp.hash,expected);}
async function sha256Hex(text){const enc=new TextEncoder();const buf=await crypto.subtle.digest('SHA-256',enc.encode(text));return Array.from(new Uint8Array(buf)).map(function(b){return b.toString(16).padStart(2,'0');}).join('');}
function safeEqual(a,b){a=String(a||'');b=String(b||'');if(a.length!==b.length)return false;let out=0;for(let i=0;i<a.length;i++)out|=a.charCodeAt(i)^b.charCodeAt(i);return out===0;}
function randomHex(bytes){const a=crypto.getRandomValues(new Uint8Array(bytes));return Array.from(a).map(function(b){return b.toString(16).padStart(2,'0');}).join('');}
function toB64(bytes){let s='';bytes.forEach(function(b){s+=String.fromCharCode(b);});return btoa(s);}
function fromB64(str){const bin=atob(str);const out=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i);return out;}

// ---- Rate limiting (D1-backed, fixed window) ----
async function readHits(DB, key, windowSeconds) {
  const row = await DB.prepare('SELECT count,window_start FROM rate_limits WHERE key=?').bind(key).first();
  const nowS = Math.floor(Date.now() / 1000);
  if (!row || nowS - Number(row.window_start) >= windowSeconds) return 0;
  return Number(row.count) || 0;
}
async function readHitsMany(DB, keys, windowSeconds) {
  const out = {}; keys.forEach(function (k) { out[k] = 0; });
  const placeholders = keys.map(function () { return '?'; }).join(',');
  const stmt = DB.prepare('SELECT key,count,window_start FROM rate_limits WHERE key IN (' + placeholders + ')');
  const r = await stmt.bind.apply(stmt, keys).all();
  const nowS = Math.floor(Date.now() / 1000);
  (r.results || []).forEach(function (row) {
    if (nowS - Number(row.window_start) < windowSeconds) out[row.key] = Number(row.count) || 0;
  });
  return out;
}
async function recordHit(DB, key, windowSeconds) {
  const nowS = Math.floor(Date.now() / 1000);
  await DB.prepare('INSERT INTO rate_limits(key,count,window_start) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=CASE WHEN ?-window_start>=? THEN 1 ELSE count+1 END, window_start=CASE WHEN ?-window_start>=? THEN ? ELSE window_start END')
    .bind(key, nowS, nowS, windowSeconds, nowS, windowSeconds, nowS).run();
}
async function clearHits(DB, key) { await DB.prepare('DELETE FROM rate_limits WHERE key=?').bind(key).run(); }
async function assertNotThrottled(DB, key, limit, windowSeconds) {
  if (await readHits(DB, key, windowSeconds) >= limit) throwError('Too many attempts. Please wait ' + Math.ceil(windowSeconds / 60) + ' minutes and try again.', 429);
}
async function rateLimit(DB, key, limit, windowSeconds) {
  await assertNotThrottled(DB, key, limit, windowSeconds);
  await recordHit(DB, key, windowSeconds);
}
