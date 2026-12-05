import type { Redis } from 'ioredis';

/** Counts tries in a time window: in Redis when there is one (several servers share it), else in this server's memory. */
export interface Limiter {
  hit(key: string, windowMs: number): Promise<number>;
  count(key: string, windowMs: number): Promise<number>;
  clear(key: string): Promise<void>;
}
export function memoryLimiter(): Limiter {
  const m = new Map<string, number[]>();
  const live = (k: string, w: number) => (m.get(k) ?? []).filter((t) => t > Date.now() - w);
  return {
    hit: async (k, w) => {
      const l = [...live(k, w), Date.now()];
      m.set(k, l);
      return l.length;
    },
    count: async (k, w) => live(k, w).length,
    clear: async (k) => void m.delete(k),
  };
}
export function redisLimiter(r: Redis): Limiter {
  return {
    hit: async (k, w) => {
      const key = 'desk:lim:' + k,
        n = await r.incr(key);
      if (n === 1) await r.pexpire(key, w);
      return n;
    },
    count: async (k) => Number((await r.get('desk:lim:' + k)) ?? 0),
    clear: async (k) => void (await r.del('desk:lim:' + k)),
  };
}
