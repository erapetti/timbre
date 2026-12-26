import { adminApi, body, json } from '../../../../../src/http/api.ts';
import * as S from '../../../../../src/schemas.ts';

export const dynamic = 'force-dynamic';
export const GET = adminApi(async ({ rt }) => ({ wifi: (await rt.home.household(true)).wifi }));
export const POST = adminApi(async ({ req, rt, auth }) => json(await rt.home.addWifi(auth, await body(req, S.AddWifi)), 201));
