import { Redis } from 'ioredis';
import { buildApp } from './app.js';
import { memoryLimiter, redisLimiter } from './auth/limits.js';
import { tokens } from './auth/tokens.js';
import { readConfig } from './config.js';
import { connect } from './db/knex.js';
import { migrate } from './db/migrate.js';

const cfg = readConfig();
const db = connect(cfg.DATABASE_URL);
await migrate(db);
const limits = cfg.REDIS_URL ? redisLimiter(new Redis(cfg.REDIS_URL)) : memoryLimiter();
const app = buildApp({ db, tokens: tokens(cfg.JWT_PRIVATE_KEY_PATH, cfg.JWT_PUBLIC_KEY_PATH, cfg.SESSION_HOURS), limits, passwordFormat: cfg.PASSWORD_FORMAT });
const server = app.listen(cfg.PORT, cfg.HOST, () => console.log(`ONE Desk server on http://${cfg.HOST}:${cfg.PORT} (${cfg.REDIS_URL ? 'Redis' : 'memory'} limits)`));
const stop = () => server.close(() => void db.destroy().then(() => process.exit(0)));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
