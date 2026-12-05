// What ONE Desk puts on every request after sign-in (src/core/auth.ts) and while reading the body (src/core/app.ts).
import 'express';

declare global {
  interface DeskUser {
    id: string;
    tenant_id: string | null;
    name: string;
    email: string;
    phone?: string | null;
    role: 'super_admin' | 'tenant_admin' | 'provider';
    is_active: number;
    must_change_pw?: number;
    token_v?: number | null;
    perm_off?: string | null;
    password_hash?: string | null;
    temp_pw_hash?: string | null;
    temp_pw_expires?: string | null;
    pw_issued_at?: string | null;
    last_login_at?: string | null;
  }

  namespace Express {
    interface Request {
      user: DeskUser;
      tenantId: string | null;
      rawBody?: Buffer;
      hasNul?: boolean;
    }
  }
}
export {};
