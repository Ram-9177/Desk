// A short-lived cache for the heavier Accounts reads (dashboard, cash book, vendor ledger). With REDIS_URL set it is
// shared through Redis (so every server process sees the same); without it, it lives in this process's memory.
// Each campus has a version number that every change to its vouchers or vendors moves on, so nothing stale is served.
import { createClient } from 'redis';

const TTL = 120; // seconds
const connect = (url: string) => createClient({ url, socket: { reconnectStrategy: (n: number) => Math.min(n * 500, 5000) } });
let redis: ReturnType<typeof connect> | null = null;
if (process.env.REDIS_URL) {
  const c = connect(process.env.REDIS_URL);
  c.on('error', (e: Error) => console.error('redis:', e.message));
  try {
    await c.connect();
    redis = c;
  } catch (e) {
    console.error('Redis not reachable, Accounts caches in memory:', (e as Error).message);
  }
}
const mem = new Map<string, { v: string; t: number }>();
const versions = new Map<string, number>();
const get = async (k: string) => {
  if (redis?.isReady) return redis.get(k).catch(() => null);
  const e = mem.get(k);
  if (!e || e.t < Date.now()) return null;
  return e.v;
};
const set = async (k: string, v: string) => {
  if (redis?.isReady) return void (await redis.set(k, v, { EX: TTL }).catch(() => null));
  if (mem.size > 2000) mem.clear();
  mem.set(k, { v, t: Date.now() + TTL * 1000 });
};
const version = async (tenantId: string) =>
  redis?.isReady ? Number((await redis.get(`acc:ver:${tenantId}`).catch(() => 0)) || 0) : versions.get(tenantId) || 0;
// a change on the campus: everything cached for it is out of date
export const touch = async (tenantId: string) => {
  if (redis?.isReady) await redis.incr(`acc:ver:${tenantId}`).catch(() => null);
  versions.set(tenantId, (versions.get(tenantId) || 0) + 1);
};
export async function cached<T>(tenantId: string, key: string, make: () => Promise<T>): Promise<T> {
  const k = `acc:${tenantId}:${await version(tenantId)}:${key}`;
  const hit = await get(k);
  if (hit) return JSON.parse(hit) as T;
  const v = await make();
  await set(k, JSON.stringify(v));
  return v;
}
export const usingRedis = () => !!redis?.isReady;
