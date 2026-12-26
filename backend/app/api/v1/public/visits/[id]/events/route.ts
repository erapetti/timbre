import { api, visitorAuth } from '../../../../../../../src/http/api.ts';
import { visitorStream } from '../../../../../../../src/http/sse.ts';
import { isFinal } from '../../../../../../../src/machine.ts';

export const dynamic = 'force-dynamic';
export const GET = api(async (c) => {
  const visit = await visitorAuth(c);
  const token = /^Bearer (\S+)$/i.exec(c.req.headers.get('authorization') ?? '')?.[1] ?? c.url.searchParams.get('t')!;
  const header = c.req.headers.get('last-event-id');
  const last = header && /^\d{1,9}$/.test(header) ? Number(header) : null;
  // 204 le indica a EventSource que no vuelva a conectarse.
  if (last !== null && isFinal(visit.state) && !(await c.rt.engine.eventsAfter(visit.id, last, null)).length) {
    return new Response(null, { status: 204 });
  }
  return visitorStream(c.rt, visit.id, token, last, c.req.signal);
});
