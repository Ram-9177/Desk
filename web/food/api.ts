// The Food data (feedback scores, one meal's entries, complaints, settings), read through TanStack Query per campus.
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useHost } from '../shared/host.tsx';

export const qs = (o: Record<string, unknown>) =>
  new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null && v !== false) as [string, string][]).toString();
const useGet = <T>(key: unknown[], path: string | null) => {
  const { api, tenant } = useHost();
  return useQuery<T>({ queryKey: ['food', tenant(), ...key], queryFn: () => api<T>(path!), enabled: !!path, placeholderData: prev => prev });
};
export interface Meal {
  key: string;
  name: string;
  color: string;
  start?: string;
  end?: string;
  active?: boolean;
}
export interface PerMeal {
  avg: number | null;
  mean: number | null;
  count: number;
  entries: number;
  chips: { chip: string; count: number }[];
  keywords: { word: string; count: number }[];
}
export interface Summary {
  from: string;
  to: string;
  total: number;
  rated: number;
  avg: number | null;
  per_meal: Record<string, PerMeal>;
  days: string[];
  counts: Record<string, number[]>;
  series: Record<string, (number | null)[]>;
  rating_counts: Record<string, number[]>;
  chips: { chip: string; count: number }[];
  keywords: { word: string; count: number; examples: { comment: string; rating: number | null; meal: string }[] }[];
  reviews: number;
  comments: {
    at: string;
    meal: string;
    meal_name: string;
    meal_date: string;
    rating: number | null;
    location: string | null;
    comment: string;
    name: string | null;
    converted: boolean;
  }[];
}
export interface Dashboard {
  service: { id: string; name: string };
  meals: Meal[];
  good_chips: string[];
  today: Summary;
  period: Summary;
  locations: { id: string; name: string; active: number }[];
  complaints: number;
  complaint_split: {
    total: number;
    open: number;
    closed: number;
    rejected: number;
    by_category: { key: string; label: string; count: number }[];
    by_meal: { key: string; label: string; count: number }[];
  };
}
export const useDashboard = (p: { from: string; to: string; location?: string }) => useGet<Dashboard>(['dash', p], `/food/dashboard?${qs(p)}`);
export interface MealRow {
  id: string;
  at: string;
  day: string;
  rating: number | null;
  chips: string[];
  comment: string | null;
  name: string | null;
  location: string | null;
  converted: boolean;
}
export interface MealPage {
  meal: Meal;
  from: string;
  to: string;
  summary: Summary;
  total: number;
  offset: number;
  rows: MealRow[];
}
// one meal's entries, 50 a page; "Show more" asks for the rows after the last one shown
export const useMeal = (p: { meal: string; from: string; to: string; location?: string; stars: number; written: boolean }) => {
  const { api, tenant } = useHost();
  return useInfiniteQuery<MealPage>({
    queryKey: ['food', tenant(), 'meal', p],
    queryFn: ({ pageParam }) => {
      const after = pageParam as { offset: number; after?: string };
      return api<MealPage>(`/food/meal?${qs({ ...p, stars: p.stars || '', written: p.written ? 1 : '', offset: after.offset, after: after.after })}`);
    },
    initialPageParam: { offset: 0 },
    getNextPageParam: (last, pages) => {
      const n = pages.reduce((x, pg) => x + pg.rows.length, 0);
      return n < last.total ? { offset: n, after: last.rows.at(-1)?.id } : undefined;
    },
    placeholderData: prev => prev,
  });
};
export const useComplaints = (serviceId: string | null) =>
  useGet<any[]>(['complaints', serviceId], serviceId ? `/tickets?service=${serviceId}&status=all` : null);
export interface Settings {
  meals: Meal[];
  chips: string[];
  good_chips: string[];
  default_chips: string[];
  locations: { id: string; name: string; active: number; sort_order: number }[];
}
export const useSettings = () => useGet<Settings>(['settings'], '/food/settings');
export const useSave = () => {
  const { api } = useHost(),
    qc = useQueryClient();
  return useMutation({
    mutationFn: (body: unknown) => api('/food/settings', { method: 'PUT', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['food'] }),
  });
};
