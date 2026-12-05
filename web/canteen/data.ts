// The canteen desk's data: one query per tab, per campus, read again after every change.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useHost } from '../shared/host.tsx';

export function useTab<T>(name: string, path: string) {
  const { api, tenant } = useHost();
  return useQuery<T>({ queryKey: ['canteen', tenant(), name], queryFn: () => api<T>(path), placeholderData: p => p });
}
// a change: sent, then every canteen screen of this campus is read again
export function useAct() {
  const { api, toast, tenant } = useHost(),
    qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['canteen', tenant()] });
  // run a change; say msg when it worked, the reason when not; read everything again either way
  const act = async (fn: () => Promise<unknown>, msg?: string) => {
    try {
      await fn();
      if (msg) toast(msg);
    } catch (e) {
      toast((e as Error).message);
    }
    void refresh();
  };
  return { api, toast, refresh, act };
}
// a tab that reads more than one address: fn gets api and returns the tab's data
export function useLoad<T>(name: string, fn: (api: ReturnType<typeof useHost>['api']) => Promise<T>) {
  const { api, tenant } = useHost();
  return useQuery<T>({ queryKey: ['canteen', tenant(), name], queryFn: () => fn(api), placeholderData: p => p });
}
