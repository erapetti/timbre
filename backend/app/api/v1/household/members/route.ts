import { adminApi, body, json } from '../../../../../src/http/api.ts';
import * as S from '../../../../../src/schemas.ts';

export const dynamic = 'force-dynamic';
export const GET = adminApi(({ rt }) => rt.home.members());
/** Crea una invitación. */
export const POST = adminApi(async ({ req, rt, auth }) => json(await rt.home.createInvite(auth, await body(req, S.CreateInvite)), 201));
