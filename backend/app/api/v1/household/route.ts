import { adminApi, body, memberApi } from '../../../../src/http/api.ts';
import * as S from '../../../../src/schemas.ts';

export const dynamic = 'force-dynamic';
export const GET = memberApi(({ rt, auth }) => rt.home.household(auth.member.role === 'admin'));
export const PATCH = adminApi(async ({ req, rt, auth }) => rt.home.patchHousehold(auth, await body(req, S.PatchHousehold)));
