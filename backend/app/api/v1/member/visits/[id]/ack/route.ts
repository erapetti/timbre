import { body, memberApi } from '../../../../../../../src/http/api.ts';
import * as S from '../../../../../../../src/schemas.ts';

export const dynamic = 'force-dynamic';
/** La respuesta trae el estado actual: si la visita ya se resolvió, la app no debe sonar. */
export const POST = memberApi(async ({ req, rt, auth, params }) => {
  await rt.engine.ack(params.id!, { id: auth.deviceId, memberId: auth.member.id }, await body(req, S.Ack));
  return { visit: (await rt.engine.memberSnapshot(params.id!, auth.member.id)).view };
});
