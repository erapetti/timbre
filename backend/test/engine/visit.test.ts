/** Flujos de las secciones 7.2 y 7.3 y casos de uso de SPECS, contra la base real. */
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { SEED } from '../../src/seed.ts';
import { ALL, code, harness, type Harness } from '../harness.ts';

let h: Harness;
before(async () => { h = await harness(); });
beforeEach(() => h.reset());
after(() => h.db.close());
const audio = { type: 'request_call', media: 'audio' } as const;
const video = { type: 'request_call', media: 'video' } as const;

describe('escalamiento por fases', () => {
  test('timbrar avisa a todos con fase 1 y prioridad alta', async () => {
    const v = await h.ring();
    assert.deepEqual(h.pushed('ring'), [...ALL].sort());
    const p = h.push.sent[0]!;
    assert.equal(p.high, true);
    assert.equal(p.ttlS, 60);
    assert.equal(p.collapseKey, v.id);
    assert.equal(p.data.phase, '1');
    assert.equal(p.data.quiet, 'false');
    assert.equal((await h.get(v.id)).state, 'RINGING_P1');
  });

  test('con alguien en casa espera phase1_timeout_s (25 s) antes de escalar', async () => {
    const v = await h.ring();
    await h.ackHome(v.id);
    await h.advance(24);
    assert.equal((await h.get(v.id)).state, 'RINGING_P1');
    h.clearPush();
    await h.advance(1);
    assert.equal((await h.get(v.id)).state, 'RINGING_P2');
    assert.equal(h.pushed('ring').length, 4);
    assert.equal(h.push.sent[0]!.data.phase, '2');
  });

  test('7.3-e: si todos los ack dicen que no suena, escala de inmediato', async () => {
    const v = await h.ring();
    for (const w of ALL.slice(0, 3)) await h.ack(v.id, w, false);
    assert.equal((await h.get(v.id)).state, 'RINGING_P1');
    await h.ack(v.id, 'juan', false);
    assert.equal((await h.get(v.id)).state, 'RINGING_P2');
  });

  test('sin ningún ack escala al vencer ack_window_s y expira en la ventana siguiente', async () => {
    const v = await h.ring();
    await h.advance(7);
    assert.equal((await h.get(v.id)).state, 'RINGING_P1');
    await h.advance(1);
    assert.equal((await h.get(v.id)).state, 'RINGING_P2');
    await h.advance(8);
    const s = await h.get(v.id);
    assert.equal(s.state, 'EXPIRED');
    assert.equal(s.end_reason, 'nobody_available');
  });

  test('7.3-h: un miembro en casa con No molestar del sistema no retiene la fase 1', async () => {
    const v = await h.ring();
    await h.ack(v.id, 'ana', false, 1, { presence: 'home', reason: 'system_dnd' });
    for (const w of ALL.slice(1)) await h.ack(v.id, w, false);
    assert.equal((await h.get(v.id)).state, 'RINGING_P2');
  });

  test('un ack atrasado de fase 1 no cuenta en fase 2 ni pisa al de fase 2', async () => {
    const v = await h.ring();
    await h.advance(8);
    await h.ack(v.id, 'ana', true, 1);
    assert.deepEqual((await h.get(v.id)).ringing, []);
    await h.ack(v.id, 'pedro', true, 2);
    await h.ack(v.id, 'pedro', false, 1);
    assert.deepEqual((await h.get(v.id)).ringing.map((r) => r.display_name), ['Pedro']);
    await h.advance(10);
    assert.equal((await h.get(v.id)).state, 'RINGING_P2');
  });

  test('CU-04: nadie responde y expira a los 120 s en total', async () => {
    const v = await h.ring();
    await h.ackHome(v.id);
    await h.advance(25);
    for (const w of ALL) await h.ack(v.id, w, true, 2);
    await h.advance(94);
    assert.equal((await h.get(v.id)).state, 'RINGING_P2');
    h.clearPush();
    await h.advance(1);
    const s = await h.get(v.id);
    assert.equal(s.state, 'EXPIRED');
    assert.equal(s.end_reason, 'timeout');
    assert.equal(h.pushed('missed').length, 4);
  });

  test('"Que atienda otro" es invisible para el visitante y escala cuando pasa el último', async () => {
    const v = await h.ring();
    await h.ackHome(v.id);
    const seen = (await h.visitorEvents(v.id)).length;
    await h.act(v.id, 'ana', 'pass');
    assert.equal((await h.get(v.id)).state, 'RINGING_P1');
    assert.deepEqual((await h.get(v.id)).ringing.map((r) => r.display_name), ['Pedro']);
    const states = (await h.visitorEvents(v.id)).slice(seen).map((e) => e.state);
    assert.ok(states.every((s) => s === 'RINGING_P1'));
    await h.act(v.id, 'pedro', 'pass');
    assert.equal((await h.get(v.id)).state, 'RINGING_P2');
    for (const w of ALL) await h.ack(v.id, w, w === 'juan', 2);
    await h.act(v.id, 'juan', 'pass');
    assert.equal((await h.get(v.id)).end_reason, 'nobody_available');
  });

  test('un token FCM inválido marca el dispositivo como stale y no se espera su ack', async () => {
    h.push.invalid = new Set(['fcm-ana', 'fcm-pedro', 'fcm-lucia', 'fcm-juan']);
    const v = await h.ring();
    const s = await h.get(v.id);
    assert.equal(s.end_reason, 'nobody_available');
    assert.equal((await h.db.rows("SELECT id FROM device WHERE status = 'stale'")).length, 4);
  });
});

