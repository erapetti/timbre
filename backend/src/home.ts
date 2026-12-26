/** Gestión del hogar, miembros, dispositivos e historial. */
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { binToUuid, optBin, optUuid, toJson, uuidToBin, type Queries } from './db.ts';
import type { Engine } from './engine.ts';
import type * as S from './schemas.ts';
import { DEFAULT_QUICK_MESSAGES, getHousehold, toMember, type Member } from './store.ts';
import { ApiError, log, newInviteCode, newToken, sha256 } from './util.ts';
import { removeAudio } from './worker.ts';

const DAY = 24 * 3600_000;
const TOKEN_ROTATION_MS = 30 * DAY;
const notFound = (what: string) => new ApiError(404, 'not_found', `${what} no existe`);

export interface Auth { member: Member; deviceId: string }

export class Home {
  private readonly engine: Engine;
  constructor(engine: Engine) {
    this.engine = engine;
  }
  private get db() { return this.engine.db; }
  private now() { return this.engine.now(); }

  // ───────── Autenticación de dispositivos ─────────

  async authDevice(token: string | null): Promise<Auth> {
    const unauthorized = new ApiError(401, 'unauthorized', 'Dispositivo no autorizado');
    if (!token) throw unauthorized;
    const hash = sha256(token);
    const row = await this.db.one(
      `SELECT d.id AS device_id, d.token_hash, d.last_seen_at, m.* FROM device d JOIN member m ON m.id = d.member_id
        WHERE (d.token_hash = ? OR d.next_token_hash = ?) AND d.status <> 'revoked' AND m.status = 'active'`, [hash, hash]);
    if (!row) throw unauthorized;
    const now = this.now();
    if (!hash.equals(row.token_hash)) {
      // Primer uso del token rotado: recién ahora deja de valer el anterior.
      await this.db.run('UPDATE device SET token_hash = next_token_hash, next_token_hash = NULL, token_issued_at = ? WHERE id = ? AND next_token_hash = ?', [now, row.device_id, hash]);
    }
    if (!row.last_seen_at || now.getTime() - row.last_seen_at.getTime() > 60_000) {
      await this.db.run('UPDATE device SET last_seen_at = ? WHERE id = ?', [now, row.device_id]);
    }
    return { member: toMember(row), deviceId: binToUuid(row.device_id) };
  }

  // ───────── Hogar ─────────

  async household(admin: boolean) {
    const h = await getHousehold(this.db);
    const wifi = await this.db.rows('SELECT * FROM household_wifi ORDER BY ssid, bssid');
    return {
      id: h.id, address_line: h.addressLine, display_name: h.displayName, visitor_note: h.visitorNote,
      geo_lat: h.geoLat, geo_lng: h.geoLng, geo_radius_m: h.geoRadiusM,
      phase1_timeout_s: h.phase1TimeoutS, ack_window_s: h.ackWindowS, visit_timeout_s: h.visitTimeoutS,
      allow_calls: h.allowCalls, allow_video: h.allowVideo, allow_voice_messages: h.allowVoiceMessages,
      voice_message_max_s: h.voiceMessageMaxS, call_max_s: this.engine.config.callMaxS, paused: h.paused,
      quiet_hours: h.quietHours, quick_messages: h.quickMessages,
      wifi: wifi.map((w) => ({ id: binToUuid(w.id), ssid: w.ssid, bssid: w.bssid, label: w.label })),
      ...(admin ? this.qrUrls(h.qrToken) : {}),
    };
  }

  private qrUrls(token: string) {
    const base = this.engine.config.publicUrl;
    return { qr_url: `${base}/t/${token}`, qr_short_url: `${base}/t/${token.slice(0, 8)}` };
  }

  async patchHousehold(auth: Auth, patch: z.infer<typeof S.PatchHousehold>) {
    await this.db.tx(async (q) => {
      const cols = Object.entries(patch).map(([k, v]): [string, unknown] =>
        [k, k === 'quiet_hours' || k === 'quick_messages' ? toJson(v) : v]);
      await q.run(`UPDATE household SET ${cols.map(([c]) => `${c} = ?`).join(', ')}, updated_at = ?`, [...cols.map(([, v]) => v), this.now()]);
      await this.audit(q, auth.member.id, 'household.update', patch);
    });
    return this.household(true);
  }

