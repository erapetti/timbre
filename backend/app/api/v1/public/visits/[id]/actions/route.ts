import { api, body, json, visitorAuth } from '../../../../../../../src/http/api.ts';
import { MAX_MESSAGES } from '../../../../../../../src/engine.ts';
import { ApiError } from '../../../../../../../src/util.ts';
import * as S from '../../../../../../../src/schemas.ts';

export const dynamic = 'force-dynamic';
export const POST = api(async (c) => {
  const { engine } = c.rt;
  const visit = await visitorAuth(c);
  const action = await body(c.req, S.VisitorAction);
  if (action.type === 'leave_message') {
    const { seq } = await engine.leaveMessage(visit.id, { text: action.text, audio: null });
    return json({ seq, remaining: MAX_MESSAGES - seq }, 201);
  }
  if (!c.rt.limits.visitActions.take(visit.id)) throw new ApiError(429, 'rate_limited', 'Esperá un momento antes de volver a intentar');
  const next = await engine.apply(visit.id, action.type === 'hangup' ? { type: 'hangup', by: 'visitor' } : action, 'visitor');
  return { ...engine.visitorView(next), seq: next.eventSeq }; // seq: para ordenarla con los eventos del stream
});