describe('"Voy"', () => {
  test('CU-01: un miembro se hace cargo, los demás dejan de sonar y luego cierra', async () => {
    const v = await h.ring();
    await h.ackHome(v.id);
    h.clearPush();
    await h.act(v.id, 'pedro', 'going');
    const s = await h.get(v.id);
    assert.equal(s.state, 'GOING');
    assert.equal(s.owner_member?.display_name, 'Pedro');
    assert.deepEqual(h.pushed('stop_ringing'), ['ana', 'juan', 'lucia']);
    assert.equal(h.push.sent[0]!.data.owner_name, 'Pedro');
    assert.ok((await h.memberEvents(v.id, 'ana')).some((e) => e.type === 'stop_ringing'));
    assert.ok(!(await h.memberEvents(v.id, 'pedro')).some((e) => e.type === 'stop_ringing'));
    await assert.rejects(h.act(v.id, 'ana', 'done'), code('not_owner', 403));
    await h.act(v.id, 'pedro', 'done');
    assert.equal((await h.get(v.id)).state, 'ENDED');
  });

  test('7.3-c: con "Voy" simultáneos gana exactamente uno', async () => {
    const v = await h.ring();
    const r = await Promise.allSettled(ALL.map((w) => h.act(v.id, w, 'going')));
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
    const owner = (await h.get(v.id)).owner_member!.display_name;
    for (const x of r) if (x.status === 'rejected') {
      code('already_taken', 409)(x.reason);
      assert.equal(x.reason.details.owner_member.display_name, owner);
    }
  });

  test('repetir "Voy" es idempotente', async () => {
    const v = await h.ring();
    await h.act(v.id, 'ana', 'going');
    await h.act(v.id, 'ana', 'going');
    assert.equal((await h.get(v.id)).state, 'GOING');
  });

  test('7.3-f: a los 5 min en GOING se cierra sola', async () => {
    const v = await h.ring();
    await h.act(v.id, 'ana', 'going');
    await h.advance(299);
    assert.equal((await h.get(v.id)).state, 'GOING');
    await h.advance(1);
    assert.equal((await h.get(v.id)).end_reason, 'going_timeout');
  });

  test('7.3-d: volver a timbrar recién a los 60 s y solo le suena al owner', async () => {
    const v = await h.ring();
    await assert.rejects(h.visitor(v.id, { type: 'ring_again' }), code('invalid_state', 409));
    await h.act(v.id, 'ana', 'going');
    h.skip(59);
    await assert.rejects(h.visitor(v.id, { type: 'ring_again' }), code('too_soon', 409));
    h.skip(1);
    h.clearPush();
    await h.visitor(v.id, { type: 'ring_again' });
    assert.deepEqual(h.pushed('ring_again'), ['ana']);
    assert.equal(h.push.sent.length, 1);
    await assert.rejects(h.visitor(v.id, { type: 'ring_again' }), code('too_soon', 409));
  });
});

