import { api, body, json } from '../../../../../../src/http/api.ts';
import * as S from '../../../../../../src/schemas.ts';
import { getHousehold } from '../../../../../../src/store.ts';
import { ApiError, hashIp, sameSecret } from '../../../../../../src/util.ts';

export const dynamic = 'force-dynamic';
export const POST = api(async ({ req, rt, params, ip }) => {
  const { visit_token } = await body(req, S.CreateVisit);
  if (!sameSecret(params.token!, (await getHousehold(rt.db)).qrToken)) throw new ApiError(404, 'invalid_qr', 'Este código QR ya no es válido');
  const { visit, token, created } = await rt.engine.createVisit({
    ipHash: hashIp(ip, rt.config.hashSecret), userAgent: req.headers.get('user-agent'), visitToken: visit_token,
  });
  return json({ visit_id: visit.id, visit_token: token, state: visit.state }, created ? 201 : 200);
});
