/** Genera docs/openapi.json a partir de los esquemas que validan la API. */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import * as S from '../src/schemas.ts';

type Auth = 'none' | 'visitor' | 'member' | 'admin';
interface Op { auth: Auth; summary: string; body?: z.ZodType; form?: object; ok?: [number, string]; res?: string; errors?: number[]; query?: Record<string, string> }

const schema = (s: z.ZodType) => {
  const { $schema: _, ...rest } = z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' });
  return rest;
};
const obj = (properties: Record<string, object>, description?: string) => ({ type: 'object', properties, ...(description ? { description } : {}) });
const str = { type: 'string' };
const nstr = { type: ['string', 'null'] };
const int = { type: 'integer' };
const nint = { type: ['integer', 'null'] };
const num = { type: ['number', 'null'] };
const bool = { type: 'boolean' };
const date = { type: 'string', format: 'date-time' };
const ndate = { type: ['string', 'null'], format: 'date-time' };
const uuid = { type: 'string', format: 'uuid' };
const arr = (items: object) => ({ type: 'array', items });
const ref = (n: string) => ({ $ref: `#/components/schemas/${n}` });
const nullable = (o: object) => ({ oneOf: [o, { type: 'null' }] });
const state = { enum: ['RINGING_P1', 'RINGING_P2', 'GOING', 'CALL_REQUESTED', 'CALL_CONNECTING', 'IN_CALL', 'ENDED', 'EXPIRED', 'CANCELLED'] };
const media = { enum: ['audio', 'video', null] };

const visitorVisit = {
  visit_id: uuid, state, owner: bool, notice: { enum: ['going_no_call', 'arriving', 'contacting_owner', 'call_retrying', 'call_failed', null] },
  call_media: media, going_since: ndate, can_leave_message: bool, declined: bool, call_duration_s: nint,
};
const schemas: Record<string, object> = {
  Error: obj({ error: { ...obj({ code: str, message: str, owner_member: ref('MemberRef') }), required: ['code', 'message'] } }),
  MemberRef: obj({ id: uuid, display_name: str }),
  IceServer: obj({ urls: arr(str), username: str, credential: str }),
  Event: { ...obj({ type: { enum: ['visit_state', 'message', 'call_accepted', 'signal', 'stop_ringing', 'ring_again', 'error'] }, visit_id: uuid, seq: int, ts: date }, 'Ver docs/EVENTOS.md'), additionalProperties: true },
  CreatedVisit: obj({ visit_id: uuid, visit_token: str, state }),
  VisitorVisit: obj(visitorVisit),
  VisitorActed: { ...obj({ ...visitorVisit, seq: int }), description: 'seq permite ordenar esta respuesta con los visit_state del stream' },
  VisitorPoll: obj({ ...visitorVisit, last_seq: int, events: arr(ref('Event')) }),
  MemberVisit: obj({
    visit_id: uuid, state, phase: { enum: [1, 2] }, quiet: bool, test: bool, created_at: date, owner: bool, owner_member: nullable(ref('MemberRef')),
    exclusive_member: nullable(ref('MemberRef')), call_media: media, end_reason: nstr, ringing: arr(ref('MemberRef')),
  }),
  MemberVisitResponse: obj({ visit: ref('MemberVisit'), last_seq: int, ice_servers: arr(ref('IceServer')) }, 'last_seq solo en GET; ice_servers solo al aceptar una llamada'),
  MessageSent: obj({ message_id: uuid, seq: int, remaining: int }),
  Wifi: obj({ id: uuid, ssid: str, bssid: nstr, label: nstr }),
  WifiList: obj({ wifi: arr(ref('Wifi')) }),
  Schedule: schema(S.Schedule),
  Household: obj({
    id: uuid, address_line: str, display_name: nstr, visitor_note: nstr, geo_lat: num, geo_lng: num, geo_radius_m: int, phase1_timeout_s: int, ack_window_s: int,
    visit_timeout_s: int, allow_calls: bool, allow_video: bool, allow_voice_messages: bool, voice_message_max_s: int, call_max_s: int, paused: bool,
    quiet_hours: nullable(ref('Schedule')), quick_messages: arr(obj({ id: str, text: str, effect: { enum: ['none', 'going', 'leave_message', 'finish'] } })),
    wifi: arr(ref('Wifi')), qr_url: str, qr_short_url: str,
  }, 'qr_url y qr_short_url solo para administradores'),
  QrUrls: obj({ qr_url: str, qr_short_url: str }),
  Profile: obj({ id: uuid, display_name: str, role: { enum: ['admin', 'member'] }, dnd_until: ndate, dnd_schedule: nullable(ref('Schedule')), notify_when_away: bool, recent_activity_min: int }),
  Invite: obj({ id: uuid, code: str, role: { enum: ['admin', 'member'] }, expires_at: date, url: str }),
  Members: obj({
    members: arr(obj({ id: uuid, display_name: str, role: str, status: { enum: ['active', 'disabled'] }, device: { type: ['object', 'null'] } })),
    invites: arr(obj({ id: uuid, code: str, role: str, member_id: nstr, expires_at: date })),
  }),
  Linked: obj({ device_token: str, member: ref('Profile'), household: ref('Household') }),
  Device: obj({ device_id: uuid, device_token: str }, 'device_token viene solo cuando rota: reemplazar el guardado'),
  TestVisit: obj({ visit_id: uuid }),
  History: obj({
    visits: arr(obj({
      visit_id: uuid, created_at: date, ended_at: ndate, state, result: { enum: ['attended', 'message', 'missed', 'cancelled', 'active'] }, end_reason: nstr, quiet: bool,
      handled_action: { enum: ['going', 'voice', 'video', 'message', null] }, owner_member: nullable(ref('MemberRef')), call_duration_s: nint,
      messages: arr(obj({
        id: uuid, created_at: date, text: nstr, heard: bool, heard_by: arr(uuid),
        audio: nullable(obj({ mime: str, duration_s: { type: 'number' }, size_bytes: int, url: str })),
      })),
    })),
    unheard_count: int, next_cursor: nstr,
  }),
  AppRelease: schema(S.AppRelease),
};

