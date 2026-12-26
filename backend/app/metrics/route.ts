import { api } from '../../src/http/api.ts';
import { ApiError, sameSecret } from '../../src/util.ts';

export const dynamic = 'force-dynamic';
export const GET = api(async ({ req, rt, ip }) => {
  const { metricsToken } = rt.config;
  const allowed = metricsToken ? sameSecret(req.headers.get('authorization') ?? '', `Bearer ${metricsToken}`) : ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  if (!allowed) throw new ApiError(404, 'not_found', 'No existe');
  const m = rt.engine.metrics;
  const states = await rt.db.rows('SELECT state, COUNT(*) AS n FROM visit GROUP BY state');
  const latency = m.pushLatencyMs.toSorted((a, b) => a - b);
  const quantile = (q: number) => latency[Math.min(latency.length - 1, Math.floor(latency.length * q))] ?? 0;
  const lines = [
    '# TYPE timbre_visits gauge',
    ...states.map((s) => `timbre_visits{state="${s.state}"} ${s.n}`),
    '# HELP timbre_push_latency_ms Desde el inicio de la fase hasta el primer ack del dispositivo',
    '# TYPE timbre_push_latency_ms gauge',
    ...[0.5, 0.95, 0.99].map((q) => `timbre_push_latency_ms{quantile="${q}"} ${quantile(q)}`),
    '# TYPE timbre_push_total counter',
    `timbre_push_total{result="ok"} ${m.pushOk}`,
    `timbre_push_total{result="failed"} ${m.pushFailed}`,
    '# TYPE timbre_calls_total counter',
    `timbre_calls_total{result="connected"} ${m.callsConnected}`,
    `timbre_calls_total{result="ice_failed"} ${m.callsFailed}`,
  ];
  return new Response(`${lines.join('\n')}\n`, { headers: { 'content-type': 'text/plain; version=0.0.4' } });
});