  async rotateQr(auth: Auth) {
    const token = newToken(16);
    await this.db.tx(async (q) => {
      await q.run('UPDATE household SET qr_token = ?, updated_at = ?', [token, this.now()]);
      await this.audit(q, auth.member.id, 'household.rotate_qr', {});
    });
    return this.qrUrls(token);
  }

  /** Crea el único hogar si no existe. */
  async bootstrap(address: string): Promise<{ created: boolean; url: string }> {
    const now = this.now();
    // INSERT IGNORE sobre la clave única "singleton": idempotente aunque se ejecute dos veces a la vez.
    const n = await this.db.run(
      'INSERT IGNORE INTO household (id, address_line, qr_token, quick_messages, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [uuidToBin(randomUUID()), address, newToken(16), JSON.stringify(DEFAULT_QUICK_MESSAGES), now, now]);
    return { created: n === 1, url: this.qrUrls((await getHousehold(this.db)).qrToken).qr_url };
  }

  // ───────── WiFi ─────────

  async addWifi(auth: Auth, w: z.infer<typeof S.AddWifi>) {
    const id = randomUUID();
    await this.db.tx(async (q) => {
      const home = await getHousehold(q, true);
      if (await q.one('SELECT 1 AS x FROM household_wifi WHERE ssid = ? AND bssid <=> ?', [w.ssid, w.bssid ?? null])) {
        throw new ApiError(409, 'already_exists', 'Esa red ya está registrada');
      }
      await q.run('INSERT INTO household_wifi (id, household_id, ssid, bssid, label) VALUES (?, ?, ?, ?, ?)',
        [uuidToBin(id), uuidToBin(home.id), w.ssid, w.bssid ?? null, w.label ?? null]);
      await this.audit(q, auth.member.id, 'wifi.add', { id, ssid: w.ssid });
    });
    return { id, ssid: w.ssid, bssid: w.bssid ?? null, label: w.label ?? null };
  }

  async renameWifi(auth: Auth, id: string, label: string | null) {
    await this.db.tx(async (q) => {
      if (!(await q.run('UPDATE household_wifi SET label = ? WHERE id = ?', [label, uuidToBin(id)]))) throw notFound('La red');
      await this.audit(q, auth.member.id, 'wifi.rename', { id, label });
    });
  }

  async deleteWifi(auth: Auth, id: string) {
    await this.db.tx(async (q) => {
      if (!(await q.run('DELETE FROM household_wifi WHERE id = ?', [uuidToBin(id)]))) throw notFound('La red');
      await this.audit(q, auth.member.id, 'wifi.delete', { id });
    });
  }

  // ───────── Miembros e invitaciones ─────────

  async members() {
    const members = await this.db.rows(
      `SELECT m.*, d.id AS d_id, d.model, d.app_version, d.android_version, d.last_seen_at, d.status AS d_status,
              d.last_presence, d.last_presence_at, d.last_presence_source
         FROM member m LEFT JOIN device d ON d.member_id = m.id AND d.status <> 'revoked' ORDER BY m.created_at`);
    const invites = await this.db.rows('SELECT * FROM invite WHERE used_at IS NULL AND expires_at > ? ORDER BY created_at', [this.now()]);
    return {
      members: members.map((r) => ({
        id: binToUuid(r.id), display_name: r.display_name, role: r.role, status: r.status,
        device: r.d_id && {
          model: r.model, app_version: r.app_version, android_version: r.android_version, status: r.d_status, last_seen_at: r.last_seen_at,
          last_presence: r.last_presence, last_presence_at: r.last_presence_at, last_presence_source: r.last_presence_source,
        },
      })),
      invites: invites.map((r) => ({ id: binToUuid(r.id), code: r.code, role: r.role, member_id: optUuid(r.member_id), expires_at: r.expires_at })),
    };
  }

  /** `auth` es null cuando la emite el operador desde el CLI. */
  async createInvite(auth: Auth | null, input: { role: 'admin' | 'member'; member_id?: string | null }) {
    const id = randomUUID();
    const code = newInviteCode();
    const now = this.now();
    const expiresAt = new Date(now.getTime() + DAY);
    await this.db.tx(async (q) => {
      const home = await getHousehold(q);
      if (input.member_id && !(await q.one("SELECT 1 AS x FROM member WHERE id = ? AND status = 'active'", [uuidToBin(input.member_id)]))) throw notFound('El miembro');
      await q.run('INSERT INTO invite (id, household_id, code, role, member_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [uuidToBin(id), uuidToBin(home.id), code, input.role, optBin(input.member_id ?? null), optBin(auth?.member.id ?? null), now, expiresAt]);
      await this.audit(q, auth?.member.id ?? null, 'invite.create', { id, role: input.role, member_id: input.member_id ?? null });
    });
    // El código va en el fragmento para que no quede en ningún access log.
    return { id, code, role: input.role, expires_at: expiresAt, url: `${this.engine.config.publicUrl}/app#invite=${code}` };
  }

  async deleteInvite(auth: Auth, id: string) {
    await this.db.tx(async (q) => {
      if (!(await q.run('DELETE FROM invite WHERE id = ? AND used_at IS NULL', [uuidToBin(id)]))) throw notFound('La invitación');
      await this.audit(q, auth.member.id, 'invite.delete', { id });
    });
  }

  async acceptInvite(code: string, input: z.infer<typeof S.AcceptInvite>) {
    const now = this.now();
    const token = newToken(32);
    const deviceId = randomUUID();
    const r = await this.db.tx(async (q) => {
      const inv = await q.one('SELECT * FROM invite WHERE code = ? AND used_at IS NULL AND expires_at > ? FOR UPDATE', [code.toUpperCase(), now]);
      if (!inv) throw new ApiError(404, 'invalid_invite', 'El código no existe, ya se usó o venció');
      let memberId = optUuid(inv.member_id);
      if (memberId) {
        if (!(await q.one("SELECT 1 AS x FROM member WHERE id = ? AND status = 'active'", [inv.member_id]))) throw new ApiError(404, 'invalid_invite', 'El miembro fue dado de baja');
      } else {
        if (!input.display_name) throw new ApiError(422, 'invalid_body', 'Falta display_name');
        memberId = randomUUID();
        await q.run('INSERT INTO member (id, household_id, display_name, role, created_at) VALUES (?, ?, ?, ?, ?)',
          [uuidToBin(memberId), inv.household_id, input.display_name, inv.role, now]);
      }
      await this.revokeDevices(q, memberId);
      const d = input.device;
      if (d.fcm_token) await this.releaseFcmToken(q, d.fcm_token, deviceId);
      await q.run(
        `INSERT INTO device (id, member_id, token_hash, token_issued_at, fcm_token, app_version, android_version, model, last_seen_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [uuidToBin(deviceId), uuidToBin(memberId), sha256(token), now, d.fcm_token ?? null, d.app_version ?? null, d.android_version ?? null, d.model ?? null, now, now]);
      await q.run('UPDATE invite SET used_by = ?, used_at = ? WHERE id = ?', [uuidToBin(memberId), now, inv.id]);
      await this.audit(q, memberId, 'invite.accept', { invite_id: binToUuid(inv.id), device_id: deviceId });
      return { memberId };
    });
    this.engine.bus.emit('member_revoked', r.memberId);
    const auth = await this.authDevice(token);
    return { device_token: token, member: this.profile(auth.member), household: await this.household(auth.member.role === 'admin') };
  }

  async patchMember(auth: Auth, id: string, patch: z.infer<typeof S.PatchMember>) {
    await this.db.tx(async (q) => {
      await getHousehold(q, true); // serializa los cambios para no quedarse sin admins
      const row = await q.one('SELECT * FROM member WHERE id = ?', [uuidToBin(id)]);
      if (!row) throw notFound('El miembro');
      const losesAdmin = row.role === 'admin' && row.status === 'active' && (patch.role === 'member' || patch.status === 'disabled');
      if (losesAdmin && Number((await q.one("SELECT COUNT(*) AS n FROM member WHERE role = 'admin' AND status = 'active'"))!.n) <= 1) {
        throw new ApiError(409, 'last_admin', 'Tiene que quedar al menos un administrador');
      }
      const cols = Object.entries(patch);
      await q.run(`UPDATE member SET ${cols.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ?`, [...cols.map(([, v]) => v), uuidToBin(id)]);
      if (patch.status === 'disabled') await this.revokeDevices(q, id);
      await this.audit(q, auth.member.id, 'member.update', { id, ...patch });
    });
    if (patch.status === 'disabled') this.engine.bus.emit('member_revoked', id);
  }

  /** Desvincula el teléfono de un miembro sin darlo de baja. */
  async revokeDevice(auth: Auth, memberId: string) {
    await this.db.tx(async (q) => {
      if (!(await this.revokeDevices(q, memberId))) throw notFound('El dispositivo');
      await this.audit(q, auth.member.id, 'device.revoke', { member_id: memberId });
    });
    this.engine.bus.emit('member_revoked', memberId);
  }

  private revokeDevices(q: Queries, memberId: string): Promise<number> {
    return q.run("UPDATE device SET status = 'revoked', fcm_token = NULL WHERE member_id = ? AND status <> 'revoked'", [uuidToBin(memberId)]);
  }
  /** Un token FCM identifica un teléfono: no puede quedar asociado a dos dispositivos. */
  private async releaseFcmToken(q: Queries, fcmToken: string, deviceId: string): Promise<void> {
    await q.run('UPDATE device SET fcm_token = NULL WHERE fcm_token = ? AND id <> ?', [fcmToken, uuidToBin(deviceId)]);
  }

  // ───────── Mi perfil y dispositivo ─────────

  profile(m: Member) {
    return {
      id: m.id, display_name: m.displayName, role: m.role, dnd_until: m.dndUntil, dnd_schedule: m.dndSchedule,
      notify_when_away: m.notifyWhenAway, recent_activity_min: m.recentActivityMin,
    };
  }

  async patchMe(auth: Auth, patch: z.infer<typeof S.PatchMe>) {
    const cols = Object.entries(patch).map(([k, v]): [string, unknown] => [k, k === 'dnd_schedule' ? toJson(v) : v]);
    await this.db.run(`UPDATE member SET ${cols.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ?`, [...cols.map(([, v]) => v), uuidToBin(auth.member.id)]);
    return this.profile(toMember((await this.db.one('SELECT * FROM member WHERE id = ?', [uuidToBin(auth.member.id)]))!));
  }

  /** Actualiza el dispositivo. Si el device token tiene más de 30 días, entrega uno nuevo. */
  async putDevice(auth: Auth, d: z.infer<typeof S.DeviceInfo>) {
    const now = this.now();
    return this.db.tx(async (q) => {
      const id = uuidToBin(auth.deviceId);
      if (d.fcm_token) {
        await this.releaseFcmToken(q, d.fcm_token, auth.deviceId);
        await q.run("UPDATE device SET fcm_token = ?, status = 'active' WHERE id = ? AND status <> 'revoked'", [d.fcm_token, id]);
      }
      await q.run('UPDATE device SET app_version = COALESCE(?, app_version), android_version = COALESCE(?, android_version), model = COALESCE(?, model) WHERE id = ?',
        [d.app_version ?? null, d.android_version ?? null, d.model ?? null, id]);
      const row = await q.one('SELECT token_issued_at FROM device WHERE id = ?', [id]);
      if (now.getTime() - row!.token_issued_at.getTime() < TOKEN_ROTATION_MS) return { device_id: auth.deviceId };
      const token = newToken(32);
      await q.run('UPDATE device SET next_token_hash = ? WHERE id = ?', [sha256(token), id]);
      return { device_id: auth.deviceId, device_token: token };
    });
  }

  // ───────── Historial ─────────

  async history(auth: Auth, limit: number, cursor: string | null) {
    const since = new Date(this.now().getTime() - 90 * DAY);
    let before: [Date, Buffer] | null = null;
    if (cursor) {
      const m = /^(\d{1,15})\.([0-9a-f]{32})$/.exec(Buffer.from(cursor, 'base64url').toString());
      if (!m) throw new ApiError(422, 'invalid_cursor', 'Cursor inválido');
      before = [new Date(Number(m[1])), Buffer.from(m[2]!, 'hex')];
    }
    const rows = await this.db.rows(
      `SELECT v.*, m.display_name AS owner_name FROM visit v LEFT JOIN member m ON m.id = v.owner_member_id
        WHERE v.test_member_id IS NULL AND v.created_at > ? ${before ? 'AND (v.created_at < ? OR (v.created_at = ? AND v.id < ?))' : ''}
        ORDER BY v.created_at DESC, v.id DESC LIMIT ?`,
      [since, ...(before ? [before[0], before[0], before[1]] : []), limit + 1]);
    const page = rows.slice(0, limit);
    const messages = page.length ? await this.db.rows('SELECT * FROM visitor_message WHERE visit_id IN (?) ORDER BY seq', [page.map((r) => r.id)]) : [];
    const heard = messages.length ? await this.db.rows('SELECT * FROM visitor_message_heard WHERE message_id IN (?)', [messages.map((m) => m.id)]) : [];
    const unheard = await this.db.one(
      `SELECT COUNT(*) AS n FROM visitor_message m WHERE m.created_at > ? AND NOT EXISTS
         (SELECT 1 FROM visitor_message_heard h WHERE h.message_id = m.id AND h.member_id = ?)`, [since, uuidToBin(auth.member.id)]);
    const last = page.at(-1);
    return {
      visits: page.map((v) => {
        const own = messages.filter((m) => m.visit_id.equals(v.id));
        return {
          visit_id: binToUuid(v.id), created_at: v.created_at, ended_at: v.ended_at, state: v.state,
          result: { ENDED: 'attended', EXPIRED: own.length ? 'message' : 'missed', CANCELLED: 'cancelled' }[v.state as string] ?? 'active',
          end_reason: v.end_reason, quiet: !!v.quiet, handled_action: v.handled_action,
          owner_member: v.owner_member_id && { id: binToUuid(v.owner_member_id), display_name: v.owner_name },
          call_duration_s: v.call_duration_s,
          messages: own.map((m) => {
            const by = heard.filter((h) => h.message_id.equals(m.id)).map((h) => binToUuid(h.member_id));
            return {
              id: binToUuid(m.id), created_at: m.created_at, text: m.text, heard: by.includes(auth.member.id), heard_by: by,
              audio: m.audio_object_key && { mime: m.audio_mime, duration_s: m.audio_duration_s, size_bytes: m.audio_size_bytes, url: `/api/v1/history/messages/${binToUuid(m.id)}/audio` },
            };
          }),
        };
      }),
      unheard_count: Number(unheard!.n),
      next_cursor: rows.length > limit && last ? Buffer.from(`${last.created_at.getTime()}.${last.id.toString('hex')}`).toString('base64url') : null,
    };
  }

  async messageAudio(id: string): Promise<{ key: string; mime: string }> {
    const m = await this.db.one('SELECT audio_object_key AS k, audio_mime AS mime FROM visitor_message WHERE id = ?', [uuidToBin(id)]);
    if (!m?.k) throw notFound('El audio');
    return { key: m.k, mime: m.mime };
  }

  async markHeard(auth: Auth, id: string) {
    if (!(await this.db.one('SELECT 1 AS x FROM visitor_message WHERE id = ?', [uuidToBin(id)]))) throw notFound('El mensaje');
    await this.db.run('INSERT IGNORE INTO visitor_message_heard (message_id, member_id, heard_at) VALUES (?, ?, ?)', [uuidToBin(id), uuidToBin(auth.member.id), this.now()]);
  }

  async deleteMessage(auth: Auth, id: string) {
    const m = await this.db.one('SELECT audio_object_key AS k FROM visitor_message WHERE id = ?', [uuidToBin(id)]);
    if (!m) throw notFound('El mensaje');
    if (m.k) await removeAudio(this.engine.config.audioDir, m.k);
    await this.db.tx(async (q) => {
      await q.run('DELETE FROM visitor_message WHERE id = ?', [uuidToBin(id)]);
      await this.audit(q, auth.member.id, 'message.delete', { id });
    });
  }

  private async audit(q: Queries, memberId: string | null, action: string, payload: object) {
    await q.run('INSERT INTO audit_log (ts, member_id, action, payload) VALUES (?, ?, ?, ?)', [this.now(), optBin(memberId), action, JSON.stringify(payload)]);
    log('info', 'Auditoría', { action, member_id: memberId });
  }
}
