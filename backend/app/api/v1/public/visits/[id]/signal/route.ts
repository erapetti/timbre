import { api, body, visitorAuth } from '../../../../../../../src/http/api.ts';
import * as S from '../../../../../../../src/schemas.ts';

export const dynamic = 'force-dynamic';
export const POST = api(async (c) => {
  const visit = await visitorAuth(c);
  const { kind, data } = await body(c.req, S.Signal);
  await c.rt.engine.signal(visit.id, 'visitor', kind, data);
});
