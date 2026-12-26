/** Traducción entre filas de la base y objetos del dominio. */
import { binToUuid, fromJson, optUuid, optBin, type Row, type Queries } from './db.ts';
import type { MessageEffect, Visit } from './machine.ts';
import type { Schedule } from './schedule.ts';

export interface QuickMessage { id: string; text: string; effect: MessageEffect }

export interface Household {
  id: string;
  addressLine: string;
  displayName: string | null;
  visitorNote: string | null;
  qrToken: string;
  geoLat: number | null;
  geoLng: number | null;
  geoRadiusM: number;
  phase1TimeoutS: number;
  ackWindowS: number;
  visitTimeoutS: number;
  allowCalls: boolean;
  allowVideo: boolean;
  allowVoiceMessages: boolean;
  voiceMessageMaxS: number;
  paused: boolean;
  quietHours: Schedule | null;
  quickMessages: QuickMessage[];
}

export interface Member {
  id: string;
  displayName: string;
  role: 'admin' | 'member';
  dndUntil: Date | null;
  dndSchedule: Schedule | null;
  notifyWhenAway: boolean;
  recentActivityMin: number;
  status: 'active' | 'disabled';
}

export interface PushDevice { id: string; memberId: string; fcmToken: string; dndUntil: Date | null; dndSchedule: Schedule | null; role: 'admin' | 'member' }

export const DEFAULT_QUICK_MESSAGES: QuickMessage[] = [
  { id: 'going', text: 'Ya voy, esperá un momento', effect: 'going' },
  { id: 'leave_message', text: 'Ahora no puedo, dejame un mensaje, gracias', effect: 'leave_message' },
];

export const toHousehold = (r: Row): Household => ({
  id: binToUuid(r.id),
  addressLine: r.address_line,
  displayName: r.display_name,
  visitorNote: r.visitor_note,
  qrToken: r.qr_token,
  geoLat: r.geo_lat,
  geoLng: r.geo_lng,
  geoRadiusM: r.geo_radius_m,
  phase1TimeoutS: r.phase1_timeout_s,
  ackWindowS: r.ack_window_s,
  visitTimeoutS: r.visit_timeout_s,
  allowCalls: !!r.allow_calls,
  allowVideo: !!r.allow_video,
  allowVoiceMessages: !!r.allow_voice_messages,
  voiceMessageMaxS: r.voice_message_max_s,
  paused: !!r.paused,
  quietHours: r.quiet_hours === null ? null : fromJson<Schedule>(r.quiet_hours),
  quickMessages: fromJson<QuickMessage[]>(r.quick_messages),
});

export async function getHousehold(q: Queries, lock = false): Promise<Household> {
  const row = await q.one(`SELECT * FROM household LIMIT 1${lock ? ' FOR UPDATE' : ''}`);
  if (!row) throw new Error('No hay un hogar creado: ejecutar "timbre bootstrap"');
  return toHousehold(row);
}

export const toMember = (r: Row): Member => ({
  id: binToUuid(r.id),
  displayName: r.display_name,
  role: r.role,
  dndUntil: r.dnd_until,
  dndSchedule: r.dnd_schedule === null ? null : fromJson<Schedule>(r.dnd_schedule),
  notifyWhenAway: !!r.notify_when_away,
  recentActivityMin: r.recent_activity_min,
  status: r.status,
});

const plain = { out: (v: any) => v, in: (v: any) => v };
const uuid = { out: optUuid, in: optBin };
const bool = { out: (v: any) => !!v, in: (v: any) => (v ? 1 : 0) };
const COLUMNS: { [K in keyof Visit]: [string, { out: (v: any) => any; in: (v: any) => any }] } = {
  id: ['id', uuid],
  householdId: ['household_id', uuid],
  createdAt: ['created_at', plain],
  endedAt: ['ended_at', plain],
  state: ['state', plain],
  endReason: ['end_reason', plain],
  phase: ['phase', plain],
  quiet: ['quiet', bool],
  ownerMemberId: ['owner_member_id', uuid],
  priorOwnerMemberId: ['prior_owner_member_id', uuid],
  callMedia: ['call_media', plain],
  callRequestedAt: ['call_requested_at', plain],
  callExclusive: ['call_exclusive', bool],
  callRetries: ['call_retries', plain],
  callConnectingAt: ['call_connecting_at', plain],
  callStartedAt: ['call_started_at', plain],
  callDurationS: ['call_duration_s', plain],
  goingSince: ['going_since', plain],
  ringAgainAt: ['ring_again_at', plain],
  phaseStartedAt: ['phase_started_at', plain],
  deadlineAt: ['deadline_at', plain],
  notice: ['notice', plain],
  version: ['version', plain],
  eventSeq: ['event_seq', plain],
  handledAction: ['handled_action', plain],
  testMemberId: ['test_member_id', uuid],
};

export const toVisit = (r: Row): Visit =>
  Object.fromEntries(Object.entries(COLUMNS).map(([k, [col, c]]) => [k, c.out(r[col])])) as unknown as Visit;

/** Cambios de la visita como pares columna/valor para INSERT o UPDATE. */
export const visitColumns = (patch: Partial<Visit>): [string, unknown][] =>
  Object.entries(patch).map(([k, v]) => {
    const [col, c] = COLUMNS[k as keyof Visit];
    return [col, c.in(v)];
  });

/** Dispositivos que pueden recibir pushes (miembro activo, con token FCM vigente). */
export async function pushDevices(q: Queries): Promise<PushDevice[]> {
  const rows = await q.rows(
    `SELECT d.id, d.member_id, d.fcm_token, m.dnd_until, m.dnd_schedule, m.role
       FROM device d JOIN member m ON m.id = d.member_id
      WHERE d.status = 'active' AND d.fcm_token IS NOT NULL AND m.status = 'active'`,
  );
  return rows.map((r) => ({
    id: binToUuid(r.id),
    memberId: binToUuid(r.member_id),
    fcmToken: r.fcm_token,
    dndUntil: r.dnd_until,
    dndSchedule: r.dnd_schedule === null ? null : fromJson<Schedule>(r.dnd_schedule),
    role: r.role,
  }));
}
