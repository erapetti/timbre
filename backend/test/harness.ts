/** Backend en el mismo proceso, con reloj manual y pushes en memoria, sobre la base timbre_test sembrada. */
process.env.TIMBRE_ENV = 'test';
process.env.TIMBRE_LOG ??= 'off';
import { loadConfig } from '../src/config.ts';
import type { AckInput } from '../src/engine.ts';
import type { VisitEvent } from '../src/machine.ts';
import type { PushMessage, PushResult, PushSender } from '../src/push.ts';
import { createRuntime } from '../src/runtime.ts';
import { resetDatabase, SEED, seed } from '../src/seed.ts';
import { hashIp } from '../src/util.ts';

export type Who = keyof typeof SEED.members;
export const ALL: Who[] = ['ana', 'pedro', 'lucia', 'juan'];

class MemoryPush implements PushSender {
  sent: PushMessage[] = [];
  invalid = new Set<string>();
  async send(m: PushMessage): Promise<PushResult> {
    this.sent.push(m);
    return this.invalid.has(m.token) ? 'invalid_token' : 'ok';
  }
}

export async function harness(env: Record<string, string> = {}) {
  const config = loadConfig({ ...process.env, ...env });
  let now = new Date('2026-12-28T15:00:00Z').getTime(); // lunes, 12:00 en Montevideo
  const push = new MemoryPush();
  const rt = await createRuntime(config, { push, now: () => new Date(now) });
  await resetDatabase(rt.db, config);
  const { engine, worker, db, home } = rt;
  let ipN = 0;

  const h = {
    ...rt, push,
    reset: async () => {
      push.sent = [];
      push.invalid.clear();
      await seed(db, config, new Date(now));
    },
    now: () => now,
    setNow: (iso: string) => { now = new Date(iso).getTime(); },
    /** Avanza el reloj segundo a segundo ejecutando los timers que vencen. */
    advance: async (seconds: number) => {
      for (let i = 0; i < seconds; i++) {
        now += 1000;
        while (await worker.runDueJobs());
        await engine.idle();
      }
    },
    skip: (seconds: number) => { now += seconds * 1000; },
    ring: async (ip = `10.0.0.${++ipN}`) => {
      const r = await engine.createVisit({ ipHash: hashIp(ip, config.hashSecret), userAgent: 'test' });
      await engine.idle();
      return { id: r.visit.id, token: r.token };
    },
    device: (w: Who) => ({ id: SEED.members[w].deviceId, memberId: SEED.members[w].id }),
    ack: async (id: string, w: Who, will: boolean, phase: 1 | 2 = 1, extra: Partial<AckInput> = {}) => {
      await engine.ack(id, h.device(w), { phase, presence: will ? 'home' : 'away', source: 'wifi', will_ring: will, reason: will ? 'ringing' : 'away', ...extra });
      await engine.idle();
    },
    /** Ana y Pedro en casa; Lucía y Juan afuera. */
    ackHome: async (id: string) => {
      for (const w of ALL) await h.ack(id, w, w === 'ana' || w === 'pedro');
    },
    act: async (id: string, w: Who, type: 'going' | 'decline_call' | 'pass' | 'done') => {
      await engine.memberAction(id, h.device(w), { type, memberId: SEED.members[w].id });
      await engine.idle();
    },
    accept: async (id: string, w: Who, withVideo = false) => {
      await engine.memberAction(id, h.device(w), { type: 'accept_call', memberId: SEED.members[w].id, withVideo });
      await engine.idle();
    },
    say: async (id: string, w: Who, m: { text?: string; preset_id?: string; finish?: boolean }) => {
      await engine.memberMessage(id, h.device(w), m);
      await engine.idle();
    },
    visitor: async (id: string, e: VisitEvent) => {
      await engine.apply(id, e, 'visitor');
      await engine.idle();
    },
    get: async (id: string) => (await engine.memberSnapshot(id, SEED.members.ana.id)).view,
    /** Destinatarios de los pushes de un tipo desde la última llamada a clearPush. */
    pushed: (kind: string): Who[] => push.sent.filter((m) => m.data.kind === kind).map((m) => m.token.replace('fcm-', '') as Who).sort(),
    clearPush: () => { push.sent = []; },
    visitorEvents: (id: string) => engine.eventsAfter(id, 0, null),
    memberEvents: (id: string, w: Who) => engine.eventsAfter(id, 0, SEED.members[w].id),
    home,
  };
  return h;
}
export type Harness = Awaited<ReturnType<typeof harness>>;

export const code = (expected: string, status?: number) => (err: unknown) => {
  const e = err as { code?: string; status?: number };
  if (e.code !== expected || (status && e.status !== status)) throw err;
  return true;
};
