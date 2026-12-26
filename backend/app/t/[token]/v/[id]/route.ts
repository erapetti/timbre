import { page, visitorAuth } from '../../../../../src/http/api.ts';
import { fallbackPage, messagePage } from '../../../../../src/http/pages.ts';
import { getHousehold } from '../../../../../src/store.ts';

export const dynamic = 'force-dynamic';
export const GET = page(async (c) => {
  const visit = await visitorAuth(c);
  const messages = (await c.rt.engine.eventsAfter(visit.id, 0, null)).filter((e) => e.type === 'message');
  return fallbackPage(await getHousehold(c.rt.db), c.params.token!, visit, (messages.at(-1)?.text as string) ?? null);
}, (e) => messagePage(e.status, e.message));
