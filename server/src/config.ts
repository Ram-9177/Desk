import { z } from 'zod';

/** Every setting the server needs, checked once at start: a missing one stops the server with its name. */
const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4310),
  HOST: z.string().default('127.0.0.1'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is missing: the same database as ONE Desk'),
  JWT_PRIVATE_KEY_PATH: z.string().min(1, 'JWT_PRIVATE_KEY_PATH is missing (npm run keys makes a pair)'),
  JWT_PUBLIC_KEY_PATH: z.string().min(1, 'JWT_PUBLIC_KEY_PATH is missing (npm run keys makes a pair)'),
  /** Hours a sign-in lasts. */
  SESSION_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(24 * 14),
  /** Optional. Without it, sign-in tries are counted in memory (one server only). */
  REDIS_URL: z.string().optional(),
  /**
   * While the old JavaScript Desk still runs beside this server, passwords stay in its format so a person can sign in
   * on either. At switch-over set it to "bcrypt": every new or changed password, and each old one at its next
   * sign-in, is then stored as bcrypt.
   */
  PASSWORD_FORMAT: z.enum(['legacy', 'bcrypt']).default('legacy'),
});
export type Config = z.infer<typeof Env>;

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const r = Env.safeParse(env);
  if (!r.success) throw new Error('The server cannot start:\n- ' + r.error.issues.map((i) => i.message).join('\n- '));
  return r.data;
}
