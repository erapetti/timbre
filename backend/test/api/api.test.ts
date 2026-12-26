import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { SEED } from '../../src/seed.ts';
import { startServer, type Server } from './server.ts';

let s: Server;
before(async () => { s = await startServer(); });
beforeEach(() => s.reseed());
after(async () => { assert.equal(await s.stop(), 0, 'el servidor tiene que apagarse ordenadamente'); });

const { ana, pedro, lucia, juan } = SEED.members;
const pub = (id: string) => `/api/v1/public/visits/${id}`;
const mem = (id: string) => `/api/v1/member/visits/${id}`;
const fixture = (n: string) => new Blob([readFileSync(new URL(`../fixtures/${n}`, import.meta.url))]);
const expire = async (id: string, token: string) => {
  for (const phase of [1, 2]) for (const m of [ana, pedro, lucia, juan]) {
    await s.call('POST', `${mem(id)}/ack`, { token: m.token, body: { phase, presence: 'away', source: 'gps', will_ring: false, reason: 'away' } });
  }
  assert.equal((await s.call('GET', pub(id), { token })).json.state, 'EXPIRED');
};

describe('página del visitante', () => {
  test('es autocontenida, liviana, sin cookies y con CSP estricta', async () => {
    const r = await s.call('GET', `/t/${SEED.qrToken}`);
    assert.equal(r.status, 200);
    assert.ok(r.buf.length < 60_000);
    assert.ok(!/(src|href)="(https?:)?\/\//.test(r.text));
    assert.match(r.text, /Av\. Italia 1234/);
    assert.equal(r.headers.get('set-cookie'), null);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    const nonce = /nonce-([^']+)'/.exec(r.headers.get('content-security-policy')!)![1]!;
    assert.ok(r.text.includes(`<script nonce="${nonce}">`));
  });

  test('escapa lo que carga el admin', async () => {
    await s.call('PATCH', '/api/v1/household', { token: ana.token, body: { visitor_note: '<script>alert(1)</script>' } });
    assert.ok(!(await s.call('GET', `/t/${SEED.qrToken}`)).text.includes('<script>alert'));
  });

  test('QR inválido, URL corta con límite y rotación', async () => {
    assert.equal((await s.call('GET', '/t/no-existe')).status, 404);
    const ip = { 'x-real-ip': '10.1.1.1' };
    const short = await s.call('GET', `/t/${SEED.qrToken.slice(0, 8)}`, { headers: ip });
    assert.equal(short.status, 302);
    assert.equal(short.headers.get('location'), `/t/${SEED.qrToken}`);
    for (let i = 0; i < 9; i++) assert.equal((await s.call('GET', '/t/AAAAAAAA', { headers: ip })).status, 404);
    assert.equal((await s.call('GET', '/t/AAAAAAAA', { headers: ip })).status, 429);

    const rot = await s.call('POST', '/api/v1/household/rotate-qr', { token: ana.token });
    assert.equal((await s.call('GET', `/t/${SEED.qrToken}`)).status, 404);
    assert.equal((await s.call('POST', `/api/v1/public/${SEED.qrToken}/visits`, { body: {} })).json.error.code, 'invalid_qr');
    assert.equal((await s.call('GET', new URL(rot.json.qr_url).pathname)).status, 200);
  });

  test('sin JavaScript: timbrar redirige a una página que se refresca sola', async () => {
    const r = await s.call('POST', `/t/${SEED.qrToken}`, { raw: new URLSearchParams() });
    assert.equal(r.status, 303);
    const loc = r.headers.get('location')!;
    const id = /\/v\/([^?]+)/.exec(loc)![1]!;
    assert.match((await s.call('GET', loc)).text, /http-equiv="refresh" content="3".*Avisando en la casa/s);
    await s.call('POST', `${mem(id)}/actions`, { token: lucia.token, body: { type: 'message', text: 'Dejalo <ahí>', finish: true } });
    const end = await s.call('GET', loc);
    assert.match(end.text, /Dejalo &#60;ahí&#62;/);
    assert.ok(!end.text.includes('http-equiv'));
    assert.equal((await s.call('GET', loc.replace(/t=.*/, 't=x'))).status, 401);
  });

  test('timbre pausado, privacidad y página de la app', async () => {
    await s.call('PATCH', '/api/v1/household', { token: ana.token, body: { paused: true } });
    assert.match((await s.call('GET', `/t/${SEED.qrToken}`)).text, /desactivado temporalmente/);
    assert.equal((await s.call('POST', `/t/${SEED.qrToken}`)).status, 403);
    assert.match((await s.call('GET', '/privacy')).text, /18\.331/);
    assert.equal((await s.call('GET', '/app')).status, 200);
    assert.equal((await s.call('GET', '/api/v1/app/latest', { token: ana.token })).status, 404);
    assert.equal((await s.call('GET', '/app/..%2Flatest.json')).status, 404);
  });
});

describe('visita de punta a punta', () => {
  test('CU-01 por SSE y WebSocket, sin filtrar nombres al visitante', async () => {
    const [wsAna, wsPedro] = await Promise.all([s.socket(ana.token), s.socket(pedro.token)]);
    const v = await s.ring();
    const sse = await s.sse(`${pub(v.id)}/events?t=${v.token}`);
    assert.match(sse.headers.get('content-type')!, /text\/event-stream/);
    await sse.inbox.next((e) => e.state === 'RINGING_P1');
    await wsAna.inbox.next((e) => e.visit_id === v.id && e.state === 'RINGING_P1');

    const ack = { phase: 1, presence: 'home', source: 'wifi', will_ring: true, reason: 'ringing' };
    await s.call('POST', `${mem(v.id)}/ack`, { token: ana.token, body: ack });
    await s.call('POST', `${mem(v.id)}/ack`, { token: pedro.token, body: ack });
    await wsAna.inbox.next((e) => e.ringing?.length === 2);

    const going = await s.call('POST', `${mem(v.id)}/actions`, { token: pedro.token, body: { type: 'going' } });
    assert.equal(going.json.visit.owner_member.display_name, 'Pedro');
    const stop = await wsAna.inbox.next((e) => e.type === 'stop_ringing');
    assert.equal(stop.owner_member.display_name, 'Pedro');
    await sse.inbox.next((e) => e.state === 'GOING' && e.owner === true);
    const lost = await s.call('POST', `${mem(v.id)}/actions`, { token: ana.token, body: { type: 'going' } });
    assert.equal(lost.status, 409);
    assert.equal(lost.json.error.owner_member.display_name, 'Pedro');

    await s.call('POST', `${mem(v.id)}/actions`, { token: pedro.token, body: { type: 'done' } });
    await sse.inbox.next((e) => e.state === 'ENDED');
    await sse.done; // el servidor cierra el stream al terminar
    assert.ok(!/Pedro|Ana/.test(JSON.stringify(sse.inbox.all)));
    assert.ok(!wsPedro.inbox.all.some((e) => e.type === 'stop_ringing'));

    const last = Math.max(...sse.inbox.all.map((e) => e.seq));
    assert.equal((await s.sse(`${pub(v.id)}/events?t=${v.token}`, { 'last-event-id': String(last) })).status, 204);
    const again = await s.sse(`${pub(v.id)}/events?t=${v.token}`, { 'last-event-id': '1' });
    await again.done;
    assert.deepEqual(again.inbox.all.map((e) => e.state).slice(-2), ['GOING', 'ENDED']);
    wsAna.close(); wsPedro.close();
  });

  test('CU-02: señalización WebRTC en los dos sentidos', async () => {
    const ws = await s.socket(ana.token);
    const v = await s.ring();
    const sse = await s.sse(`${pub(v.id)}/events`, { authorization: `Bearer ${v.token}` });
    await sse.inbox.next((e) => e.type === 'visit_state');
    assert.equal((await s.call('POST', `${pub(v.id)}/actions`, { token: v.token, body: { type: 'request_call', media: 'video' } })).json.state, 'CALL_REQUESTED');
    const acc = await s.call('POST', `${mem(v.id)}/actions`, { token: ana.token, body: { type: 'accept_call', with_video: true } });
    assert.equal(acc.json.ice_servers.length, 2);
    assert.ok((await sse.inbox.next((e) => e.type === 'call_accepted')).ice_servers[1].credential);
    assert.equal((await s.call('POST', `${pub(v.id)}/signal`, { token: v.token, body: { kind: 'offer', data: { sdp: 'OFERTA' } } })).status, 204);
    assert.equal((await ws.inbox.next((e) => e.kind === 'offer')).data.sdp, 'OFERTA');
    ws.send({ type: 'signal', visit_id: v.id, kind: 'answer', data: { sdp: 'RESPUESTA' } });
    assert.equal((await sse.inbox.next((e) => e.kind === 'answer')).data.sdp, 'RESPUESTA');
    ws.send({ type: 'call_connected', visit_id: v.id });
    await sse.inbox.next((e) => e.state === 'IN_CALL');
    ws.send({ type: 'signal', visit_id: v.id, kind: 'bye' });
    await sse.inbox.next((e) => e.kind === 'bye');
    assert.equal((await s.call('GET', pub(v.id), { token: v.token })).json.state, 'ENDED');
    ws.close();
  });

  test('polling con ?after y mensajes recibidos', async () => {
    const v = await s.ring();
    const first = (await s.call('GET', pub(v.id), { token: v.token })).json;
    await s.call('POST', `${mem(v.id)}/actions`, { token: ana.token, body: { type: 'message', text: 'Hola' } });
    const next = (await s.call('GET', `${pub(v.id)}?after=${first.last_seq}`, { token: v.token })).json;
    assert.deepEqual(next.events.map((e: any) => e.text), ['Hola']);
    const fresh = await s.sse(`${pub(v.id)}/events?t=${v.token}`);
    await fresh.inbox.next((e) => e.type === 'message' && e.text === 'Hola');
    fresh.close();
  });

  test('el worker real escala por ventana de ack', async () => {
    await s.db.run('UPDATE household SET ack_window_s = 1');
    const v = await s.ring();
    const sse = await s.sse(`${pub(v.id)}/events?t=${v.token}`);
    await sse.inbox.next((e) => e.state === 'EXPIRED', 6000);
  });
});

describe('WebSocket', () => {
  test('exige token, reenvía desde last_event_id y responde errores', async () => {
    await assert.rejects(s.socket('nada'), /401/);
    const v = await s.ring();
    await s.call('POST', `${mem(v.id)}/actions`, { token: ana.token, body: { type: 'going' } });
    const ws = await s.socket(pedro.token);
    const snap = await ws.inbox.next((e) => e.visit_id === v.id);
    assert.equal(snap.state, 'GOING');
    ws.send({ type: 'subscribe', visit_id: v.id, last_event_id: 0 });
    await ws.inbox.next((e) => e.state === 'RINGING_P1');
    ws.send({ type: 'signal', visit_id: v.id, kind: 'answer', data: {} });
    assert.equal((await ws.inbox.next((e) => e.type === 'error')).code, 'not_owner');
    ws.send('{no es json');
    await ws.inbox.next((e) => e.code === 'invalid_json');
    ws.send({ type: 'ping' });
    await ws.inbox.next((e) => e.type === 'pong');
    assert.equal((await s.call('DELETE', `/api/v1/household/members/${pedro.id}/device`, { token: ana.token })).status, 204);
    assert.equal(await ws.closed, 4401);
    assert.equal((await s.call('GET', '/api/v1/me', { token: pedro.token })).status, 401);
  });
});

describe('mensajes del visitante', () => {
  const send = (id: string, token: string, fields: Record<string, string | Blob>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.append(k, v);
    return s.call('POST', `${pub(id)}/message`, { token, raw: f });
  };

  test('texto y audio: se guardan, se descargan con Range y se borran', async () => {
    const v = await s.ring();
    assert.equal((await send(v.id, v.token, { text: 'antes' })).status, 409);
    await expire(v.id, v.token);
    const ok = await send(v.id, v.token, { text: 'Hola', audio: fixture('voz.m4a') });
    assert.equal(ok.status, 201);
    assert.equal(ok.json.remaining, 2);
    const url = `/api/v1/history/messages/${ok.json.message_id}`;
    const full = await s.call('GET', `${url}/audio`, { token: pedro.token });
    assert.equal(full.headers.get('content-type'), 'audio/mp4');
    assert.deepEqual(full.buf, Buffer.from(await fixture('voz.m4a').arrayBuffer()));
    const part = await s.call('GET', `${url}/audio`, { token: pedro.token, headers: { range: 'bytes=10-19' } });
    assert.equal(part.status, 206);
    assert.deepEqual(part.buf, full.buf.subarray(10, 20));
    assert.deepEqual((await s.call('GET', `${url}/audio`, { token: pedro.token, headers: { range: 'bytes=-5' } })).buf, full.buf.subarray(-5));
    assert.equal((await s.call('GET', `${url}/audio`, { token: pedro.token, headers: { range: 'bytes=9999999-' } })).status, 416);
    assert.equal((await s.call('GET', `${url}/audio`)).status, 401);
    assert.equal((await s.call('DELETE', url, { token: pedro.token })).status, 403);
    assert.equal((await s.call('DELETE', url, { token: ana.token })).status, 204);
    assert.equal((await s.call('GET', `${url}/audio`, { token: pedro.token })).status, 404);

    assert.equal((await s.call('POST', `${pub(v.id)}/actions`, { token: v.token, body: { type: 'leave_message', text: 'dos' } })).status, 201);
    assert.equal((await send(v.id, v.token, { text: 'tres' })).json.remaining, 0);
    assert.equal((await send(v.id, v.token, { text: 'cuatro' })).status, 429);
  });

  test('rechaza lo que no corresponde', async () => {
    const v = await s.ring();
    await expire(v.id, v.token);
    assert.equal((await send(v.id, v.token, {})).status, 422);
    assert.equal((await send(v.id, v.token, { text: 'x'.repeat(281) })).status, 422);
    assert.equal((await send(v.id, v.token, { audio: new Blob(['no es audio'], { type: 'audio/webm' }) })).status, 415);
    assert.equal((await send(v.id, v.token, { audio: new Blob([new Uint8Array(1_600_000)]) })).status, 413);
    await s.db.run('UPDATE household SET voice_message_max_s = 5');
    assert.equal((await send(v.id, v.token, { audio: fixture('larga.webm') })).json.error.code, 'audio_too_long');
    await s.db.run('UPDATE household SET allow_voice_messages = 0');
    assert.equal((await send(v.id, v.token, { audio: fixture('voz.webm') })).json.error.code, 'voice_not_allowed');
  });
});

describe('API de miembros', () => {
  test('sin token 401, sin rol admin 403, cuerpo inválido 422', async () => {
    assert.equal((await s.call('GET', '/api/v1/household')).status, 401);
    const adminOnly: [string, string][] = [
      ['PATCH', '/api/v1/household'], ['POST', '/api/v1/household/rotate-qr'], ['GET', '/api/v1/household/wifi'], ['POST', '/api/v1/household/wifi'],
      ['GET', '/api/v1/household/members'], ['POST', '/api/v1/household/members'], ['PATCH', `/api/v1/household/members/${ana.id}`],
      ['DELETE', `/api/v1/household/members/${ana.id}`], ['DELETE', `/api/v1/household/members/${ana.id}/device`], ['DELETE', `/api/v1/household/invites/${ana.id}`],
    ];
    for (const [m, u] of adminOnly) assert.equal((await s.call(m, u, { token: pedro.token, body: m === 'GET' ? undefined : {} })).status, 403, `${m} ${u}`);
    const bad = await s.call('PATCH', '/api/v1/household', { token: ana.token, body: { ack_window_s: 1, otra: 1 } });
    assert.equal(bad.status, 422);
    assert.ok(bad.json.error.issues.length);
    assert.equal((await s.call('PATCH', '/api/v1/household', { token: ana.token, raw: '{' })).status, 400);
    assert.equal((await s.call('GET', '/api/v1/member/visits/no-uuid', { token: ana.token })).status, 404);
  });

  test('hogar, WiFi y horario silencioso', async () => {
    const quiet_hours = { enabled: true, tz: 'America/Montevideo', ranges: [{ days: [1, 7], start: '22:00', end: '08:00' }] };
    const r = await s.call('PATCH', '/api/v1/household', { token: ana.token, body: { address_line: 'Otra 1', geo_lat: -34.9, quiet_hours, visitor_note: '' } });
    assert.deepEqual([r.json.address_line, r.json.geo_lat, r.json.quiet_hours, r.json.visitor_note], ['Otra 1', -34.9, quiet_hours, null]);
    assert.ok(r.json.qr_url);
    assert.equal((await s.call('GET', '/api/v1/household', { token: pedro.token })).json.qr_url, undefined);
    assert.equal((await s.call('PATCH', '/api/v1/household', { token: ana.token, body: { quiet_hours: { ...quiet_hours, tz: 'Marte/Olimpo' } } })).status, 422);
    const w = await s.call('POST', '/api/v1/household/wifi', { token: ana.token, body: { ssid: 'Repetidor', bssid: 'AA:BB:CC:00:00:01' } });
    assert.equal(w.json.bssid, 'aa:bb:cc:00:00:01');
    assert.equal((await s.call('POST', '/api/v1/household/wifi', { token: ana.token, body: { ssid: 'Repetidor', bssid: 'aa:bb:cc:00:00:01' } })).status, 409);
    assert.equal((await s.call('PATCH', `/api/v1/household/wifi/${w.json.id}`, { token: ana.token, body: { label: 'Fondo' } })).status, 204);
    assert.ok((await s.call('GET', '/api/v1/household/wifi', { token: ana.token })).json.wifi.some((x: any) => x.label === 'Fondo'));
    assert.equal((await s.call('DELETE', `/api/v1/household/wifi/${w.json.id}`, { token: ana.token })).status, 204);
    const audit = (await s.db.rows('SELECT action FROM audit_log ORDER BY id')).map((a) => a.action);
    assert.deepEqual(audit, ['household.update', 'wifi.add', 'wifi.rename', 'wifi.delete']);
  });

  test('CU-07: invitar, vincular, probar el timbre y dar de baja', async () => {
    const inv = await s.call('POST', '/api/v1/household/members', { token: ana.token, body: {} });
    assert.equal(inv.status, 201);
    const joined = await s.call('POST', `/api/v1/invites/${inv.json.code}/accept`, { body: { display_name: 'Eva', device: { fcm_token: 'fcm-eva', model: 'Moto' } } });
    assert.equal(joined.status, 201);
    const token = joined.json.device_token;
    assert.equal(joined.json.member.role, 'member');
    assert.equal((await s.call('PUT', '/api/v1/me/device', { token, body: { app_version: '1.2' } })).status, 200);
    const me = await s.call('PATCH', '/api/v1/me', { token, body: { dnd_until: '2030-01-01T00:00:00-03:00', recent_activity_min: 30 } });
    assert.equal(me.json.dnd_until, '2030-01-01T03:00:00.000Z');
    assert.equal((await s.call('GET', '/api/v1/me', { token })).json.recent_activity_min, 30);
    const probe = await s.call('POST', '/api/v1/me/device/test-ring', { token });
    assert.equal((await s.call('GET', mem(probe.json.visit_id), { token })).json.visit.test, true);
    const list = (await s.call('GET', '/api/v1/household/members', { token: ana.token })).json;
    const eva = list.members.find((m: any) => m.display_name === 'Eva');
    assert.equal(eva.device.app_version, '1.2');
    assert.equal((await s.call('DELETE', `/api/v1/household/members/${eva.id}`, { token: ana.token })).status, 204);
    assert.equal((await s.call('GET', '/api/v1/me', { token })).status, 401);
    assert.equal((await s.call('DELETE', `/api/v1/household/invites/${list.invites[0].id}`, { token: ana.token })).status, 204);
  });

  test('los códigos de invitación tienen límite de intentos por IP', async () => {
    const headers = { 'x-real-ip': '10.2.2.2' };
    const st: number[] = [];
    for (let i = 0; i < 11; i++) st.push((await s.call('POST', '/api/v1/invites/AAAAAAAA/accept', { body: { display_name: 'X' }, headers })).status);
    assert.deepEqual([st[9], st[10]], [404, 429]);
  });

  test('historial paginado, resultados y mensajes escuchados', async () => {
    const all = (await s.call('GET', '/api/v1/history', { token: pedro.token })).json;
    assert.deepEqual(all.visits.map((v: any) => v.result), ['cancelled', 'message', 'missed', 'attended', 'attended']);
    assert.equal(all.unheard_count, 2);
    const ids: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const p: any = (await s.call('GET', `/api/v1/history?limit=2${cursor ? `&cursor=${cursor}` : ''}`, { token: pedro.token })).json;
      ids.push(...p.visits.map((v: any) => v.visit_id));
      cursor = p.next_cursor;
    }
    assert.deepEqual(ids, all.visits.map((v: any) => v.visit_id));
    for (let i = 0; i < 2; i++) assert.equal((await s.call('POST', `/api/v1/history/messages/${SEED.messages.audio}/heard`, { token: pedro.token })).status, 204);
    assert.equal((await s.call('GET', '/api/v1/history', { token: pedro.token })).json.unheard_count, 1);
    assert.equal((await s.call('GET', '/api/v1/history?limit=0', { token: pedro.token })).status, 422);
    assert.equal((await s.call('GET', '/api/v1/history?cursor=xx', { token: pedro.token })).status, 422);
  });
});

describe('límites y superficie expuesta', () => {
  const from = (n: number) => ({ 'x-real-ip': `10.77.0.${n}` });
  test('solo responden las rutas propias', async () => {
    for (const u of ['/', '/_next/image?url=%2Fx.png&w=64&q=75', '/_next/static/chunks/x.js', '/no-existe', '/appx', '//']) {
      const r = await s.call('GET', u);
      assert.deepEqual([r.status, r.text], [404, 'No existe'], u);
    }
  });

  test('un upgrade con una ruta inválida no afecta al servidor', async () => {
    const { connect } = await import('node:net');
    const c = connect(Number(new URL(s.base).port), '127.0.0.1');
    c.write('GET // HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
    await new Promise((r) => c.once('close', r).once('error', () => {}));
    assert.equal((await s.call('GET', '/healthz')).status, 200);
  });

  test('timbrazos por IP; en IPv6 cuenta el prefijo /64', async () => {
    const ring = (ip: string) => s.call('POST', `/t/${SEED.qrToken}x`, { headers: { 'x-real-ip': ip } }).then((r) => r.status);
    const st: number[] = [];
    for (let i = 1; i <= 5; i++) st.push(await ring(`2001:db8:1:1::${i}`));
    assert.deepEqual(st, [404, 404, 404, 404, 429]);
    assert.equal(await ring('2001:db8:1:2::1'), 404);
  });

  test('pedidos por IP a la API pública', async () => {
    const all = await Promise.all(Array.from({ length: 80 }, () => s.call('GET', '/t/x', { headers: from(1) })));
    assert.ok(all.some((r) => r.status === 429));
    assert.equal((await s.call('GET', '/t/x', { headers: from(2) })).status, 404);
  });

  test('alternar pedir llamada y colgar no hace sonar sin límite a la casa', async () => {
    const v = await s.ring();
    const st: number[] = [];
    for (let i = 0; i < 14; i++) st.push((await s.call('POST', `${pub(v.id)}/actions`, { token: v.token, headers: from(3), body: i % 2 ? { type: 'hangup' } : { type: 'request_call', media: 'audio' } })).status);
    assert.equal(st[0], 200);
    assert.equal(st.at(-1), 429);
  });

  test('hasta 5 streams por visita, y se liberan al cerrarse', async () => {
    const v = await s.ring();
    const url = `${pub(v.id)}/events?t=${v.token}`;
    const list = await Promise.all(Array.from({ length: 6 }, () => s.sse(url, from(4))));
    assert.deepEqual(list.map((x) => x.status).sort(), [200, 200, 200, 200, 200, 429]);
    for (const x of list) x.close();
    for (let i = 0; ; i++) {
      const again = await s.sse(url, from(5));
      again.close();
      if (again.status === 200) break;
      assert.ok(i < 20, 'los streams cerrados no se liberaron');
      await new Promise((r) => setTimeout(r, 100));
    }
  });

  test('tope de señales por visita', async () => {
    const v = await s.ring();
    await s.call('POST', `${pub(v.id)}/actions`, { token: v.token, body: { type: 'request_call', media: 'audio' } });
    await s.call('POST', `${mem(v.id)}/actions`, { token: ana.token, body: { type: 'accept_call' } });
    await s.db.run('UPDATE visit SET event_seq = 1000 WHERE state = ?', ['CALL_CONNECTING']);
    assert.equal((await s.call('POST', `${pub(v.id)}/signal`, { token: v.token, body: { kind: 'ice', data: {} } })).json.error.code, 'too_many_signals');
    assert.equal((await s.call('POST', `${pub(v.id)}/signal`, { token: v.token, body: { kind: 'bye' } })).status, 204);
  });

  test('una visita anterior a la rotación no revela el QR nuevo', async () => {
    const r = await s.call('POST', `/t/${SEED.qrToken}`, { headers: from(6) });
    const loc = r.headers.get('location')!;
    const rot = await s.call('POST', '/api/v1/household/rotate-qr', { token: ana.token });
    const token = new URL(rot.json.qr_url).pathname.split('/').pop()!;
    await s.call('POST', `${mem(/\/v\/([^?]+)/.exec(loc)![1]!)}/actions`, { token: ana.token, body: { type: 'message', text: 'x', finish: true } });
    const page = await s.call('GET', loc);
    assert.match(page.text, /Volver al inicio/);
    assert.ok(!page.text.includes(token));
  });
});

test('métricas solo desde la propia máquina; la IP no se puede falsear con el header interno', async () => {
  assert.match((await s.call('GET', '/metrics')).text, /timbre_visits\{state="ENDED"\} 2/);
  assert.equal((await s.call('GET', '/metrics', { headers: { 'x-real-ip': '1.2.3.4' } })).status, 404);
  assert.equal((await s.call('GET', '/metrics', { headers: { 'x-real-ip': '1.2.3.4', 'x-timbre-ip': '127.0.0.1' } })).status, 404);
});

test('los logs son JSON con visit_id y no tienen tokens', async () => {
  const v = await s.ring();
  await new Promise((r) => setTimeout(r, 100));
  const lines = s.output().split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
  assert.ok(lines.some((l) => l.visit_id === v.id));
  assert.ok(!s.output().includes(v.token));
  assert.equal(lines.filter((l) => l.level === 'error').length, 0, JSON.stringify(lines.filter((l) => l.level === 'error')));
});

test('openapi.json documenta exactamente las rutas que existen', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const spec = JSON.parse(readFileSync(path.join(root, 'docs/openapi.json'), 'utf8'));
  const documented = Object.entries(spec.paths).flatMap(([p, ops]) => Object.keys(ops as object).map((m) => `${m.toUpperCase()} ${p}`)).sort();
  const real = readdirSync(path.join(root, 'app'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('route.ts')).flatMap((f) => {
    const src = readFileSync(path.join(root, 'app', f), 'utf8');
    const url = `/${path.dirname(f).replace(/\[(\w+)\]/g, '{$1}')}`;
    return [...src.matchAll(/^export (?:const|async function) (GET|POST|PUT|PATCH|DELETE)\b/gm)].map((m) => `${m[1]} ${url}`);
  }).sort();
  assert.deepEqual(documented, real);
});
