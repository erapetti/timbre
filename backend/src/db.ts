import mysql from 'mysql2/promise';
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from './config.ts';

export type Row = Record<string, any>;

/** Consultas sobre el pool o sobre una transacción abierta. */
export class Queries {
  protected runner: Pool | PoolConnection;
  constructor(runner: Pool | PoolConnection) {
    this.runner = runner;
  }
  async rows<T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
    // query() y no execute(): MySQL 8 rechaza parámetros en LIMIT con sentencias preparadas.
    const [rows] = await this.runner.query<RowDataPacket[]>(sql, params);
    return rows as unknown as T[];
  }
  async one<T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T | null> {
    return (await this.rows<T>(sql, params))[0] ?? null;
  }
  /** Devuelve la cantidad de filas alcanzadas por el WHERE. */
  async run(sql: string, params: unknown[] = []): Promise<number> {
    const [res] = await this.runner.query<ResultSetHeader>(sql, params);
    return res.affectedRows;
  }
}

/** La fila cambió entre la lectura y el UPDATE condicional: hay que reevaluar. */
export class ConcurrentUpdate extends Error {}

// 1213 deadlock, 1205 lock wait timeout, 1020 snapshot isolation de MariaDB
const RETRYABLE = new Set([1213, 1205, 1020]);

export class Db extends Queries {
  readonly pool: Pool;
  constructor(pool: Pool) {
    super(pool);
    this.pool = pool;
  }

  /** Transacción READ COMMITTED con reintento ante deadlocks y conflictos de versión. */
  async tx<T>(fn: (q: Queries) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const conn = await this.pool.getConnection();
      try {
        await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
        await conn.beginTransaction();
        const result = await fn(new Queries(conn));
        await conn.commit();
        return result;
      } catch (err) {
        await conn.rollback().catch(() => {});
        const retry = err instanceof ConcurrentUpdate || RETRYABLE.has((err as { errno?: number }).errno ?? 0);
        if (!retry || attempt >= 8) throw err;
      } finally {
        conn.release();
      }
      await new Promise((r) => setTimeout(r, Math.random() * 20 * attempt));
    }
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}

export function openDb(config: Config): Db {
  return new Db(mysql.createPool({ ...config.db, timezone: 'Z', charset: 'utf8mb4', decimalNumbers: true }));
}

export const uuidToBin = (id: string): Buffer => Buffer.from(id.replaceAll('-', ''), 'hex');
export const binToUuid = (b: Buffer): string => {
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
export const optUuid = (b: Buffer | null): string | null => (b ? binToUuid(b) : null);
export const optBin = (id: string | null): Buffer | null => (id ? uuidToBin(id) : null);

/** MySQL devuelve las columnas JSON ya parseadas; MariaDB, como texto. */
export const fromJson = <T>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) : v) as T;
export const toJson = (v: unknown): string | null => (v === null || v === undefined ? null : JSON.stringify(v));

export async function createDatabase(config: Config): Promise<void> {
  const { database, connectionLimit: _limit, ...conn } = config.db;
  const c = await mysql.createConnection(conn);
  try {
    await c.query(`CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  } finally {
    await c.end();
  }
}

/** Aplica las migraciones pendientes y devuelve sus nombres. */
export async function migrate(db: Db): Promise<string[]> {
  const dir = path.resolve(import.meta.dirname, '..', 'migrations');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const conn = await db.pool.getConnection();
  const applied: string[] = [];
  try {
    const q = new Queries(conn);
    const lock = await q.one("SELECT GET_LOCK('timbre_migrate', 30) AS ok");
    if (!lock?.ok) throw new Error('Otra migración está en curso');
    await q.run('CREATE TABLE IF NOT EXISTS schema_migration (name VARCHAR(100) NOT NULL PRIMARY KEY, applied_at DATETIME(3) NOT NULL) ENGINE=InnoDB');
    const done = new Set((await q.rows('SELECT name FROM schema_migration')).map((r) => r.name));
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = (await readFile(path.join(dir, file), 'utf8')).replace(/^\s*--.*$/gm, '');
      for (const stmt of sql.split(/;\s*(?:\n|$)/)) if (stmt.trim()) await q.run(stmt);
      await q.run('INSERT INTO schema_migration (name, applied_at) VALUES (?, ?)', [file, new Date()]);
      applied.push(file);
    }
  } finally {
    await conn.query("SELECT RELEASE_LOCK('timbre_migrate')").catch(() => {});
    conn.release();
  }
  return applied;
}
