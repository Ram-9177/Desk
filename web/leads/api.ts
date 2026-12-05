// The Leads data, read and changed through TanStack Query: every read is cached per campus and read again after a change.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useHost } from '../shared/host.tsx';
import type { Access, AllPage, Detail, Report, Setup, ToCall } from './lib/types.ts';

export const qs = (o: Record<string, unknown>) =>
  Object.entries(o)
    .filter(([, v]) => v !== '' && v != null)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');
const useGet = <T>(key: unknown[], path: string | null, opts: { refetchInterval?: number; keepPrevious?: boolean } = {}) => {
  const { api, tenant } = useHost();
  return useQuery<T>({
    queryKey: ['leads', tenant(), ...key],
    queryFn: () => api<T>(path!),
    enabled: !!path,
    refetchInterval: opts.refetchInterval,
    placeholderData: opts.keepPrevious ? prev => prev : undefined,
  });
};
export const useAccess = () => useGet<Access>(['access'], '/leads/access');
// To call reads itself again every 30 s while the page is in front (new WhatsApp leads appear by themselves)
export const useToCall = (caller: string) => useGet<ToCall>(['tocall', caller], `/leads?${qs({ view: 'tocall', caller })}`, { refetchInterval: 30000 });
export type AllFilters = { q: string; status: string; source: string; caller: string };
export const useAll = (f: AllFilters) => {
  const { api, tenant } = useHost();
  return useInfiniteQuery<AllPage>({
    queryKey: ['leads', tenant(), 'all', f],
    queryFn: ({ pageParam }) => api<AllPage>(`/leads?${qs({ view: 'all', ...f, offset: pageParam })}`),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const got = pages.reduce((n, p) => n + p.rows.length, 0);
      return got < last.total ? got : undefined;
    },
    placeholderData: prev => prev,
  });
};
export const useLead = (id: string | null) => useGet<Detail>(['lead', id], id ? `/leads/${id}` : null);
export const useReport = (p: { from: string; to: string }) => useGet<Report>(['report', p], `/leads-report?${qs(p)}`, { keepPrevious: true });
export const useSetup = (on = true) => useGet<Setup>(['setup'], on ? '/leads/setup' : null);

// a change: sent, then everything of this campus is read again (the lists, the counts, the lead itself)
export const useChange = <A = unknown, R = any>(send: (api: ReturnType<typeof useHost>['api'], a: A) => Promise<R>) => {
  const { api } = useHost(),
    qc = useQueryClient();
  return useMutation<R, Error, A>({ mutationFn: a => send(api, a), onSuccess: () => qc.invalidateQueries({ queryKey: ['leads'] }) });
};
