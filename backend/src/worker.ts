import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { binToUuid } from './db.ts';
import type { Engine } from './engine.ts';
import { log } from './util.ts';

const DAY = 24 * 3600_000;
const MAX_ATTEMPTS = 5;

/** Ejecuta los timers de scheduled_job, detecta visitantes que se fueron y aplica la retención. */
export class Worker {
  private readonly engine: Engine;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private startedAt = 0;
  private lastSweep = 0;
  private lastMaintenance = 0;

  constructor(engine: Engine) {
    this.engine = engine;
  }

  /** Retoma lo que quedó a medias en una ejecución anterior. */
  async recover(): Promise<void> {
    await this.engine.db.run("UPDATE scheduled_job SET status = 'pending' WHERE status = 'running'");
  }

  async start(): Promise<void> {
    await this.recover();
    this.startedAt = Date.now();
    this.timer = setInterval(() => {
      this.running ??= this.cycle().catch((err) => log('error', 'Falló el ciclo del worker', { err })).finally(() => { this.running = null; });
    }, 500);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }

  private async cycle(): Promise<void> {
    await this.runDueJobs();
    const now = Date.now();
    // Tras un reinicio se da un minuto para que los visitantes reconecten antes de dar por abandonada una visita.
    if (now - this.startedAt > 60_000 && now - this.lastSweep > 5_000) {
      this.lastSweep = now;
      await this.engine.cancelAbandoned();
    }
    if (now - this.lastMaintenance > 3600_000) {
      this.lastMaintenance = now;
      await this.maintenance();
    }
  }

  async runDueJobs(): Promise<number> {
    const { db } = this.engine;
    const jobs = await db.tx(async (q) => {
      const due = await q.rows(
        "SELECT id, visit_id, kind, expected_version, attempts FROM scheduled_job WHERE status = 'pending' AND due_at <= ? ORDER BY due_at LIMIT 20 FOR UPDATE SKIP LOCKED",
        [this.engine.now()]);
      if (due.length) await q.run("UPDATE scheduled_job SET status = 'running', attempts = attempts + 1 WHERE id IN (?)", [due.map((j) => j.id)]);
      return due;
    });
    for (const j of jobs) {
      const visitId = binToUuid(j.visit_id);
      try {
        await this.engine.runTimer(visitId, j.kind, j.expected_version);
        await db.run("UPDATE scheduled_job SET status = 'done' WHERE id = ?", [j.id]);
      } catch (err) {
        const giveUp = j.attempts + 1 >= MAX_ATTEMPTS;
        log('error', 'Falló un timer', { visit_id: visitId, kind: j.kind, give_up: giveUp, err });
        await db.run('UPDATE scheduled_job SET status = ?, due_at = ? WHERE id = ?',
          [giveUp ? 'cancelled' : 'pending', new Date(this.engine.now().getTime() + 1000), j.id]);
      }
    }
    return jobs.length;
  }

  /** Retención (9.4): 90 días de historial, 30 días de hashes de IP. */
  async maintenance(): Promise<void> {
    const { db, config } = this.engine;
    const now = this.engine.now().getTime();
    const ago = (ms: number) => new Date(now - ms);
    const audios = await db.rows(
      `SELECT m.id, m.audio_object_key AS k FROM visitor_message m JOIN visit v ON v.id = m.visit_id WHERE v.created_at < ? AND m.audio_object_key IS NOT NULL`, [ago(90 * DAY)]);
    // Primero los archivos: si se corta a la mitad, la próxima pasada todavía encuentra las filas.
    for (const a of audios) await removeAudio(config.audioDir, a.k);
    const visits = await db.run('DELETE FROM visit WHERE created_at < ?', [ago(90 * DAY)]);
    await db.run('UPDATE visit SET visitor_ip_hash = NULL WHERE created_at < ? AND visitor_ip_hash IS NOT NULL', [ago(30 * DAY)]);
    await db.run('DELETE FROM ip_block WHERE expires_at < ?', [ago(DAY)]);
    // El outbox tiene SDP, ICE y credenciales TURN: solo vive mientras el visitante puede reconectar.
    await db.run('DELETE o FROM visit_outbox o JOIN visit v ON v.id = o.visit_id WHERE v.ended_at < ?', [ago(3600_000)]);
    await db.run("DELETE FROM scheduled_job WHERE status IN ('done','cancelled') AND due_at < ?", [ago(DAY)]);
    await db.run('DELETE FROM invite WHERE expires_at < ?', [ago(30 * DAY)]);
    if (visits) log('info', 'Retención aplicada', { visits, audios: audios.length });
  }
}

export async function removeAudio(dir: string, key: string): Promise<void> {
  await unlink(path.join(dir, key)).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;
  });
}