describe('llamadas', () => {
  test('CU-02: videollamada completa', async () => {
    const v = await h.ring();
    await h.ackHome(v.id);
    h.clearPush();
    await h.visitor(v.id, video);
    assert.equal((await h.get(v.id)).state, 'CALL_REQUESTED');
    assert.equal(h.pushed('call_request').length, 4);
    assert.equal(h.push.sent[0]!.data.media, 'video');
    await h.accept(v.id, 'ana');
    assert.equal((await h.get(v.id)).state, 'CALL_CONNECTING');
    assert.deepEqual(h.pushed('call_cancelled'), ['juan', 'lucia', 'pedro']);

    const accepted = (await h.visitorEvents(v.id)).find((e) => e.type === 'call_accepted')!;
    const turn = (accepted.ice_servers as any[])[1];
    assert.match(turn.username, new RegExp(`^\\d+:${v.id}$`));
    assert.equal(Number(turn.username.split(':')[0]), Math.floor(h.now() / 1000) + 600);
    assert.equal(accepted.with_video, false);
    assert.ok(!(await h.memberEvents(v.id, 'pedro')).some((e) => e.type === 'call_accepted'));

    await h.engine.signal(v.id, 'visitor', 'offer', { sdp: 'o' });
    await h.engine.signal(v.id, { memberId: SEED.members.ana.id }, 'answer', { sdp: 'a' });
    await assert.rejects(h.engine.signal(v.id, { memberId: SEED.members.pedro.id }, 'ice', {}), code('not_owner'));
    assert.deepEqual((await h.memberEvents(v.id, 'ana')).filter((e) => e.type === 'signal').map((e) => e.kind), ['offer']);
    assert.equal((await h.memberEvents(v.id, 'pedro')).filter((e) => e.type === 'signal').length, 0);

    await h.visitor(v.id, { type: 'call_connected' });
    await h.advance(48);
    await h.engine.signal(v.id, { memberId: SEED.members.ana.id }, 'bye', null);
    const row = await h.db.one("SELECT * FROM visit WHERE state = 'ENDED' AND end_reason = 'member_hangup' AND call_duration_s = 48 AND created_at > ?", [new Date(h.now() - 3600_000)]);
    assert.equal(row!.handled_action, 'video');
    assert.equal((await h.visitorEvents(v.id)).at(-1)!.kind, 'bye');
    const log = JSON.stringify(await h.db.rows('SELECT payload FROM visit_event'));
    assert.ok(!log.includes('sdp'));
  });

  test('criterio 4: con 3 "Atender" a la vez exactamente uno queda en llamada', async () => {
    const v = await h.ring();
    await h.visitor(v.id, audio);
    const r = await Promise.allSettled((['ana', 'pedro', 'lucia'] as const).map((w) => h.accept(v.id, w)));
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
    for (const x of r) if (x.status === 'rejected') code('already_taken', 409)(x.reason);
  });

  test('7.3-a: después de "Voy" la llamada se ofrece 20 s solo al owner', async () => {
    const v = await h.ring();
    await h.ackHome(v.id);
    await h.act(v.id, 'pedro', 'going');
    h.clearPush();
    await h.visitor(v.id, audio);
    assert.deepEqual(h.pushed('call_request'), ['pedro']);
    assert.equal((await h.get(v.id)).exclusive_member?.display_name, 'Pedro');
    assert.equal((await h.visitorEvents(v.id)).at(-1)!.notice, 'contacting_owner');
    await assert.rejects(h.accept(v.id, 'ana'), code('already_taken'));
    await assert.rejects(h.act(v.id, 'ana', 'going'), code('already_taken'));
    await h.advance(19);
    assert.deepEqual(h.pushed('call_request'), ['pedro']);
    await h.advance(1);
    assert.deepEqual(h.pushed('call_request'), ['ana', 'juan', 'lucia', 'pedro']);
    await h.accept(v.id, 'ana');
    assert.equal((await h.get(v.id)).owner_member?.display_name, 'Ana');
  });

  test('CU-05 b: "Ya llego" rechaza la llamada y mantiene GOING', async () => {
    const v = await h.ring();
    await h.act(v.id, 'pedro', 'going');
    await h.visitor(v.id, audio);
    await h.act(v.id, 'pedro', 'decline_call');
    const s = await h.get(v.id);
    assert.equal(s.state, 'GOING');
    assert.equal(s.owner_member?.display_name, 'Pedro');
    assert.equal((await h.visitorEvents(v.id)).at(-1)!.notice, 'arriving');
  });

  test('7.3-b: "Voy" cancela el pedido de llamada y se puede volver a pedir', async () => {
    const v = await h.ring();
    await h.visitor(v.id, audio);
    h.clearPush();
    await h.act(v.id, 'ana', 'going');
    assert.equal(h.pushed('call_cancelled').length, 3);
    assert.equal((await h.visitorEvents(v.id)).at(-1)!.notice, 'going_no_call');
    await h.visitor(v.id, audio);
    assert.equal((await h.get(v.id)).exclusive_member?.display_name, 'Ana');
  });

  test('sin conexión ICE reintenta 2 veces y después vuelve a sonar en fase 2', async () => {
    const v = await h.ring();
    await h.visitor(v.id, audio);
    for (let i = 0; i < 2; i++) {
      await h.accept(v.id, 'ana');
      await h.advance(20);
      const s = await h.get(v.id);
      assert.equal(s.state, 'CALL_REQUESTED');
      assert.equal(s.owner, false);
      assert.equal((await h.visitorEvents(v.id)).at(-1)!.notice, 'call_retrying');
    }
    await h.accept(v.id, 'ana');
    await h.advance(20);
    assert.equal((await h.get(v.id)).state, 'RINGING_P2');
  });

  test('sin conexión ICE vuelve a GOING si había quien dijo "Voy"', async () => {
    const v = await h.ring();
    await h.act(v.id, 'pedro', 'going');
    await h.visitor(v.id, audio);
    for (let i = 0; i < 3; i++) {
      await h.accept(v.id, 'pedro');
      await h.advance(20);
    }
    const s = await h.get(v.id);
    assert.equal(s.state, 'GOING');
    assert.equal(s.owner_member?.display_name, 'Pedro');
  });

  test('en CALL_REQUESTED la fase escala y la visita expira', async () => {
    const v = await h.ring();
    await h.ackHome(v.id);
    await h.advance(10);
    await h.visitor(v.id, audio);
    await h.advance(24);
    assert.equal((await h.get(v.id)).phase, 1);
    h.clearPush();
    await h.advance(1);
    assert.equal((await h.get(v.id)).phase, 2);
    assert.equal(h.pushed('call_request').length, 4);
    await h.ack(v.id, 'juan', true, 2);
    await h.advance(85);
    assert.equal((await h.get(v.id)).end_reason, 'timeout');
  });

  test('la llamada se corta al llegar a la duración máxima', async () => {
    const v = await h.ring();
    await h.visitor(v.id, audio);
    await h.accept(v.id, 'ana');
    await h.engine.apply(v.id, { type: 'call_connected', memberId: SEED.members.ana.id }, 'member');
    await h.advance(300);
    assert.equal((await h.get(v.id)).end_reason, 'max_duration');
  });

  test('conexión perdida y colgar antes de que atiendan', async () => {
    const a = await h.ring();
    await h.visitor(a.id, audio);
    await h.accept(a.id, 'ana');
    await h.visitor(a.id, { type: 'call_connected' });
    await h.engine.signal(a.id, 'visitor', 'bye', { reason: 'connection_lost' });
    assert.equal((await h.get(a.id)).end_reason, 'connection_lost');

    const b = await h.ring();
    await h.visitor(b.id, audio);
    await h.visitor(b.id, { type: 'hangup', by: 'visitor' });
    assert.equal((await h.get(b.id)).state, 'RINGING_P1');
    await h.act(b.id, 'ana', 'going');
    await h.visitor(b.id, audio);
    await h.visitor(b.id, { type: 'hangup', by: 'visitor' });
    assert.equal((await h.get(b.id)).state, 'GOING');
    await assert.rejects(h.visitor(b.id, { type: 'hangup', by: 'visitor' }), code('invalid_state'));
  });

  test('respeta allow_calls y allow_video', async () => {
    const v = await h.ring();
    await h.db.run('UPDATE household SET allow_video = 0');
    await assert.rejects(h.visitor(v.id, video), code('call_not_allowed', 403));
    await h.visitor(v.id, audio);
    await h.db.run('UPDATE household SET allow_calls = 0');
    await h.act(v.id, 'ana', 'going');
    await assert.rejects(h.visitor(v.id, audio), code('call_not_allowed', 403));
  });

  test('7.3-j: otra visita durante una llamada es independiente', async () => {
    const a = await h.ring();
    await h.visitor(a.id, audio);
    await h.accept(a.id, 'ana');
    const b = await h.ring();
    await h.ack(b.id, 'ana', false, 1, { presence: 'home', reason: 'in_call' });
    await h.ack(b.id, 'pedro', true);
    await h.act(b.id, 'pedro', 'going');
    assert.equal((await h.get(a.id)).state, 'CALL_CONNECTING');
    assert.equal((await h.get(b.id)).owner_member?.display_name, 'Pedro');
  });
});

