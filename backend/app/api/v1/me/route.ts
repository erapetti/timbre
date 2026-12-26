import { body, memberApi } from '../../../../src/http/api.ts';
import * as S from '../../../../src/schemas.ts';

export const dynamic = 'force-dynamic';
export const GET = memberApi(async ({ rt, auth }) => rt.home.profile(auth.member));
export const PATCH = memberApi(async ({ req, rt, auth }) => rt.home.patchMe(auth, await body(req, S.PatchMe)));
