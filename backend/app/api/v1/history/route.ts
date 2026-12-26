import { memberApi } from '../../../../src/http/api.ts';
import { ApiError } from '../../../../src/util.ts';

export const dynamic = 'force-dynamic';
export const GET = memberApi(({ rt, auth, url }) => {
  const limit = Number(url.searchParams.get('limit') ?? 30);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ApiError(422, 'invalid_query', 'limit va de 1 a 100');
  return rt.home.history(auth, limit, url.searchParams.get('cursor'));
});
