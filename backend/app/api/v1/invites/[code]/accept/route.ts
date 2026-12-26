import { api, body, json } from '../../../../../../src/http/api.ts';
import * as S from '../../../../../../src/schemas.ts';
import { ApiError, ipKey } from '../../../../../../src/util.ts';

export const dynamic = 'force-dynamic';
export const POST = api(async ({ req, rt, params, ip }) => {
  if (!rt.limits.invite.take(ipKey(ip)) || !rt.limits.inviteGlobal.take('all')) throw new ApiError(429, 'rate_limited', 'Demasiados intentos. Probá más tarde');
  return json(await rt.home.acceptInvite(params.code!, await body(req, S.AcceptInvite)), 201);
});