describe('mensajes rápidos (8.4)', () => {
  test('presets: "Ya voy" y "dejame un mensaje"', async () => {
    const a = await h.ring();
    await h.say(a.id, 'ana', { preset_id: 'going' });
    assert.equal((await h.get(a.id)).state, 'GOING');
    const b = await h.ring();
    await h.say(b.id, 'ana', { preset_id: 'leave_message' });
    assert.equal((await h.get(b.id)).end_reason, 'declined_by_member');
    await h.engine.leaveMessage(b.id, { text: 'Hola', audio: null });
    await assert.rejects(h.say(b.id, 'ana', { preset_id: 'nada' }), code('preset_not_found'));
  });

  test('CU-03: texto libre sin cambio de estado y con "Enviar y finalizar"', async () => {
    const v = await h.ring();
    await h.say(v.id, 'lucia', { text: 'Un segundo' });
    assert.equal((await h.get(v.id)).state, 'RINGING_P1');
    await h.say(v.id, 'lucia', { text: 'Dejalo en la portería, gracias', finish: true });
    const s = await h.get(v.id);
    assert.equal(s.state, 'ENDED');
    assert.equal(s.owner_member?.display_name, 'Lucía');
    const ev = await h.visitorEvents(v.id);
    assert.deepEqual(ev.slice(-2).map((e) => e.type), ['message', 'visit_state']);
    await assert.rejects(h.say(v.id, 'ana', { text: 'tarde' }), code('visit_ended'));
  });

  test('quien no es owner no puede cambiar el estado, pero sí mandar texto', async () => {
    const v = await h.ring();
    await h.act(v.id, 'pedro', 'going');
    await assert.rejects(h.say(v.id, 'ana', { preset_id: 'leave_message' }), code('already_taken'));
    await assert.rejects(h.say(v.id, 'ana', { text: 'x', finish: true }), code('already_taken'));
    await h.say(v.id, 'ana', { text: 'Ya sale Pedro' });
    assert.equal((await h.get(v.id)).state, 'GOING');
  });
});

