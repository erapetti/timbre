/** Datos de DEV y de los tests. Borra todo lo que haya: nunca corre contra producción. */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from './config.ts';
import { createDatabase, migrate, uuidToBin, type Db } from './db.ts';
import { DEFAULT_QUICK_MESSAGES } from './store.ts';
import { hashIp, sha256 } from './util.ts';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const SEED = {
  householdId: uid(1),
  qrToken: 'casa-de-prueba-DEV-01x',
  inviteCode: 'DEVCASA2',
  adminInviteCode: 'DEVADMN2',
  members: {
    ana: { id: uid(101), deviceId: uid(201), name: 'Ana', role: 'admin', token: 'dev-token-ana', fcm: 'fcm-ana' },
    pedro: { id: uid(102), deviceId: uid(202), name: 'Pedro', role: 'member', token: 'dev-token-pedro', fcm: 'fcm-pedro' },
    lucia: { id: uid(103), deviceId: uid(203), name: 'Lucía', role: 'member', token: 'dev-token-lucia', fcm: 'fcm-lucia' },
    juan: { id: uid(104), deviceId: uid(204), name: 'Juan', role: 'member', token: 'dev-token-juan', fcm: 'fcm-juan' },
  },
  visits: { attended: uid(301), video: uid(302), missed: uid(303), withMessages: uid(304), cancelled: uid(305) },
  messages: { text: uid(401), audio: uid(402) },
} as const;

const TABLES = ['audit_log', 'ip_block', 'visit_outbox', 'visit_event', 'visitor_message_heard', 'visitor_message', 'scheduled_job', 'visit_ack', 'visit', 'invite', 'device', 'member', 'household_wifi', 'household'];

export function assertDisposable(config: Config): void {
  if (config.production || !/_(dev|test)$/.test(config.db.database)) {
    throw new Error(`El seed borra todos los datos: solo corre fuera de producción y en bases *_dev o *_test (acá: ${config.db.database})`);
  }
}

export async function seed(db: Db, config: Config, now = new Date()): Promise<void> {
  assertDisposable(config);
  const ago = (min: number) => new Date(now.getTime() - min * 60_000);
  const DAY = 24 * 60;
  const audioKey = 'seed/mensaje.webm';
  const audio = await readFile(path.resolve(import.meta.dirname, '..', 'test/fixtures/voz.webm'));
  await rm(config.audioDir, { recursive: true, force: true });
  await mkdir(path.join(config.audioDir, 'seed'), { recursive: true });
  await writeFile(path.join(config.audioDir, audioKey), audio);

  await db.tx(async (q) => {
    for (const t of TABLES) await q.run(`DELETE FROM ${t}`);
    const insert = (table: string, row: Record<string, unknown>) =>
      q.run(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`, Object.values(row));
    const home = uuidToBin(SEED.householdId);
    await insert('household', {
      id: home, address_line: 'Av. Italia 1234, apto 5', display_name: 'Familia Pérez', visitor_note: 'Dejar paquetes en la portería',
      qr_token: SEED.qrToken, geo_lat: -34.8895, geo_lng: -56.1105, quick_messages: JSON.stringify(DEFAULT_QUICK_MESSAGES), created_at: ago(100 * DAY), updated_at: ago(100 * DAY),
    });
    await insert('household_wifi', { id: uuidToBin(uid(11)), household_id: home, ssid: 'CasaPerez', bssid: 'aa:bb:cc:dd:ee:01', label: 'Router' });
    await insert('household_wifi', { id: uuidToBin(uid(12)), household_id: home, ssid: 'CasaPerez', bssid: 'aa:bb:cc:dd:ee:02', label: 'Router 5 GHz' });
    let i = 0;
    for (const m of Object.values(SEED.members)) {
      const createdAt = ago(100 * DAY - i++);
      await insert('member', { id: uuidToBin(m.id), household_id: home, display_name: m.name, role: m.role, created_at: createdAt });
      await insert('device', {
        id: uuidToBin(m.deviceId), member_id: uuidToBin(m.id), token_hash: sha256(m.token), token_issued_at: ago(DAY), fcm_token: m.fcm,
        app_version: '1.0.0', android_version: '15', model: 'Pixel de prueba', created_at: createdAt,
      });
    }
    for (const [n, code, role] of [[21, SEED.inviteCode, 'member'], [22, SEED.adminInviteCode, 'admin']] as const) {
      await insert('invite', { id: uuidToBin(uid(n)), household_id: home, code, role, created_at: now, expires_at: ago(-DAY) });
    }

    const { ana, pedro } = SEED.members;
    const past = async (id: string, minutesAgo: number, durationS: number, extra: Record<string, unknown>) => {
      const at = ago(minutesAgo);
      await insert('visit', {
        id: uuidToBin(id), household_id: home, visit_token_hash: sha256(`seed-${id}`), created_at: at, ended_at: new Date(at.getTime() + durationS * 1000),
        phase_started_at: at, deadline_at: new Date(at.getTime() + 120_000), visitor_seen_at: at, visitor_ip_hash: hashIp('198.51.100.7', config.hashSecret), ...extra,
      });
      await insert('visit_event', { visit_id: uuidToBin(id), ts: at, type: 'ring', actor: 'visitor', payload: '{"quiet":false}' });
    };
    await past(SEED.visits.attended, 5 * DAY, 90, { state: 'ENDED', end_reason: 'done', owner_member_id: uuidToBin(pedro.id), handled_action: 'going' });
    await past(SEED.visits.video, 4 * DAY, 70, { state: 'ENDED', end_reason: 'member_hangup', owner_member_id: uuidToBin(ana.id), handled_action: 'video', call_media: 'video', call_duration_s: 48 });
    await past(SEED.visits.missed, 3 * DAY, 120, { state: 'EXPIRED', end_reason: 'timeout', phase: 2 });
    await past(SEED.visits.withMessages, 2 * DAY, 120, { state: 'EXPIRED', end_reason: 'timeout', phase: 2 });
    await past(SEED.visits.cancelled, DAY, 12, { state: 'CANCELLED', end_reason: 'cancelled_by_visitor' });
    const visit_id = uuidToBin(SEED.visits.withMessages);
    await insert('visitor_message', { id: uuidToBin(SEED.messages.text), visit_id, seq: 1, created_at: ago(2 * DAY - 3), text: 'Vine a leer el contador de UTE, vuelvo el lunes' });
    await insert('visitor_message', {
      id: uuidToBin(SEED.messages.audio), visit_id, seq: 2, created_at: ago(2 * DAY - 4), audio_object_key: audioKey,
      audio_mime: 'audio/webm;codecs=opus', audio_duration_s: 2, audio_size_bytes: audio.length,
    });
    await insert('visitor_message_heard', { message_id: uuidToBin(SEED.messages.text), member_id: uuidToBin(ana.id), heard_at: ago(DAY) });
  });
}

/** Crea la base si falta, migra y carga los datos. */
export async function resetDatabase(db: Db, config: Config): Promise<void> {
  assertDisposable(config);
  await createDatabase(config);
  await migrate(db);
  await seed(db, config);
}
