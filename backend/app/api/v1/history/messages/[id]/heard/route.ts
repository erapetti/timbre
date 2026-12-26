import { memberApi } from '../../../../../../../src/http/api.ts';

export const dynamic = 'force-dynamic';
export const POST = memberApi(({ rt, auth, params }) => rt.home.markHeard(auth, params.id!));