describe('visitante', () => {
  test('cancelar y abandonar terminan la visita', async () => {
    const a = await h.ring();
    h.clearPush();
    await h.visitor(a.id, { type: 'cancel' });
    assert.equal((await h.get(a.id)).state, 'CANCELLED');
    assert.equal(h.pushed('stop_ringing').length, 4);
    await h.visitor(a.id, { type: 'cancel' });

    const b = await h.ring();
    const c = await h.ring();
    h.skip(50);
    await h.engine.touchVisitor(c.id);
    h.skip(11);
    await h.engine.cancelAbandoned();
    assert.equal((await h.get(b.id)).end_reason, 'visitor_gone');
    assert.equal((await h.get(c.id)).state, 'RINGING_P1');
  });

  test('10.3: ningún evento del visitante identifica a un miembro', async () => {
    const v = await h.ring();
    await h.ackHome(v.id);
    await h.act(v.id, 'pedro', 'going');
    await h.visitor(v.id, video);
    await h.accept(v.id, 'pedro');
    await h.visitor(v.id, { type: 'call_connected' });
    await h.engine.signal(v.id, { memberId: SEED.members.pedro.id }, 'bye', null);
    const text = JSON.stringify(await h.visitorEvents(v.id));
    for (const m of Object.values(SEED.members)) for (const s of [m.id, m.deviceId, m.name]) assert.ok(!text.includes(s), s);
  });

  test('el seq es monótono y permite retomar desde Last-Event-ID', async () => {
    const v = await h.ring();
    await h.act(v.id, 'ana', 'going');
    await h.act(v.id, 'ana', 'done');
    const all = await h.visitorEvents(v.id);
    assert.deepEqual(all.map((e) => e.state), ['RINGING_P1', 'GOING', 'ENDED']);
    assert.deepEqual(all.map((e) => e.seq), all.map((e) => e.seq).toSorted((a, b) => a - b));
    assert.deepEqual((await h.engine.eventsAfter(v.id, all[0]!.seq, null)).map((e) => e.state), ['GOING', 'ENDED']);
  });

  test('el token vale hasta 15 min después del final', async () => {
    const v = await h.ring();
    await assert.rejects(h.engine.authVisitor(v.id, 'otro'), code('unauthorized', 401));
    await h.visitor(v.id, { type: 'cancel' });
    h.skip(15 * 60);
    await h.engine.authVisitor(v.id, v.token);
    h.skip(1);
    await assert.rejects(h.engine.authVisitor(v.id, v.token), code('visit_gone', 410));
  });

  test('hasta 3 mensajes, solo en EXPIRED, con un único aviso sonoro', async () => {
    const v = await h.ring();
    await assert.rejects(h.engine.leaveMessage(v.id, { text: 'x', audio: null }), code('invalid_state', 409));
    await h.advance(16);
    await h.db.run('UPDATE member SET dnd_until = ? WHERE id = ?', [new Date(h.now() + 60_000), Buffer.from(SEED.members.ana.id.replaceAll('-', ''), 'hex')]);
    h.clearPush();
    await h.engine.leaveMessage(v.id, { text: null, audio: { key: 'k', mime: 'audio/mp4', durationS: 12.3, size: 1 } });
    await h.engine.idle();
    assert.equal(h.push.sent[0]!.data.body, 'Timbre perdido: mensaje de voz (0:12)');
    assert.equal(h.push.sent[0]!.high, false);
    assert.deepEqual(h.push.sent.filter((p) => p.data.silent === 'true').map((p) => p.token), ['fcm-ana']);
    h.clearPush();
    await h.engine.leaveMessage(v.id, { text: 'dos', audio: null });
    await h.engine.leaveMessage(v.id, { text: 'tres', audio: null });
    await h.engine.idle();
    assert.ok(h.push.sent.every((p) => p.data.silent === 'true'));
    assert.equal(h.push.sent.at(-1)!.data.body, 'Timbre perdido: 3 mensajes');
    await assert.rejects(h.engine.leaveMessage(v.id, { text: 'cuatro', audio: null }), code('too_many_messages', 429));
  });
});

