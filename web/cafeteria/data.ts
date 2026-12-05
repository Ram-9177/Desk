// The student canteen's data: the menu (with the canteen's state), this phone's cart and device, and the helpers the
// pages share. No login: a phone verifies its email once and keeps a device key.
import { createContext, useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useHost } from '../shared/host.tsx';
import { ls } from '../canteen/lib/core.ts';
import type { Deal } from '../canteen/lib/core.ts';
import type { TimeNow } from '../canteen/ui.tsx';

export interface Item {
  id: string;
  name: string;
  description?: string;
  price_paise: number;
  price_now: number;
  is_veg: number | boolean;
  is_combo?: number | boolean;
  sold_out?: number | boolean;
  available?: number;
  img?: string | null;
  show_photo?: number;
  emoji?: string;
  parts?: { qty: number; name: string }[];
  saves_paise?: number;
  deal?: (Deal & { until?: string | null }) | null;
  cat?: string;
  cat_id?: string;
}
export interface State {
  why: string;
  mins_left?: number | null;
  closes_at?: string | null;
  last_order_at?: string | null;
  opens_at?: string | null;
  hours?: { open: string; close: string; days: number[]; last_order_min?: number } | null;
}
export interface Canteen {
  on: boolean;
  name: string;
  campus: string;
  open: boolean;
  busy?: number;
  wait_min?: number;
  state: State;
  time_menus?: TimeNow;
  popular?: string[];
  fast?: string[];
  categories: { id: string; name: string; items: Item[] }[];
  uncategorised: Item[];
  tables?: { id: string; name: string; area?: string; seats: number; free: boolean }[];
  pay: {
    upi: boolean;
    delivery: boolean;
    delivery_fee_paise: number;
    delivery_note?: string;
    blocks: string[];
    floors: string[];
    pay_window_min?: number;
  };
}
export const SlugContext = createContext('');
export const useSlug = () => useContext(SlugContext);
export const devKey = (slug: string) => 'canteen-dev:' + slug;
export const cartKey = (slug: string) => 'canteen-cart:' + slug;
export const mineKey = (slug: string) => 'canteen-mine:' + slug;

export function useCanteenMenu() {
  const { api } = useHost(),
    slug = useSlug();
  return useQuery<Canteen>({ queryKey: ['cafeteria', slug], queryFn: () => api<Canteen>(`/public/${slug}/canteen`), placeholderData: p => p });
}
// every item by id, with its category's name and id
export const itemsOf = (c: Canteen) =>
  new Map<string, Item>(
    [...c.categories.flatMap(x => x.items.map(i => ({ ...i, cat: x.name, cat_id: x.id }))), ...c.uncategorised.map(i => ({ ...i, cat_id: 'x' }))].map(i => [
      i.id,
      i,
    ]),
  );
export type Cart = Record<string, number>;
export const readCart = (slug: string): Cart => ls.get<Cart>(cartKey(slug), {});
export const saveCart = (slug: string, c: Cart) => ls.set(cartKey(slug), c);
// the UTR in what a student pastes: the 12-digit UPI reference, else a 6–30 letter/digit reference; whole messages from UPI apps work too
export const utrOf = (t: unknown) => {
  const s = String(t || '').trim(),
    m = s.match(/(?:^|\D)(\d{12})(?!\d)/);
  if (m) return m[1];
  const c = s.replace(/\s/g, '');
  return /^[A-Za-z0-9]{6,30}$/.test(c) ? c : '';
};
export const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
  PHONE = IOS || /Android|Mobile/.test(navigator.userAgent);
