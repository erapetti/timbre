import { adminApi } from '../../../../../src/http/api.ts';

export const dynamic = 'force-dynamic';
export const POST = adminApi(({ rt, auth }) => rt.home.rotateQr(auth));
