import { adminApi, body } from '../../../../../../src/http/api.ts';
import * as S from '../../../../../../src/schemas.ts';

export const dynamic = 'force-dynamic';
export const PATCH = adminApi(async ({ req, rt, auth, params }) => rt.home.renameWifi(auth, params.id!, (await body(req, S.PatchWifi)).label));
export const DELETE = adminApi(({ rt, auth, params }) => rt.home.deleteWifi(auth, params.id!));