describe('límites y abuso (9.4)', () => {
  test('reutiliza la visita activa si llega su token', async () => {
    const v = await h.ring();
    const r = await h.engine.createVisit({ ipHash: Buffer.alloc(32), userAgent: null, visitToken: v.token });
    assert.equal(r.created, false);
    assert.equal(r.visit.id, v.id);
    await h.visitor(v.id, { type: 'cancel' });
    const n = await h.engine.createVisit({ ipHash: Buffer.alloc(32), userAgent: null, visitToken: v.token });
    assert.equal(n.created, true);
  });

  test('3 visitas activas, incluso si llegan en paralelo', async () => {
    const r = await Promise.allSettled(Array.from({ length: 6 }, () => h.ring()));
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 3);
  });

  test('10 por hora por IP y 20 por hora por hogar', async () => {
    const quick = async (ip: string) => { const v = await h.ring(ip); await h.visitor(v.id, { type: 'cancel' }); };
    for (let i = 0; i < 10; i++) await quick('203.0.113.1');
    await assert.rejects(quick('203.0.113.1'), code('too_many_visits', 429));
    for (let i = 0; i < 10; i++) await quick('203.0.113.2');
    await assert.rejects(quick('203.0.113.3'), code('too_many_visits', 429));
    h.skip(3601);
    await quick('203.0.113.1');
  });

  test('5 visitas expiradas seguidas bloquean la IP 24 h y avisan al admin', async () => {
    for (let i = 0; i < 5; i++) {
      const v = await h.ring('203.0.113.9');
      await h.advance(16);
      assert.equal((await h.get(v.id)).state, 'EXPIRED');
    }
    assert.deepEqual(h.pushed('admin_alert'), ['ana']);
    await assert.rejects(h.ring('203.0.113.9'), code('blocked', 429));
    await h.ring('203.0.113.10');
    h.skip(24 * 3600 + 1);
    await h.engine.cancelAbandoned();
    await h.ring('203.0.113.9');
  });

  test('con el timbre pausado no se puede timbrar', async () => {
    await h.db.run('UPDATE household SET paused = 1');
    await assert.rejects(h.ring(), code('paused', 403));
  });
});

