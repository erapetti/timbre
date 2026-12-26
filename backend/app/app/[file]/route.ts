import { api } from '../../../src/http/api.ts';
import { sendFile } from '../../../src/http/files.ts';
import { ApiError } from '../../../src/util.ts';

export const dynamic = 'force-dynamic';
/** Descarga del APK publicado en APP_DIR. */
export const GET = api(async ({ req, rt, params }) => {
  if (!/^[\w.-]+\.apk$/.test(params.file!)) throw new ApiError(404, 'not_found', 'No existe');
  return sendFile(req, rt.config.appDir, params.file!, 'application/vnd.android.package-archive');
});
