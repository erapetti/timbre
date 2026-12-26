import { body, memberApi } from '../../../../../src/http/api.ts';
import * as S from '../../../../../src/schemas.ts';

export const dynamic = 'force-dynamic';
export const PUT = memberApi(async ({ req, rt, auth }) => rt.home.putDevice(auth, await body(req, S.DeviceInfo)));
