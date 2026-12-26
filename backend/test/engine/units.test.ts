import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import { inspectAudio } from '../../src/audio.ts';
import { loadConfig } from '../../src/config.ts';
import { FcmPush } from '../../src/push.ts';
import { inSchedule } from '../../src/schedule.ts';
import { assertDisposable, SEED } from '../../src/seed.ts';
import { hashIp, iceServers, newInviteCode, RateLimiter } from '../../src/util.ts';
import { code, harness, type Harness } from '../harness.ts';

test('horario silencioso: cruce de medianoche, días y zona horaria', () => {
  const s = { enabled: true, tz: 'America/Montevideo', ranges: [{ days: [7], start: '22:00', end: '08:00' }] };
  assert.equal(inSchedule(s, new Date('2026-12-28T00:59:00Z')), false); // domingo 21:59
  assert.equal(inSchedule(s, new Date('2026-12-28T01:00:00Z')), true); // domingo 22:00
  assert.equal(inSchedule(s, new Date('2026-12-28T10:59:00Z')), true); // lunes 07:59
  assert.equal(inSchedule(s, new Date('2026-12-28T11:00:00Z')), false); // lunes 08:00
  assert.equal(inSchedule(s, new Date('2026-12-29T01:30:00Z')), false); // lunes 22:30
  assert.equal(inSchedule({ ...s, enabled: false }, new Date('2026-12-28T01:00:00Z')), false);
  assert.equal(inSchedule(null, new Date()), false);
  const day = { ...s, ranges: [{ days: [1], start: '13:00', end: '15:00' }] };
  assert.equal(inSchedule(day, new Date('2026-12-28T16:00:00Z')), true);
  assert.equal(inSchedule(day, new Date('2026-12-28T18:00:00Z')), false);
});

describe('audio', () => {
  const f = (n: string) => readFileSync(new URL(`../fixtures/${n}`, import.meta.url));
  test('reconoce formato y duración reales', () => {
    for (const [name, ext, s] of [['voz.webm', 'webm', 2], ['larga.webm', 'webm', 10], ['voz.m4a', 'm4a', 2], ['fragmentada.m4a', 'm4a', 10]] as const) {
      const i = inspectAudio(f(name))!;
      assert.equal(i.ext, ext);
      assert.ok(Math.abs(i.durationS - s) < 0.1, `${name}: ${i.durationS}`);
    }
  });
  test('rechaza otros códecs, basura y archivos truncados', () => {
    assert.equal(inspectAudio(f('vorbis.webm')), null);
    assert.equal(inspectAudio(Buffer.from('<html>no es audio</html>')), null);
    assert.equal(inspectAudio(Buffer.alloc(0)), null);
    assert.equal(inspectAudio(f('voz.webm').subarray(0, 60)), null);
    assert.equal(inspectAudio(f('voz.m4a').subarray(0, 40)), null);
    for (let i = 0; i < 300; i++) { // corrupción aleatoria: nunca tiene que lanzar
      const b = Buffer.from(f(i % 2 ? 'voz.webm' : 'fragmentada.m4a'));
      for (let k = 0; k < 20; k++) b[4 + Math.floor(Math.random() * (b.length - 4))] = Math.floor(Math.random() * 256);
      inspectAudio(b);
    }
  });
});

test('utilidades: IP, código, límites y TURN', () => {
  const eq = (a: string, b: string) => hashIp(a, 's').equals(hashIp(b, 's'));
  assert.ok(eq('::ffff:1.2.3.4', '1.2.3.4'));
  assert.ok(eq('2001:db8:1:2::1', '2001:db8:1:2:ffff::9'));
  assert.ok(!eq('2001:db8:1:2::1', '2001:db8:1:3::1'));
  assert.ok(!eq('1.2.3.4', '1.2.3.5'));
  assert.match(newInviteCode(), /^[2-9A-HJ-NP-Z]{8}$/);
  const r = new RateLimiter(2, 1000);
  assert.deepEqual([r.take('a', 0), r.take('a', 1), r.take('a', 2), r.take('b', 2), r.take('a', 1000)], [true, true, false, true, true]);
  const [, turn] = iceServers({ secret: 'x', host: 'h', ttlS: 600 }, 'v', new Date(0));
  // Vector calculado con: printf 600:v | openssl dgst -sha1 -hmac x -binary | base64
  assert.equal(turn!.username, '600:v');
  assert.equal(turn!.credential, TURN_VECTOR);
});
const TURN_VECTOR = '+Fds2+qZ4YDSSDQqf7FGhFQUMZ8=';

test('producción exige secretos y el seed se niega a correr ahí', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production' }), /PUBLIC_URL.*HASH_SECRET.*TURN_SECRET/);
  const base = loadConfig({});
  assert.throws(() => assertDisposable({ ...base, production: true }), /seed/);
  assert.throws(() => assertDisposable({ ...base, db: { ...base.db, database: 'timbre' } }), /seed/);
  assert.throws(() => loadConfig({ PORT: 'x' }), /PORT/);
});

