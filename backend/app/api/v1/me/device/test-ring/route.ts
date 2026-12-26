import { json, memberApi } from '../../../../../../src/http/api.ts';

export const dynamic = 'force-dynamic';
/** "Probar timbre": solo le suena a este dispositivo. */
export const POST = memberApi(async ({ rt, auth }) => json({ visit_id: (await rt.engine.createTestVisit(auth.member.id)).id }, 201));
