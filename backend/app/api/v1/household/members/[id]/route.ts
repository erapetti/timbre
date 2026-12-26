import { adminApi, body } from '../../../../../../src/http/api.ts';
import * as S from '../../../../../../src/schemas.ts';

export const dynamic = 'force-dynamic';
export const PATCH = adminApi(async ({ req, rt, auth, params }) => rt.home.patchMember(auth, params.id!, await body(req, S.PatchMember)));
/** Baja lógica: el historial sigue mostrando quién atendió. */
export const DELETE = adminApi(({ rt, auth, params }) => rt.home.patchMember(auth, params.id!, { status: 'disabled' }));