const P = '/api/v1';
const page = (summary: string, errors: number[] = []): Op => ({ auth: 'none', summary, ok: [200, 'text/html'], errors });
const routes: Record<string, Op> = {
  'GET /t/{token}': { ...page('Página del visitante. Con los 8 primeros caracteres del token redirige (302) a la URL completa', [404, 429]) },
  'POST /t/{token}': { ...page('Timbrar sin JavaScript: redirige a la página de estado', [403, 404, 429]), ok: [303, ''] },
  'GET /t/{token}/v/{id}': { ...page('Estado de la visita sin JavaScript', [401, 410]), auth: 'visitor' },
  'GET /privacy': page('Política de privacidad'),
  'GET /app': page('Descarga de la app'),
  'GET /app/{file}': { ...page('APK', [404]), ok: [200, 'application/vnd.android.package-archive'] },
  'GET /healthz': { ...page('Estado del servicio y de la base', [503]), ok: [200, 'application/json'] },
  'GET /metrics': { ...page('Métricas Prometheus. Desde la propia máquina o con METRICS_TOKEN', [404]), ok: [200, 'text/plain'] },
  [`POST ${P}/public/{token}/visits`]: { auth: 'none', summary: 'Timbrar. Devuelve 200 con la misma visita si visit_token corresponde a una activa', body: S.CreateVisit, ok: [201, ''], res: 'CreatedVisit', errors: [403, 404, 422, 429] },
  [`GET ${P}/public/visits/{id}`]: { auth: 'visitor', summary: 'Estado y eventos (polling)', query: { after: 'Devuelve solo los eventos con seq mayor' }, res: 'VisitorPoll', errors: [401, 410] },
  [`GET ${P}/public/visits/{id}/events`]: { auth: 'visitor', summary: 'Eventos por SSE. Acepta Last-Event-ID; 204 si la visita terminó y no hay nada nuevo', ok: [200, 'text/event-stream'], errors: [401, 410] },
  [`POST ${P}/public/visits/{id}/actions`]: { auth: 'visitor', summary: 'Acciones del visitante. leave_message responde 201 con {seq, remaining}', body: S.VisitorAction, res: 'VisitorActed', errors: [401, 403, 409, 410, 422, 429] },
  [`POST ${P}/public/visits/{id}/signal`]: { auth: 'visitor', summary: 'Señalización WebRTC. bye cuelga', body: S.Signal, ok: [204, ''], errors: [401, 409, 410] },
  [`POST ${P}/public/visits/{id}/message`]: { auth: 'visitor', summary: 'Mensaje de texto y/o audio, solo en EXPIRED y hasta 3 por visita', form: obj({ text: { ...str, maxLength: 280 }, audio: { ...str, format: 'binary' } }), ok: [201, ''], res: 'MessageSent', errors: [401, 403, 409, 410, 413, 415, 422, 429] },
  [`POST ${P}/invites/{code}/accept`]: { auth: 'none', summary: 'Vincular un teléfono con un código de invitación', body: S.AcceptInvite, ok: [201, ''], res: 'Linked', errors: [404, 422, 429] },
  [`GET ${P}/household`]: { auth: 'member', summary: 'Datos del hogar', res: 'Household' },
  [`PATCH ${P}/household`]: { auth: 'admin', summary: 'Editar el hogar', body: S.PatchHousehold, res: 'Household', errors: [422] },
  [`POST ${P}/household/rotate-qr`]: { auth: 'admin', summary: 'Rotar el QR: el anterior deja de valer', res: 'QrUrls' },
  [`GET ${P}/household/wifi`]: { auth: 'admin', summary: 'Redes WiFi', res: 'WifiList' },
  [`POST ${P}/household/wifi`]: { auth: 'admin', summary: 'Agregar una red', body: S.AddWifi, ok: [201, ''], res: 'Wifi', errors: [409, 422] },
  [`PATCH ${P}/household/wifi/{id}`]: { auth: 'admin', summary: 'Renombrar una red', body: S.PatchWifi, ok: [204, ''], errors: [404, 422] },
  [`DELETE ${P}/household/wifi/{id}`]: { auth: 'admin', summary: 'Eliminar una red', ok: [204, ''], errors: [404] },
  [`GET ${P}/household/members`]: { auth: 'admin', summary: 'Miembros e invitaciones pendientes', res: 'Members' },
  [`POST ${P}/household/members`]: { auth: 'admin', summary: 'Invitar. Con member_id, vincula un teléfono nuevo a un miembro existente', body: S.CreateInvite, ok: [201, ''], res: 'Invite', errors: [404, 422] },
  [`PATCH ${P}/household/members/{id}`]: { auth: 'admin', summary: 'Cambiar nombre, rol o estado', body: S.PatchMember, ok: [204, ''], errors: [404, 409, 422] },
  [`DELETE ${P}/household/members/{id}`]: { auth: 'admin', summary: 'Dar de baja (baja lógica) y revocar su teléfono', ok: [204, ''], errors: [404, 409] },
  [`DELETE ${P}/household/members/{id}/device`]: { auth: 'admin', summary: 'Revocar el teléfono sin dar de baja al miembro', ok: [204, ''], errors: [404] },
  [`DELETE ${P}/household/invites/{id}`]: { auth: 'admin', summary: 'Anular una invitación', ok: [204, ''], errors: [404] },
  [`GET ${P}/me`]: { auth: 'member', summary: 'Mi perfil', res: 'Profile' },
  [`PATCH ${P}/me`]: { auth: 'member', summary: 'Perfil, No molestar y preferencias', body: S.PatchMe, res: 'Profile', errors: [422] },
  [`PUT ${P}/me/device`]: { auth: 'member', summary: 'Registrar el token FCM y la versión', body: S.DeviceInfo, res: 'Device', errors: [422] },
  [`POST ${P}/me/device/test-ring`]: { auth: 'member', summary: 'Probar timbre: solo suena en este dispositivo', ok: [201, ''], res: 'TestVisit', errors: [409] },
  [`GET ${P}/member/visits/{id}`]: { auth: 'member', summary: 'Estado de una visita', res: 'MemberVisitResponse', errors: [404] },
  [`POST ${P}/member/visits/{id}/ack`]: { auth: 'member', summary: 'Ack de recepción. Si la visita ya terminó, la respuesta lo indica y la app no debe sonar', body: S.Ack, res: 'MemberVisitResponse', errors: [404, 422] },
  [`POST ${P}/member/visits/{id}/actions`]: { auth: 'member', summary: 'Acciones del miembro. 409 already_taken incluye owner_member', body: S.MemberAction, res: 'MemberVisitResponse', errors: [403, 404, 409, 422] },
  [`GET ${P}/history`]: { auth: 'member', summary: 'Historial de 90 días', query: { limit: '1 a 100 (default 30)', cursor: 'next_cursor de la página anterior' }, res: 'History', errors: [422] },
  [`GET ${P}/history/messages/{id}/audio`]: { auth: 'member', summary: 'Audio de un mensaje, con soporte de Range (206/416)', ok: [200, 'audio/webm'], errors: [404, 416] },
  [`POST ${P}/history/messages/{id}/heard`]: { auth: 'member', summary: 'Marcar como escuchado o leído', ok: [204, ''], errors: [404] },
  [`DELETE ${P}/history/messages/{id}`]: { auth: 'admin', summary: 'Borrar un mensaje', ok: [204, ''], errors: [404] },
  [`GET ${P}/app/latest`]: { auth: 'member', summary: 'Última versión del APK', res: 'AppRelease', errors: [404] },
};

