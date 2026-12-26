/** Validación de los cuerpos de la API. También alimenta la especificación OpenAPI. */
import { z } from 'zod';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const timeZone = z.string().max(60).refine((tz) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, 'Zona horaria inválida');
export const Schedule = z.strictObject({
  enabled: z.boolean(),
  tz: timeZone,
  ranges: z.array(z.strictObject({
    days: z.array(z.int().min(1).max(7)).min(1).max(7),
    start: hhmm,
    end: hhmm,
  }).refine((r) => r.start !== r.end, 'La franja no puede empezar y terminar a la misma hora')).max(20),
});

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).transform((s) => s || null).nullable();
const Uuid = z.uuid();
const Media = z.enum(['audio', 'video']);
const notEmpty = (o: object) => Object.keys(o).length > 0;

// ── Visitante ──
export const CreateVisit = z.object({ visit_token: z.string().max(64).nullish() });
export const VisitorAction = z.discriminatedUnion('type', [
  z.object({ type: z.literal('request_call'), media: Media }),
  z.object({ type: z.literal('cancel') }),
  z.object({ type: z.literal('hangup') }),
  z.object({ type: z.literal('ring_again') }),
  z.object({ type: z.literal('call_connected') }),
  z.object({ type: z.literal('leave_message'), text: text(280) }),
]);
export const Signal = z.object({ kind: z.enum(['offer', 'answer', 'ice', 'bye']), data: z.unknown().optional() });

// ── Miembros ──
export const Ack = z.object({
  phase: z.union([z.literal(1), z.literal(2)]),
  presence: z.enum(['home', 'away', 'unknown']),
  source: z.enum(['wifi', 'gps', 'none']),
  will_ring: z.boolean(),
  reason: z.enum(['ringing', 'away', 'app_dnd', 'system_dnd', 'quiet_inactive', 'passed', 'in_call']),
}).refine((a) => a.will_ring === (a.reason === 'ringing'), 'will_ring y reason no son coherentes');

export const MemberAction = z.discriminatedUnion('type', [
  z.object({ type: z.literal('going') }),
  z.object({ type: z.literal('accept_call'), with_video: z.boolean().default(false) }),
  z.object({ type: z.literal('decline_call') }),
  z.object({ type: z.literal('pass') }),
  z.object({ type: z.literal('done') }),
  z.object({ type: z.literal('call_connected') }),
  z.object({
    type: z.literal('message'),
    text: text(140).optional(),
    preset_id: z.string().max(40).optional(),
    finish: z.boolean().optional(),
  }).refine((m) => (m.text === undefined) !== (m.preset_id === undefined), 'Mandar text o preset_id, uno solo')
    .refine((m) => !(m.preset_id && m.finish), 'finish solo se usa con text'),
]);

export const DeviceInfo = z.object({
  fcm_token: z.string().regex(/^[\x21-\x7e]{1,512}$/).nullish(),
  app_version: z.string().max(40).nullish(),
  android_version: z.string().max(40).nullish(),
  model: z.string().max(80).nullish(),
});
export const AcceptInvite = z.object({ display_name: text(60).optional(), device: DeviceInfo.default({}) });

export const PatchHousehold = z.strictObject({
  address_line: text(255),
  display_name: optionalText(120),
  visitor_note: optionalText(200),
  geo_lat: z.number().min(-90).max(90).nullable(),
  geo_lng: z.number().min(-180).max(180).nullable(),
  geo_radius_m: z.int().min(20).max(2000),
  phase1_timeout_s: z.int().min(5).max(120),
  ack_window_s: z.int().min(3).max(60),
  visit_timeout_s: z.int().min(30).max(600),
  allow_calls: z.boolean(),
  allow_video: z.boolean(),
  allow_voice_messages: z.boolean(),
  voice_message_max_s: z.int().min(5).max(120),
  paused: z.boolean(),
  quiet_hours: Schedule.nullable(),
  quick_messages: z.array(z.strictObject({
    id: z.string().regex(/^[\w-]{1,40}$/),
    text: text(140),
    effect: z.enum(['none', 'going', 'leave_message', 'finish']),
  })).max(20).refine((l) => new Set(l.map((m) => m.id)).size === l.length, 'Hay ids repetidos'),
}).partial().refine(notEmpty, 'No hay nada para cambiar');

export const AddWifi = z.object({
  ssid: z.string().min(1).max(64),
  bssid: z.string().regex(/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i).transform((s) => s.toLowerCase()).nullish(),
  label: optionalText(60).optional(),
});
export const PatchWifi = z.object({ label: optionalText(60) });

export const CreateInvite = z.object({
  role: z.enum(['admin', 'member']).default('member'),
  /** Para vincular un teléfono nuevo a un miembro que ya existe. */
  member_id: Uuid.nullish(),
});
export const PatchMember = z.strictObject({
  display_name: text(60),
  role: z.enum(['admin', 'member']),
  status: z.enum(['active', 'disabled']),
}).partial().refine(notEmpty, 'No hay nada para cambiar');

export const PatchMe = z.strictObject({
  display_name: text(60),
  dnd_until: z.iso.datetime({ offset: true }).transform((s) => new Date(s)).nullable(),
  dnd_schedule: Schedule.nullable(),
  notify_when_away: z.boolean(),
  recent_activity_min: z.int().min(1).max(120),
}).partial().refine(notEmpty, 'No hay nada para cambiar');

export const AppRelease = z.object({
  version_code: z.int().positive(),
  version_name: z.string(),
  url: z.url(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
  min_supported_version_code: z.int().positive(),
  changelog: z.string().default(''),
});

/** Mensajes que manda la app por /ws/member. */
export const WsClientMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('subscribe'), visit_id: Uuid, last_event_id: z.int().min(0) }),
  z.object({ type: z.literal('signal'), visit_id: Uuid, kind: Signal.shape.kind, data: z.unknown().optional() }),
  z.object({ type: z.literal('call_connected'), visit_id: Uuid }),
  z.object({ type: z.literal('ping') }),
]);
