import { api, body, json, visitorAuth } from '../../../../../../../src/http/api.ts';
import { MAX_MESSAGES } from '../../../../../../../src/engine.ts';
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
  return engine.visitorView(await engine.apply(visit.id, action.type === 'hangup' ? { type: 'hangup', by: 'visitor' } : action, 'visitor'));
});
