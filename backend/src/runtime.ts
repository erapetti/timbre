/**
 * Instancia única del backend. La crea server.ts; las rutas de Next la toman de globalThis porque
 * Next empaqueta sus módulos aparte y no comparten estado con los del servidor.
 */
import type { Config } from './config.ts';
import { openDb, type Db } from './db.ts';
import { Engine } from './engine.ts';
import { Home } from './home.ts';
import { FcmPush, LogPush, type PushSender } from './push.ts';
import { RateLimiter } from './util.ts';
import { Worker } from './worker.ts';

export interface Runtime {
  config: Config;
  db: Db;
  engine: Engine;
  home: Home;
  worker: Worker;
  limits: { shortUrl: RateLimiter; invite: RateLimiter; inviteGlobal: RateLimiter };
}

const KEY = Symbol.for('timbre.runtime');

export async function createRuntime(config: Config, overrides: { push?: PushSender; now?: () => Date } = {}): Promise<Runtime> {
  const push = overrides.push ?? (config.fcm.serviceAccount ? await FcmPush.fromFile(config.fcm.serviceAccount) : new LogPush());
  const db = openDb(config);
  const engine = new Engine(db, config, push, overrides.now);
  return {
    config, db, engine, home: new Home(engine), worker: new Worker(engine),
    limits: {
      shortUrl: new RateLimiter(10, 60_000),
      invite: new RateLimiter(10, 600_000),
      inviteGlobal: new RateLimiter(300, 3600_000),
    },
  };
}

export const publishRuntime = (rt: Runtime): void => {
  (globalThis as Record<symbol, unknown>)[KEY] = rt;
};
