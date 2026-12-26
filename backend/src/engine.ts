/**
 * Motor de visitas: carga la visita bajo lock, le aplica la máquina de estados, persiste el
 * resultado (visita, timers, bitácora y eventos) en una transacción y recién después avisa.
 */
import { EventEmitter } from 'node:events';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import type { Config } from './config.ts';
import { binToUuid, ConcurrentUpdate, fromJson, optBin, optUuid, uuidToBin, type Db, type Queries, type Row } from './db.ts';
import {
  isFinal, timersFor, transition,
  type Ack, type JobKind, type MessageEffect, type Outcome, type PushEffect, type Settings, type StreamEffect, type Target, type Visit, type VisitEvent,
} from './machine.ts';
import type { PushSender } from './push.ts';
import { inSchedule } from './schedule.ts';
import { getHousehold, pushDevices, toVisit, visitColumns, type Household, type PushDevice } from './store.ts';
import { ApiError, iceServers, log, newToken, sha256 } from './util.ts';

export type Presence = 'home' | 'away' | 'unknown';
export interface AckInput {
  phase: 1 | 2;
  presence: Presence;
  source: 'wifi' | 'gps' | 'none';
  will_ring: boolean;
  reason: 'ringing' | 'away' | 'app_dnd' | 'system_dnd' | 'quiet_inactive' | 'passed' | 'in_call';
}
export interface MemberRef { id: string; display_name: string }
export interface StreamEvent { type: string; visit_id: string; seq: number; ts: string; [k: string]: unknown }
export interface NewMessage { text: string | null; audio: { key: string; mime: string; durationS: number; size: number } | null }
type SignalKind = 'offer' | 'answer' | 'ice' | 'bye';

export const VISIT_TOKEN_GRACE_MS = 15 * 60_000;
export const VISITOR_GONE_MS = 60_000;
export const MAX_MESSAGES = 3;
export const RING_TTL_S = 60;
/** Tope de eventos por visita: una llamada usa unas decenas; más es un cliente que intenta llenar la base. */
export const MAX_SIGNAL_SEQ = 1000;
const MESSAGE_TTL_S = 24 * 3600;
const HOUR = 3600_000;
const ACTIVE = "state NOT IN ('ENDED','EXPIRED','CANCELLED')";

interface AfterCommit { visit: Visit; pushes: PushEffect[]; names: Map<string, string> }

export class Engine {
  readonly db: Db;
  readonly config: Config;
  readonly bus = new EventEmitter().setMaxListeners(0);
  readonly metrics = { pushLatencyMs: [] as number[], pushFailed: 0, pushOk: 0, callsConnected: 0, callsFailed: 0 };
  now: () => Date;
  private readonly push: PushSender;
  private readonly background = new Set<Promise<unknown>>();

  constructor(db: Db, config: Config, push: PushSender, now: () => Date = () => new Date()) {
    this.db = db;
    this.config = config;
    this.push = push;
    this.now = now;
  }

  /** Espera a que terminen los envíos de push en curso (apagado ordenado y tests). */
  async idle(): Promise<void> {
    while (this.background.size) await Promise.allSettled([...this.background]);
  }
  private spawn(p: Promise<unknown>): void {
    const t = p.catch((err) => log('error', 'Falló una tarea en segundo plano', { err })).finally(() => this.background.delete(t));
    this.background.add(t);
  }

  // ───────────────────────── Creación ─────────────────────────

  async createVisit(input: { ipHash: Buffer; userAgent: string | null; visitToken?: string | null }): Promise<{ visit: Visit; token: string; created: boolean }> {
    const token = newToken(16);
    const now = this.now();
    const result = await this.db.tx(async (q) => {
      const home = await getHousehold(q, true); // serializa las altas: los límites no se pueden saltear en paralelo
      if (home.paused) throw new ApiError(403, 'paused', 'El timbre está desactivado temporalmente');
      if (input.visitToken) {
        const prev = await q.one(`SELECT * FROM visit WHERE visit_token_hash = ? AND ${ACTIVE}`, [sha256(input.visitToken)]);
        if (prev) return { visit: toVisit(prev), token: input.visitToken, created: false as const };
      }
      await this.checkLimits(q, input.ipHash, now);
      return { ...(await this.insertVisit(q, home, token, input, null)), token, created: true as const };
    });
    if ('after' in result) this.dispatch(result.after);
    return result;
  }