test('FCM: OAuth, formato del mensaje, reintentos y tokens inválidos', async () => {
  const calls: { url: string; body: string; auth?: string }[] = [];
  const replies: [number, string][] = [];
  const srv = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; }).on('end', () => {
      calls.push({ url: req.url!, body, auth: req.headers.authorization });
      const [status, text] = req.url === '/token' ? [200, '{"access_token":"tok","expires_in":3600}'] as const : replies.shift() ?? [200, '{}'] as const;
      res.writeHead(status, { 'content-type': 'application/json' }).end(text);
    });
  }).listen(0);
  await new Promise((r) => srv.once('listening', r));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const fcm = new FcmPush({ project_id: 'p', client_email: 'e', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, token_uri: `${url}/token` }, url);
  const msg = { token: 't', data: { kind: 'ring' }, high: true, ttlS: 60, collapseKey: 'v' };
  try {
    assert.deepEqual(await Promise.all([fcm.send(msg), fcm.send(msg)]), ['ok', 'ok']);
    assert.equal(calls.filter((c) => c.url === '/token').length, 1);
    const sent = calls.find((c) => c.url === '/v1/projects/p/messages:send')!;
    assert.equal(sent.auth, 'Bearer tok');
    assert.deepEqual(JSON.parse(sent.body).message, { token: 't', data: { kind: 'ring' }, android: { priority: 'HIGH', ttl: '60s', collapse_key: 'v' } });
    replies.push([503, '{}']);
    assert.equal(await fcm.send(msg), 'ok');
    replies.push([404, '{"error":{"details":[{"errorCode":"UNREGISTERED"}]}}']);
    assert.equal(await fcm.send(msg), 'invalid_token');
    replies.push([400, '{"error":{"message":"payload"}}']);
    assert.equal(await fcm.send(msg), 'failed');
  } finally {
    srv.close();
  }
});

describe('hogar y miembros', () => {
  let h: Harness;
  before(async () => { h = await harness(); });
  beforeEach(() => h.reset());
  after(() => h.db.close());

  test('una invitación se puede usar una sola vez, aun en paralelo', async () => {
    const r = await Promise.allSettled([1, 2, 3].map((i) => h.home.acceptInvite(SEED.inviteCode, { display_name: `N${i}`, device: {} })));
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
    for (const x of r) if (x.status === 'rejected') code('invalid_invite', 404)(x.reason);
    h.skip(24 * 3600 + 1);
    await assert.rejects(h.home.acceptInvite(SEED.adminInviteCode, { display_name: 'X', device: {} }), code('invalid_invite'));
  });

  test('S2: vincular un teléfono nuevo desvincula el anterior del mismo miembro', async () => {
    const ana = await h.home.authDevice(SEED.members.ana.token);
    const inv = await h.home.createInvite(ana, { role: 'member', member_id: SEED.members.pedro.id });
    const r = await h.home.acceptInvite(inv.code.toLowerCase(), { device: { fcm_token: 'nuevo' } });
    assert.equal(r.member.id, SEED.members.pedro.id);
    await assert.rejects(h.home.authDevice(SEED.members.pedro.token), code('unauthorized', 401));
    await h.ring();
    assert.equal(h.push.sent.filter((p) => p.token === 'nuevo').length, 1);
    assert.equal(h.push.sent.length, 4);
  });

  test('siempre queda al menos un administrador', async () => {
    const ana = await h.home.authDevice(SEED.members.ana.token);
    await assert.rejects(h.home.patchMember(ana, SEED.members.ana.id, { role: 'member' }), code('last_admin', 409));
    await h.home.patchMember(ana, SEED.members.pedro.id, { role: 'admin' });
    await h.home.patchMember(ana, SEED.members.ana.id, { status: 'disabled' });
    await assert.rejects(h.home.authDevice(SEED.members.ana.token), code('unauthorized'));
  });

  test('el device token rota a los 30 días y el anterior vale hasta que se usa el nuevo', async () => {
    const old = SEED.members.juan.token;
    assert.equal('device_token' in (await h.home.putDevice(await h.home.authDevice(old), {})), false);
    h.skip(30 * 86400);
    const r = await h.home.putDevice(await h.home.authDevice(old), {});
    await h.home.authDevice(old);
    await h.home.authDevice(r.device_token!);
    await assert.rejects(h.home.authDevice(old), code('unauthorized'));
    await h.home.authDevice(r.device_token!);
  });

  test('un dispositivo stale vuelve a estar activo al registrar un token FCM', async () => {
    await h.db.run("UPDATE device SET status = 'stale'");
    await h.home.putDevice(await h.home.authDevice(SEED.members.juan.token), { fcm_token: 'fcm-juan' });
    await h.ring();
    assert.deepEqual(h.pushed('ring'), ['juan']);
  });

  test('bootstrap es idempotente', async () => {
    assert.equal((await h.home.bootstrap('Otra')).created, false);
    assert.equal((await h.home.household(false)).address_line, 'Av. Italia 1234, apto 5');
  });
});
