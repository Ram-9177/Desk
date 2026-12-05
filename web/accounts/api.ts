// The Accounts data, read and changed through TanStack Query: every read is cached per campus and refreshed after a change.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useHost } from './host.tsx';
import type { Access, Boot, Totals, Vendor, VendorDetail, Voucher } from './lib/types.ts';

export const qs = (o: Record<string, unknown>) =>
  Object.entries(o)
    .filter(([, v]) => v !== '' && v != null)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');
const useGet = <T>(key: unknown[], path: string | null, opts: { enabled?: boolean; keepPrevious?: boolean } = {}) => {
  const { api, tenant } = useHost();
  return useQuery<T>({
    queryKey: ['acc', tenant(), ...key],
    queryFn: () => api<T>(path!),
    enabled: opts.enabled !== false && !!path,
    placeholderData: opts.keepPrevious ? prev => prev : undefined,
  });
};
export const useAccess = () => useGet<Access>(['access'], '/accounts/access');
export const useBoot = () => useGet<Boot>(['boot'], '/accounts/boot');
export type Filters = Record<'q' | 'from' | 'to' | 'type' | 'oa' | 'head' | 'mode' | 'by', string>;
export const useVouchers = (f: Partial<Filters>, limit: number) =>
  useGet<{ vouchers: Voucher[]; totals: Totals; more: boolean }>(['vouchers', f, limit], `/accounts/vouchers?${qs({ ...f, limit })}`, { keepPrevious: true });
export const useVoucher = (id?: string) => useGet<Voucher>(['voucher', id], id ? `/accounts/vouchers/${id}` : null);
export const useVendors = () => useGet<{ vendors: Vendor[]; can_manage: boolean }>(['vendors'], '/accounts/vendors');
export const useVendor = (id: string) => useGet<VendorDetail>(['vendor', id], `/accounts/vendors/${id}`);
export const useReport = <T>(name: 'dashboard' | 'cashbook', p: { from: string; to: string }) =>
  useGet<T>([name, p], `/accounts/${name}?${qs(p)}`, { keepPrevious: true });
export const usePeople = () => useGet<any>(['people'], '/accounts/people');
export const useSetup = () => useGet<any>(['setup'], '/accounts/setup');
export const useMasters = () => {
  const heads = useGet<any[]>(['heads'], '/accounts/heads'),
    blocks = useGet<any[]>(['blocks'], '/accounts/blocks');
  return { heads, blocks };
};
export const useHistory = () => useGet<any[]>(['audit'], '/accounts/audit?limit=300');

// a change: sent, then everything of this campus is read again (lists, totals, the ledger, the dashboard)
export const useChange = <A = unknown, R = any>(send: (api: ReturnType<typeof useHost>['api'], a: A) => Promise<R>) => {
  const { api } = useHost(),
    qc = useQueryClient();
  return useMutation<R, Error, A>({ mutationFn: a => send(api, a), onSuccess: () => qc.invalidateQueries({ queryKey: ['acc'] }) });
};