const DESCRIPTIONS: Record<number, string> = { 401: 'Sin autorización', 403: 'No permitido', 404: 'No existe', 409: 'Conflicto con el estado actual', 410: 'La visita ya no está disponible', 413: 'Demasiado grande', 415: 'Formato no soportado', 416: 'Rango inválido', 422: 'Datos inválidos', 429: 'Límite superado', 503: 'Servicio no disponible' };
const paths: Record<string, Record<string, object>> = {};
for (const [key, op] of Object.entries(routes)) {
  const [method, url] = key.split(' ') as [string, string];
  const [status, type] = op.ok ?? [200, ''];
  const content = op.res ? { 'application/json': { schema: ref(op.res) } } : type ? { [type]: {} } : undefined;
  const errors = new Set([...(op.auth === 'member' || op.auth === 'admin' ? [401] : []), ...(op.auth === 'admin' ? [403] : []), ...(op.errors ?? [])]);
  (paths[url] ??= {})[method.toLowerCase()] = {
    summary: op.summary,
    ...(op.auth === 'admin' ? { description: 'Solo administradores.' } : {}),
    security: op.auth === 'none' ? [] : op.auth === 'visitor' ? [{ visitToken: [] }, { visitTokenQuery: [] }] : [{ deviceToken: [] }],
    parameters: [
      ...[...url.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: m[1] === 'id' ? uuid : str })),
      ...Object.entries(op.query ?? {}).map(([name, description]) => ({ name, in: 'query', description, schema: str })),
    ],
    ...(op.body ? { requestBody: { required: true, content: { 'application/json': { schema: schema(op.body) } } } } : {}),
    ...(op.form ? { requestBody: { required: true, content: { 'multipart/form-data': { schema: op.form } } } } : {}),
    responses: {
      [status]: { description: 'OK', ...(content ? { content } : {}) },
      ...Object.fromEntries([...errors].map((e) => [e, { description: DESCRIPTIONS[e], ...(url.startsWith(P) ? { content: { 'application/json': { schema: ref('Error') } } } : {}) }])),
    },
  };
}
const bearer = (description: string) => ({ type: 'http', scheme: 'bearer', description });
writeFileSync(path.resolve(import.meta.dirname, '../docs/openapi.json'), `${JSON.stringify({
  openapi: '3.1.0',
  info: { title: 'Timbre Virtual', version: '0.1.0', description: 'API del backend. Los eventos SSE, WebSocket y push están en EVENTOS.md.' },
  paths,
  components: {
    schemas,
    securitySchemes: { deviceToken: bearer('Token del dispositivo del miembro'), visitToken: bearer('visit_token'), visitTokenQuery: { type: 'apiKey', in: 'query', name: 't' } },
  },
}, null, 2)}\n`);
