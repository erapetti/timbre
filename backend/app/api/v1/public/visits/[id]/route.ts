import { api, visitorAuth } from '../../../../../../src/http/api.ts';
import { visitorSnapshot } from '../../../../../../src/http/sse.ts';
import { ApiError } from '../../../../../../src/util.ts';

export const dynamic = 'force-dynamic';
/** Polling. Con ?after=<seq> agrega los eventos nuevos, para quien no puede usar SSE. */
export const GET = api(async (c) => {
  const visit = await visitorAuth(c);
  const token = /^Bearer (\S+)$/i.exec(c.req.headers.get('authorization') ?? '')?.[1] ?? c.url.searchParams.get('t')!;
  const after = c.url.searchParams.get('after');
  if (after !== null && !/^\d{1,9}$/.test(after)) throw new ApiError(422, 'invalid_query', 'after tiene que ser un número');
  const events = after === null ? (await visitorSnapshot(c.rt, visit.id, token)).events : await c.rt.engine.eventsAfter(visit.id, Number(after), null);
  return { ...c.rt.engine.visitorView(visit), last_seq: Math.max(visit.eventSeq, events.at(-1)?.seq ?? 0), events };
});
