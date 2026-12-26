import { memberApi } from '../../../../../../src/http/api.ts';

export const dynamic = 'force-dynamic';
export const GET = memberApi(async ({ rt, auth, params }) => {
  const { view, seq } = await rt.engine.memberSnapshot(params.id!, auth.member.id);
  return { visit: view, last_seq: seq };
});
