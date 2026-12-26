import { adminApi } from '../../../../../../src/http/api.ts';

export const dynamic = 'force-dynamic';
export const DELETE = adminApi(({ rt, auth, params }) => rt.home.deleteMessage(auth, params.id!));
