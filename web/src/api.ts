import { session } from './session';

/** A refusal from the server, in its own words. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
type Opts = { method?: string; body?: unknown; raw?: boolean };

/** One call to the server: the pass and the campus go with it; a 401 signs the person out. */
export async function api<T>(path: string, { method = 'GET', body, raw }: Opts = {}): Promise<T> {
  const { token, tenant } = session.get();
  const h: Record<string, string> = {};
  if (body !== undefined) h['content-type'] = 'application/json';
  if (token) h.authorization = 'Bearer ' + token;
  if (tenant) h['x-tenant-id'] = tenant;
  let r: Response;
  try {
    r = await fetch(import.meta.env.BASE_URL + 'api' + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'OFFLINE', navigator.onLine === false ? 'You are offline. Check your connection and try again.' : 'Could not reach ONE Desk. Check your connection and try again.');
  }
  if (raw && r.ok) return r as unknown as T;
  const j = (await r.json().catch(() => ({}))) as { data?: T; error?: { code: string; message: string } };
  if (!r.ok) {
    if (r.status === 401 && token && !path.startsWith('/auth')) session.signOut();
    throw new ApiError(r.status, j.error?.code ?? 'ERROR', j.error?.message ?? 'Something went wrong. Please try again.');
  }
  return j.data as T;
}

export interface Tenant {
  id: string;
  code: string;
  name: string;
  org_name: string | null;
}
export interface Me {
  user: { id: string; name: string; email: string; role: 'super_admin' | 'tenant_admin' | 'provider'; tenant_id: string | null; must_change_pw: number };
  tenants: Tenant[];
}
export const fetchMe = () => api<Me>('/me');