  /** "Probar timbre": una visita que solo le suena al dispositivo de ese miembro. */
  async createTestVisit(memberId: string): Promise<Visit> {
    const r = await this.db.tx(async (q) => {
      const home = await getHousehold(q, true);
      const running = await q.one(`SELECT id FROM visit WHERE test_member_id = ? AND ${ACTIVE}`, [uuidToBin(memberId)]);
      if (running) throw new ApiError(409, 'test_in_progress', 'Ya hay una prueba en curso');
      return this.insertVisit(q, home, newToken(16), { ipHash: null, userAgent: null }, memberId);
    });
    this.dispatch(r.after);
    return r.visit;
  }

  private async checkLimits(q: Queries, ipHash: Buffer, now: Date): Promise<void> {
    if (await q.one('SELECT 1 AS x FROM ip_block WHERE ip_hash = ? AND expires_at > ?', [ipHash, now])) {
      throw new ApiError(429, 'blocked', 'Demasiados intentos. Probá más tarde');
    }
    const hourAgo = new Date(now.getTime() - HOUR);
    const active = await q.one(`SELECT COUNT(*) AS n FROM visit WHERE ${ACTIVE} AND test_member_id IS NULL`);
    const recent = await q.one(
      'SELECT COUNT(*) AS n, SUM(visitor_ip_hash = ?) AS ip FROM visit WHERE created_at > ? AND test_member_id IS NULL', [ipHash, hourAgo]);
    if (active!.n >= this.config.maxActiveVisits || recent!.n >= this.config.maxVisitsPerHour || Number(recent!.ip ?? 0) >= this.config.maxVisitsPerIpHour) {
      throw new ApiError(429, 'too_many_visits', 'Esperá un momento antes de volver a tocar');
    }
  }

