import os from 'node:os';
import path from 'node:path';
import type { PoolOptions } from 'mysql2/promise';

export interface Config {
  production: boolean;
  host: string;
  port: number;
  publicUrl: string;
  db: PoolOptions & { database: string };
  hashSecret: string;
  turn: { secret: string; host: string; ttlS: number };
  fcm: { serviceAccount: string | null };
  audioDir: string;
  appDir: string;
  privacyContact: string;
  metricsToken: string | null;
  callMaxS: number;
  maxActiveVisits: number;
  maxVisitsPerHour: number;
  maxVisitsPerIpHour: number;
  blockAfterExpired: number;
}

type Env = Record<string, string | undefined>;

/**
 * Lee la configuración del entorno. En producción faltar un secreto es un error;
 * en DEV hay valores por defecto para que el proyecto arranque sin configurar nada.
 */
export function loadConfig(env: Env = process.env): Config {
  const production = env.NODE_ENV === 'production' && env.TIMBRE_ENV !== 'test';
  const missing: string[] = [];
  const need = (name: string, dev: string): string => {
    const v = env[name];
    if (v) return v;
    if (production) missing.push(name);
    return dev;
  };
  const int = (name: string, def: number): number => {
    const raw = env[name];
    if (raw === undefined || raw === '') return def;
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} debe ser un entero positivo (vino "${raw}")`);
    return n;
  };

  const port = int('PORT', 3000);
  const database = need('DB_NAME', env.TIMBRE_ENV === 'test' ? 'timbre_test' : 'timbre_dev');
  if (!/^\w+$/.test(database)) throw new Error('DB_NAME inválido');
  const socketPath = env.DB_SOCKET ?? (production || env.DB_HOST ? undefined : '/run/mysqld/mysqld.sock');
  const varDir = path.resolve(import.meta.dirname, '..', 'var');

  const config: Config = {
    production,
    host: env.HOST ?? '127.0.0.1',
    port,
    publicUrl: need('PUBLIC_URL', `http://localhost:${port}`).replace(/\/+$/, ''),
    db: {
      ...(socketPath ? { socketPath } : { host: env.DB_HOST ?? '127.0.0.1', port: int('DB_PORT', 3306) }),
      user: need('DB_USER', os.userInfo().username),
      password: env.DB_PASSWORD ?? '',
      database,
      connectionLimit: int('DB_POOL', 10),
    },
    hashSecret: need('HASH_SECRET', 'dev-hash-secret'),
    turn: { secret: need('TURN_SECRET', 'dev-turn-secret'), host: need('TURN_HOST', 'localhost'), ttlS: 600 },
    fcm: { serviceAccount: need('FCM_SERVICE_ACCOUNT', '') || null },
    audioDir: need('AUDIO_DIR', path.join(varDir, env.TIMBRE_ENV === 'test' ? 'audio-test' : 'audio')),
    appDir: env.APP_DIR ?? (production ? '/var/lib/timbre/app' : path.join(varDir, 'app')),
    privacyContact: need('PRIVACY_CONTACT', 'Responsable sin configurar (entorno de desarrollo)'),
    metricsToken: env.METRICS_TOKEN || null,
    callMaxS: int('CALL_MAX_S', 300),
    maxActiveVisits: int('MAX_ACTIVE_VISITS', 3),
    maxVisitsPerHour: int('MAX_VISITS_PER_HOUR', 20),
    maxVisitsPerIpHour: int('MAX_VISITS_PER_IP_HOUR', 10),
    blockAfterExpired: int('BLOCK_AFTER_EXPIRED', 5),
  };
  if (missing.length) throw new Error(`Faltan variables de entorno: ${missing.join(', ')}`);
  return config;
}