test('CU-04b: la visita queda quiet dentro del horario silencioso', async () => {
  await h.db.run('UPDATE household SET quiet_hours = ?', [JSON.stringify({ enabled: true, tz: 'America/Montevideo', ranges: [{ days: [1], start: '22:00', end: '08:00' }] })]);
  assert.equal((await h.get((await h.ring()).id)).quiet, false);
  h.setNow('2026-12-29T02:30:00Z'); // lunes 23:30 en Montevideo
  const v = await h.ring();
  assert.equal((await h.get(v.id)).quiet, true);
  assert.equal(h.push.sent.at(-1)!.data.quiet, 'true');
  for (const w of ALL) await h.ack(v.id, w, false, 1, { reason: 'quiet_inactive' });
  for (const w of ALL) await h.ack(v.id, w, false, 2, { reason: 'quiet_inactive' });
  assert.equal((await h.get(v.id)).state, 'EXPIRED');
  h.setNow('2026-12-28T15:00:00Z');
});

test('"Probar timbre" solo le suena a ese dispositivo y no aparece en el historial', async () => {
  const v = await h.engine.createTestVisit(SEED.members.juan.id);
  await h.engine.idle();
  assert.deepEqual(h.pushed('ring'), ['juan']);
  await assert.rejects(h.ack(v.id, 'ana', true), code('not_found', 404));
  await assert.rejects(h.engine.createTestVisit(SEED.members.juan.id), code('test_in_progress'));
  assert.equal((await h.memberEvents(v.id, 'ana')).length, 0);
  await h.ack(v.id, 'juan', false);
  await h.ack(v.id, 'juan', true, 2);
  await h.act(v.id, 'juan', 'going');
  await h.act(v.id, 'juan', 'done');
  const auth = await h.home.authDevice(SEED.members.ana.token);
  assert.ok(!(await h.home.history(auth, 50, null)).visits.some((x) => x.visit_id === v.id));
});

describe('worker', () => {
  test('un timer de una versión anterior no tiene efecto', async () => {
    const v = await h.ring();
    await h.act(v.id, 'ana', 'going');
    await h.engine.runTimer(v.id, 'visit_timeout', 1);
    assert.equal((await h.get(v.id)).state, 'GOING');
  });

  test('retoma los jobs que quedaron running al caerse el proceso', async () => {
    const v = await h.ring();
    await h.db.run("UPDATE scheduled_job SET status = 'running' WHERE kind = 'ack_window'");
    await h.advance(9);
    assert.equal((await h.get(v.id)).state, 'RINGING_P1');
    await h.worker.recover();
    await h.advance(1);
    assert.equal((await h.get(v.id)).state, 'RINGING_P2');
  });

  test('dos workers a la vez no ejecutan dos veces el mismo job', async () => {
    await h.ring();
    h.skip(8);
    const n = await Promise.all([h.worker.runDueJobs(), h.worker.runDueJobs(), h.worker.runDueJobs()]);
    assert.equal(n.reduce((a, b) => a + b), 1);
    await h.engine.idle();
  });

  test('un job que falla se reintenta y se abandona al quinto intento', async () => {
    await h.ring();
    const original = h.engine.runTimer;
    h.engine.runTimer = async () => { throw new Error('falla simulada'); };
    try { await h.advance(16); } finally { h.engine.runTimer = original; }
    assert.deepEqual(await h.db.rows("SELECT status, attempts FROM scheduled_job WHERE kind = 'ack_window'").then((r) => r.map((x) => ({ ...x }))), [{ status: 'cancelled', attempts: 5 }]);
  });

  test('retención: borra visitas y audios de más de 90 días y hashes de IP de más de 30', async () => {
    const { existsSync } = await import('node:fs');
    const file = `${h.config.audioDir}/seed/mensaje.webm`;
    const start = h.now();
    h.skip(35 * 86400);
    await h.worker.maintenance();
    assert.equal((await h.db.rows('SELECT id FROM visit WHERE visitor_ip_hash IS NOT NULL')).length, 0);
    assert.equal((await h.db.rows('SELECT id FROM visit')).length, 5);
    assert.ok(existsSync(file));
    h.skip(56 * 86400);
    await h.worker.maintenance();
    assert.equal((await h.db.rows('SELECT id FROM visit')).length, 0);
    assert.equal((await h.db.rows('SELECT id FROM visitor_message')).length, 0);
    assert.ok(!existsSync(file));
    h.setNow(new Date(start).toISOString());
  });
});