  private async insertVisit(q: Queries, home: Household, token: string, input: { ipHash: Buffer | null; userAgent: string | null }, testMemberId: string | null) {
    const now = this.now();
    const visit: Visit = {
      id: randomUUID(), householdId: home.id, createdAt: now, endedAt: null, state: 'RINGING_P1', endReason: null,
      phase: 1, quiet: inSchedule(home.quietHours, now), ownerMemberId: null, priorOwnerMemberId: null, callMedia: null,
      callRequestedAt: null, callExclusive: false, callRetries: 0, callConnectingAt: null, callStartedAt: null, callDurationS: null,
      goingSince: null, ringAgainAt: null, phaseStartedAt: now, deadlineAt: new Date(now.getTime() + home.visitTimeoutS * 1000),
      notice: null, version: 1, eventSeq: 0, handledAction: null, testMemberId,
    };
    const cols: [string, unknown][] = [
      ...visitColumns(visit),
      ['visit_token_hash', sha256(token)], ['visitor_ip_hash', input.ipHash],
      ['visitor_user_agent', input.userAgent?.slice(0, 200) ?? null], ['visitor_seen_at', now],
    ];
    await q.run(`INSERT INTO visit (${cols.map(([c]) => c).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, cols.map(([, v]) => v));
    await this.schedule(q, visit, this.settings(home));
    await this.logEvent(q, visit.id, testMemberId ? 'test_ring' : 'ring', testMemberId ? `member:${testMemberId}` : 'visitor', { quiet: visit.quiet });
    const names = await this.names(q);
    await this.emit(q, visit, [], true, [], [], names);
    log('info', 'Visita creada', { visit_id: visit.id, quiet: visit.quiet, test: !!testMemberId });
    return { visit, after: { visit, names, pushes: [{ kind: 'ring', to: {}, high: true }] } as AfterCommit };
  }

  // ───────────────────────── Transiciones ─────────────────────────

  /** Aplica un evento a la visita. `prepare` corre dentro de la transacción, con la fila bloqueada. */
  async apply(visitId: string, event: VisitEvent, actor: string, prepare?: (q: Queries, v: Visit) => Promise<void>): Promise<Visit> {
    const after = await this.db.tx(async (q): Promise<AfterCommit> => {
      const visit = await this.lockVisit(q, visitId);
      const names = await this.names(q);
      const acksBefore = await this.acks(q, visitId);
      if (prepare) await prepare(q, visit);
      return this.commitEvent(q, visit, event, actor, names, acksBefore);
    });
    this.dispatch(after);
    return after.visit;
  }

  private async commitEvent(q: Queries, visit: Visit, event: VisitEvent, actor: string, names: Map<string, string>, acksBefore: Ack[]): Promise<AfterCommit> {
    const home = await getHousehold(q);
    const settings = this.settings(home);
    const acks = await this.acks(q, visit.id);
    let outcome: Outcome;
    try {
      const expectedDevices = (await this.recipients(q, visit, {})).map((d) => d.id);
      outcome = transition({ visit, settings, acks, expectedDevices, now: this.now() }, event);
    } catch (err) {
      if (err instanceof ApiError && typeof err.details.owner_member_id === 'string') {
        const id = err.details.owner_member_id;
        throw new ApiError(err.status, err.code, `Ya se hizo cargo ${names.get(id)}`, { owner_member: { id, display_name: names.get(id) } });
      }
      throw err;
    }

    const next: Visit = { ...visit, ...outcome.patch };
    const changed = Object.keys(outcome.patch).length > 0;
    if (changed) {
      next.version = visit.version + 1;
      const cols = visitColumns({ ...outcome.patch, version: next.version });
      const claims = visit.ownerMemberId === null && next.ownerMemberId !== null;
      const n = await q.run(
        `UPDATE visit SET ${cols.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ? AND version = ?${claims ? ' AND owner_member_id IS NULL' : ''}`,
        [...cols.map(([, v]) => v), uuidToBin(visit.id), visit.version]);
      if (n !== 1) throw new ConcurrentUpdate();
      await this.schedule(q, next, settings);
      if (next.state !== visit.state) log('info', 'Transición', { visit_id: visit.id, from: visit.state, to: next.state, event: event.type, end_reason: next.endReason });
    }
    if (event.type !== 'evaluate' && (changed || !['timer', 'accept_call'].includes(event.type))) {
      const { type, ...payload } = event;
      await this.logEvent(q, visit.id, type === 'timer' ? (payload as { kind: string }).kind : type, actor, { ...payload, from: visit.state, to: next.state });
    } else if (changed) {
      await this.logEvent(q, visit.id, 'escalation', 'system', { from: visit.state, to: next.state, phase: next.phase });
    }
    const ringingChanged = ringingKey(visit, acksBefore) !== ringingKey(next, acks);
    await this.emit(q, next, outcome.before, changed || ringingChanged, outcome.after, acks, names);

    const pushes = [...outcome.pushes];
    if (next.state === 'EXPIRED' && visit.state !== 'EXPIRED' && (await this.blockAbuser(q, next))) pushes.push({ kind: 'admin_alert', to: {}, high: false });
    if (next.state === 'IN_CALL' && visit.state !== 'IN_CALL') this.metrics.callsConnected++;
    if (visit.state === 'CALL_CONNECTING' && event.type === 'timer' && changed) this.metrics.callsFailed++;
    return { visit: next, pushes, names };
  }

  /** N visitas expiradas seguidas desde la misma IP: se bloquea 24 h (9.4). */
  private async blockAbuser(q: Queries, visit: Visit): Promise<boolean> {
    if (visit.endReason === 'declined_by_member' || visit.testMemberId) return false;
    const ip = (await q.one('SELECT visitor_ip_hash AS h FROM visit WHERE id = ?', [uuidToBin(visit.id)]))?.h as Buffer | null;
    if (!ip) return false;
    const now = this.now();
    const last = await q.one('SELECT expires_at FROM ip_block WHERE ip_hash = ?', [ip]);
    const since = last?.expires_at ?? new Date(now.getTime() - 24 * HOUR);
    const rows = await q.rows('SELECT state, end_reason FROM visit WHERE visitor_ip_hash = ? AND created_at > ? ORDER BY created_at DESC LIMIT ?', [ip, since, this.config.blockAfterExpired]);
    if (rows.length < this.config.blockAfterExpired || !rows.every((r) => r.state === 'EXPIRED' && r.end_reason !== 'declined_by_member')) return false;
    await q.run(
      `INSERT INTO ip_block (household_id, ip_hash, created_at, expires_at) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE created_at = VALUES(created_at), expires_at = VALUES(expires_at)`,
      [uuidToBin(visit.householdId), ip, now, new Date(now.getTime() + 24 * HOUR)]);
    log('warn', 'IP bloqueada por visitas expiradas seguidas', { visit_id: visit.id });
    return true;
  }

  /** Reprograma los timers de la visita con la versión nueva (5.2). */
  private async schedule(q: Queries, v: Visit, s: Settings): Promise<void> {
    await q.run("UPDATE scheduled_job SET status = 'cancelled' WHERE visit_id = ? AND status = 'pending'", [uuidToBin(v.id)]);
    for (const t of timersFor(v, s)) {
      await q.run('INSERT INTO scheduled_job (id, visit_id, kind, due_at, expected_version) VALUES (?, ?, ?, ?, ?)',
        [uuidToBin(randomUUID()), uuidToBin(v.id), t.kind, t.dueAt, v.version]);
    }
  }

  /** Ejecuta un timer vencido. Si la visita cambió desde que se programó, no hace nada. */
  async runTimer(visitId: string, kind: JobKind, expectedVersion: number): Promise<void> {
    const after = await this.db.tx(async (q) => {
      const visit = await this.lockVisit(q, visitId);
      if (visit.version !== expectedVersion) return null;
      return this.commitEvent(q, visit, { type: 'timer', kind }, 'system', await this.names(q), await this.acks(q, visitId));
    });
    if (after) this.dispatch(after);
  }

  // ───────────────────────── Acciones de miembros ─────────────────────────

  private async saveAck(q: Queries, visit: Visit, deviceId: string, a: AckInput): Promise<void> {
    const now = this.now();
    await q.run(
      `INSERT INTO visit_ack (visit_id, device_id, ts, phase, presence, source, will_ring, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE ts = VALUES(ts), phase = VALUES(phase), presence = VALUES(presence), source = VALUES(source),
         will_ring = VALUES(will_ring), reason = VALUES(reason)`,
      [uuidToBin(visit.id), uuidToBin(deviceId), now, a.phase, a.presence, a.source, a.will_ring ? 1 : 0, a.reason]);
  }

  async ack(visitId: string, device: { id: string; memberId: string }, a: AckInput): Promise<Visit> {
    return this.apply(visitId, { type: 'evaluate' }, `member:${device.memberId}`, async (q, v) => {
      this.assertAudience(v, device.memberId);
      const prev = await q.one('SELECT phase FROM visit_ack WHERE visit_id = ? AND device_id = ?', [uuidToBin(visitId), uuidToBin(device.id)]);
      if (a.phase > v.phase || (prev && prev.phase > a.phase)) return; // ack atrasado: no pisa el de la fase vigente
      await this.saveAck(q, v, device.id, a);
      await q.run('UPDATE device SET last_presence = ?, last_presence_at = ?, last_presence_source = ? WHERE id = ?',
        [a.presence, this.now(), a.source, uuidToBin(device.id)]);
      await this.logEvent(q, visitId, 'ack', `member:${device.memberId}`, { ...a });
      if (!prev) this.sampleLatency(this.now().getTime() - v.phaseStartedAt.getTime());
    });
  }

  async memberAction(visitId: string, device: { id: string; memberId: string }, event: Extract<VisitEvent, { memberId: string }>): Promise<Visit> {
    return this.apply(visitId, event, `member:${device.memberId}`, async (q, v) => {
      this.assertAudience(v, device.memberId);
      if ((event.type !== 'pass' && event.type !== 'decline_call') || isFinal(v.state)) return;
      const prev = await q.one('SELECT presence, source FROM visit_ack WHERE visit_id = ? AND device_id = ?', [uuidToBin(visitId), uuidToBin(device.id)]);
      await this.saveAck(q, v, device.id, { phase: v.phase, presence: prev?.presence ?? 'unknown', source: prev?.source ?? 'none', will_ring: false, reason: 'passed' });
    });
  }

  async memberMessage(visitId: string, device: { id: string; memberId: string }, m: { text?: string; preset_id?: string; finish?: boolean }): Promise<Visit> {
    let text = m.text;
    let effect: MessageEffect = m.finish ? 'finish' : 'none';
    if (m.preset_id) {
      const preset = (await getHousehold(this.db)).quickMessages.find((p) => p.id === m.preset_id);
      if (!preset) throw new ApiError(404, 'preset_not_found', 'Ese mensaje rápido no existe');
      text = preset.text;
      effect = preset.effect;
    }
    return this.memberAction(visitId, device, { type: 'message', memberId: device.memberId, text: text!, effect });
  }

  private assertAudience(v: Visit, memberId: string): void {
    if (v.testMemberId && v.testMemberId !== memberId) throw new ApiError(404, 'not_found', 'La visita no existe');
  }

  // ───────────────────────── Señalización ─────────────────────────

  /** Reenvía offer/answer/ice a la otra punta. "bye" es colgar. No queda en la bitácora. */
  async signal(visitId: string, from: { memberId: string } | 'visitor', kind: SignalKind, data: unknown): Promise<void> {
    if (kind === 'bye') {
      const lost = (data as { reason?: string } | null)?.reason === 'connection_lost';
      await this.apply(visitId, from === 'visitor' ? { type: 'hangup', by: 'visitor', lost } : { type: 'hangup', by: 'member', memberId: from.memberId, lost },
        from === 'visitor' ? 'visitor' : `member:${from.memberId}`);
      return;
    }
    await this.db.tx(async (q) => {
      const v = await this.lockVisit(q, visitId);
      if (from !== 'visitor' && v.ownerMemberId !== from.memberId) throw new ApiError(403, 'not_owner', 'Solo puede hacerlo quien atiende la visita');
      if (v.state !== 'CALL_CONNECTING' && v.state !== 'IN_CALL') throw new ApiError(409, 'invalid_state', 'No hay una llamada en curso', { state: v.state });
      if (v.eventSeq >= MAX_SIGNAL_SEQ) throw new ApiError(429, 'too_many_signals', 'Demasiados mensajes en esta llamada');
      const eff: StreamEffect = { audience: from === 'visitor' ? 'member' : 'visitor', to: from === 'visitor' ? { only: v.ownerMemberId! } : {}, type: 'signal', data: { kind, data } };
      await this.emit(q, v, [eff], false, [], [], new Map());
    });
    this.bus.emit('visit', visitId);
  }

  // ───────────────────────── Mensajes del visitante ─────────────────────────

  async leaveMessage(visitId: string, msg: NewMessage): Promise<{ id: string; seq: number }> {
    const now = this.now();
    const r = await this.db.tx(async (q) => {
      const visit = await this.lockVisit(q, visitId);
      if (visit.state !== 'EXPIRED') throw new ApiError(409, 'invalid_state', 'Todavía no se puede dejar un mensaje', { state: visit.state });
      const count = Number((await q.one('SELECT COUNT(*) AS n FROM visitor_message WHERE visit_id = ?', [uuidToBin(visitId)]))!.n);
      const maxSeq = Number((await q.one('SELECT COUNT(*) AS n FROM visit_event WHERE visit_id = ? AND type = ?', [uuidToBin(visitId), 'visitor_message']))!.n);
      // Los mensajes que borró un admin también cuentan para el límite.
      const seq = Math.max(count, maxSeq) + 1;
      if (seq > MAX_MESSAGES) throw new ApiError(429, 'too_many_messages', 'Ya dejaste 3 mensajes en esta visita');
      const id = randomUUID();
      const { text, audio } = msg;
      await q.run(
        `INSERT INTO visitor_message (id, visit_id, seq, created_at, text, audio_object_key, audio_mime, audio_duration_s, audio_size_bytes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [uuidToBin(id), uuidToBin(visitId), seq, now, text, audio?.key ?? null, audio?.mime ?? null, audio?.durationS ?? null, audio?.size ?? null]);
      await this.logEvent(q, visitId, 'visitor_message', 'visitor', { message_id: id, seq, has_text: !!text, has_audio: !!audio });
      await this.emit(q, visit, [{
        audience: 'member', to: {}, type: 'message',
        data: { from: 'visitor', message_id: id, message_seq: seq, text, audio_duration_s: audio?.durationS ?? null },
      }], false, [], [], new Map());
      return { id, seq, visit, home: await getHousehold(q) };
    });
    this.bus.emit('visit', visitId);
    this.spawn(this.pushMessage(r.visit, r.home, r.seq, msg));
    return { id: r.id, seq: r.seq };
  }

  private async pushMessage(visit: Visit, home: Household, seq: number, msg: NewMessage): Promise<void> {
    const now = this.now();
    const quiet = inSchedule(home.quietHours, now);
    const secs = Math.round(msg.audio?.durationS ?? 0);
    const preview = msg.text && msg.text.length > 60 ? `${msg.text.slice(0, 60)}…` : msg.text;
    const body = seq > 1 ? `Timbre perdido: ${seq} mensajes`
      : msg.audio ? `Timbre perdido: mensaje de voz (${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')})`
      : `Timbre perdido: «${preview}»`;
    const devices = await this.recipients(this.db, visit, {});
    await this.sendAll(devices, (d) => ({
      kind: 'visitor_message', visit_id: visit.id, count: String(seq), body,
      silent: String(seq > 1 || quiet || (d.dndUntil !== null && d.dndUntil > now) || inSchedule(d.dndSchedule, now)),
    }), false, MESSAGE_TTL_S, visit.id);
  }

  // ───────────────────────── Visitante: token, presencia ─────────────────────────

  async authVisitor(visitId: string, token: string | null): Promise<Visit> {
    const row = await this.db.one('SELECT * FROM visit WHERE id = ?', [uuidToBin(visitId)]);
    if (!token || !row || !timingSafeEqual(row.visit_token_hash, sha256(token))) throw new ApiError(401, 'unauthorized', 'Token de visita inválido');
    const visit = toVisit(row);
    if (visit.endedAt && this.now().getTime() - visit.endedAt.getTime() > VISIT_TOKEN_GRACE_MS) throw new ApiError(410, 'visit_gone', 'La visita ya terminó');
    return visit;
  }

  /** Heartbeat del visitante (SSE abierto, polling o cualquier acción). */
  async touchVisitor(visitId: string): Promise<void> {
    await this.db.run('UPDATE visit SET visitor_seen_at = ? WHERE id = ?', [this.now(), uuidToBin(visitId)]);
  }

  async cancelAbandoned(): Promise<void> {
    const rows = await this.db.rows(`SELECT id FROM visit WHERE ${ACTIVE} AND test_member_id IS NULL AND visitor_seen_at < ?`,
      [new Date(this.now().getTime() - VISITOR_GONE_MS)]);
    for (const r of rows) await this.apply(binToUuid(r.id), { type: 'visitor_gone' }, 'system');
  }

  // ───────────────────────── Eventos ─────────────────────────

  /** Eventos posteriores a `afterSeq` para el visitante (memberId = null) o para un miembro. */
  async eventsAfter(visitId: string, afterSeq: number, memberId: string | null): Promise<StreamEvent[]> {
    const m = optBin(memberId);
    const filter = memberId
      ? "audience = 'member' AND (only_member_id IS NULL OR only_member_id = ?) AND (except_member_id IS NULL OR except_member_id <> ?)"
      : "audience = 'visitor'";
    const rows = await this.db.rows(`SELECT seq, ts, type, payload FROM visit_outbox WHERE visit_id = ? AND seq > ? AND ${filter} ORDER BY seq`,
      [uuidToBin(visitId), afterSeq, ...(memberId ? [m, m] : [])]);
    return rows.map((r) => ({ ...fromJson<object>(r.payload), type: r.type, visit_id: visitId, seq: r.seq, ts: (r.ts as Date).toISOString() }));
  }

  /** Lo que ve el visitante: nunca incluye datos de los miembros (10.3). */
  visitorView(v: Visit) {
    return {
      visit_id: v.id,
      state: v.state,
      owner: v.ownerMemberId !== null || v.priorOwnerMemberId !== null,
      notice: v.notice,
      call_media: v.callMedia,
      going_since: v.goingSince?.toISOString() ?? null,
      can_leave_message: v.state === 'EXPIRED',
      declined: v.endReason === 'declined_by_member',
      call_duration_s: v.callDurationS,
    };
  }

  memberView(v: Visit, acks: Ack[], names: Map<string, string>) {
    const ref = (id: string | null): MemberRef | null => (id ? { id, display_name: names.get(id) ?? '' } : null);
    return {
      visit_id: v.id,
      state: v.state,
      phase: v.phase,
      quiet: v.quiet,
      test: v.testMemberId !== null,
      created_at: v.createdAt.toISOString(),
      owner: v.ownerMemberId !== null,
      owner_member: ref(v.ownerMemberId),
      /** Si no es null, la llamada se le ofrece solo a este miembro. */
      exclusive_member: v.callExclusive ? ref(v.priorOwnerMemberId) : null,
      call_media: v.callMedia,
      end_reason: v.endReason,
      ringing: ringingMembers(v, acks).map((id) => ref(id)!),
    };
  }

  async memberSnapshot(visitId: string, memberId: string): Promise<{ view: ReturnType<Engine['memberView']>; seq: number }> {
    const row = await this.db.one('SELECT * FROM visit WHERE id = ?', [uuidToBin(visitId)]);
    if (!row) throw new ApiError(404, 'not_found', 'La visita no existe');
    const v = toVisit(row);
    this.assertAudience(v, memberId);
    return { view: this.memberView(v, await this.acks(this.db, visitId), await this.names(this.db)), seq: v.eventSeq };
  }

  async activeVisitIds(memberId: string): Promise<string[]> {
    const rows = await this.db.rows(`SELECT id FROM visit WHERE ${ACTIVE} AND (test_member_id IS NULL OR test_member_id = ?)`, [uuidToBin(memberId)]);
    return rows.map((r) => binToUuid(r.id));
  }

  private async emit(q: Queries, v: Visit, before: StreamEffect[], stateChanged: boolean, after: StreamEffect[], acks: Ack[], names: Map<string, string>): Promise<void> {
    const only = (to: Target): Target => (v.testMemberId ? { ...to, only: to.only ?? v.testMemberId } : to);
    const list: { audience: string; to: Target; type: string; data: object }[] = [
      ...before,
      ...(stateChanged ? [
        { audience: 'visitor', to: {}, type: 'visit_state', data: this.visitorView(v) },
        { audience: 'member', to: {}, type: 'visit_state', data: this.memberView(v, acks, names) },
      ] : []),
      ...after,
    ];
    if (!list.length) return;
    const now = this.now();
    for (const e of list) {
      const to = e.audience === 'member' ? only(e.to) : {};
      const owner = v.ownerMemberId && e.type === 'stop_ringing' ? { owner_member: { id: v.ownerMemberId, display_name: names.get(v.ownerMemberId) } } : {};
      const ice = e.type === 'call_accepted' ? { ice_servers: iceServers(this.config.turn, v.id, now) } : {};
      await q.run('INSERT INTO visit_outbox (visit_id, seq, ts, audience, only_member_id, except_member_id, type, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [uuidToBin(v.id), ++v.eventSeq, now, e.audience, optBin(to.only ?? null), optBin(to.except ?? null), e.type, JSON.stringify({ ...e.data, ...owner, ...ice })]);
    }
    await q.run('UPDATE visit SET event_seq = ? WHERE id = ?', [v.eventSeq, uuidToBin(v.id)]);
  }

  // ───────────────────────── Push ─────────────────────────

  private dispatch(a: AfterCommit): void {
    this.bus.emit('visit', a.visit.id);
    if (a.pushes.length) this.spawn(this.sendPushes(a));
  }

  private async sendPushes({ visit: v, pushes, names }: AfterCommit): Promise<void> {
    for (const p of pushes) {
      let devices = await this.recipients(this.db, v, p.to);
      if (p.kind === 'admin_alert') devices = devices.filter((d) => d.role === 'admin');
      const data: Record<string, string> = {
        kind: p.kind, visit_id: v.id, phase: String(v.phase), quiet: String(v.quiet), state: v.state, sent_at: this.now().toISOString(),
        ...(v.testMemberId ? { test: 'true' } : {}),
        ...(v.callMedia ? { media: v.callMedia } : {}),
        ...(v.callExclusive ? { exclusive: 'true' } : {}),
        ...(v.ownerMemberId ? { owner_name: names.get(v.ownerMemberId) ?? '', action: v.handledAction ?? '' } : {}),
        ...(p.kind === 'admin_alert' ? { reason: 'ip_blocked' } : {}),
      };
      const stale = await this.sendAll(devices, () => data, p.high, RING_TTL_S, p.kind === 'admin_alert' ? `alert-${v.id}` : v.id);
      // Si no hay a quién esperar, no tiene sentido agotar la ventana de ack.
      if ((p.kind === 'ring' || p.kind === 'call_request') && (stale || !devices.length)) await this.apply(v.id, { type: 'evaluate' }, 'system');
    }
  }

  /** Devuelve cuántos dispositivos quedaron marcados como stale. */
  private async sendAll(devices: PushDevice[], data: (d: PushDevice) => Record<string, string>, high: boolean, ttlS: number, collapseKey: string): Promise<number> {
    const results = await Promise.all(devices.map(async (d) => ({ d, r: await this.push.send({ token: d.fcmToken, data: data(d), high, ttlS, collapseKey }) })));
    let stale = 0;
    for (const { d, r } of results) {
      if (r === 'ok') this.metrics.pushOk++;
      else this.metrics.pushFailed++;
      if (r !== 'invalid_token') continue;
      // La condición sobre fcm_token evita pisar un token que la app acaba de renovar.
      stale += await this.db.run("UPDATE device SET status = 'stale' WHERE id = ? AND fcm_token = ? AND status = 'active'", [uuidToBin(d.id), d.fcmToken]);
      log('warn', 'Token FCM inválido: dispositivo marcado como stale', { device_id: d.id });
    }
    return stale;
  }

  private async recipients(q: Queries, v: Visit, to: Target): Promise<PushDevice[]> {
    return (await pushDevices(q)).filter((d) =>
      (!v.testMemberId || d.memberId === v.testMemberId) && (!to.only || d.memberId === to.only) && d.memberId !== to.except);
  }

  // ───────────────────────── Auxiliares ─────────────────────────

  private settings(h: Household): Settings {
    return {
      phase1TimeoutS: h.phase1TimeoutS, ackWindowS: h.ackWindowS, visitTimeoutS: h.visitTimeoutS,
      allowCalls: h.allowCalls, allowVideo: h.allowVideo, callMaxS: this.config.callMaxS,
    };
  }
  private async lockVisit(q: Queries, id: string): Promise<Visit> {
    const row = await q.one('SELECT * FROM visit WHERE id = ? FOR UPDATE', [uuidToBin(id)]);
    if (!row) throw new ApiError(404, 'not_found', 'La visita no existe');
    return toVisit(row);
  }
  private async acks(q: Queries, visitId: string): Promise<Ack[]> {
    const rows = await q.rows('SELECT a.device_id, d.member_id, a.phase, a.will_ring FROM visit_ack a JOIN device d ON d.id = a.device_id WHERE a.visit_id = ? AND d.status <> ?', [uuidToBin(visitId), 'revoked']);
    return rows.map((r: Row) => ({ deviceId: binToUuid(r.device_id), memberId: optUuid(r.member_id)!, phase: r.phase, willRing: !!r.will_ring }));
  }
  private async names(q: Queries): Promise<Map<string, string>> {
    return new Map((await q.rows('SELECT id, display_name FROM member')).map((r) => [binToUuid(r.id), r.display_name as string]));
  }
  private async logEvent(q: Queries, visitId: string, type: string, actor: string, payload: object): Promise<void> {
    await q.run('INSERT INTO visit_event (visit_id, ts, type, actor, payload) VALUES (?, ?, ?, ?, ?)', [uuidToBin(visitId), this.now(), type, actor, JSON.stringify(payload)]);
  }
  private sampleLatency(ms: number): void {
    this.metrics.pushLatencyMs.push(ms);
    if (this.metrics.pushLatencyMs.length > 500) this.metrics.pushLatencyMs.shift();
  }
}

/** Miembros a los que les está sonando: "Sonando también a: Pedro, Lucía". */
function ringingMembers(v: Visit, acks: Ack[]): string[] {
  if (v.state !== 'RINGING_P1' && v.state !== 'RINGING_P2' && v.state !== 'CALL_REQUESTED') return [];
  return acks.filter((a) => a.willRing && a.phase === v.phase && (!v.callExclusive || a.memberId === v.priorOwnerMemberId)).map((a) => a.memberId);
}
const ringingKey = (v: Visit, acks: Ack[]): string => ringingMembers(v, acks).sort().join();
