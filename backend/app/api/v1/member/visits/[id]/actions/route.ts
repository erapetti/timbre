import { body, memberApi } from '../../../../../../../src/http/api.ts';
import * as S from '../../../../../../../src/schemas.ts';
import { iceServers } from '../../../../../../../src/util.ts';

export const dynamic = 'force-dynamic';
export const POST = memberApi(async ({ req, rt, auth, params }) => {
  const { engine, config } = rt;
  const id = params.id!;
  const memberId = auth.member.id;
  const device = { id: auth.deviceId, memberId };
  const a = await body(req, S.MemberAction);
  if (a.type === 'message') await engine.memberMessage(id, device, a);
  else if (a.type === 'accept_call') await engine.memberAction(id, device, { type: a.type, memberId, withVideo: a.with_video });
  else if (a.type === 'call_connected') await engine.apply(id, { type: a.type, memberId }, `member:${memberId}`);
  else await engine.memberAction(id, device, { type: a.type, memberId });
  return {
    visit: (await engine.memberSnapshot(id, memberId)).view,
    ...(a.type === 'accept_call' ? { ice_servers: iceServers(config.turn, id, engine.now()) } : {}),
  };
});
