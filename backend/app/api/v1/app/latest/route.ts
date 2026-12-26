import { memberApi } from '../../../../../src/http/api.ts';
import { latestRelease } from '../../../../../src/http/files.ts';
import { ApiError } from '../../../../../src/util.ts';

export const dynamic = 'force-dynamic';
export const GET = memberApi(async ({ rt }) => {
  const release = await latestRelease(rt.config.appDir);
  if (!release) throw new ApiError(404, 'no_release', 'Todavía no hay una versión publicada');
  return release;
});
