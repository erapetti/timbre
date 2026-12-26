import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { AppRelease } from '../schemas.ts';
import { ApiError } from '../util.ts';

/** Envía un archivo con soporte de Range (un solo rango). */
export async function sendFile(req: Request, dir: string, name: string, mime: string): Promise<Response> {
  const file = path.join(/* turbopackIgnore: true */ dir, name);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new ApiError(404, 'not_found', 'El archivo no existe');
  const { size } = info;
  const headers: Record<string, string> = { 'content-type': mime, 'accept-ranges': 'bytes', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };
  let start = 0;
  let end = size - 1;
  let status = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '');
  if (m && (m[1] || m[2])) {
    if (m[1]) {
      start = Number(m[1]);
      if (m[2]) end = Math.min(Number(m[2]), end);
    } else start = Math.max(0, size - Number(m[2]));
    if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    status = 206;
    headers['content-range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['content-length'] = String(end - start + 1);
  return new Response(Readable.toWeb(createReadStream(file, { start, end })) as unknown as ReadableStream, { status, headers });
}

/** Última versión publicada: APP_DIR/latest.json, o null si no hay. */
export async function latestRelease(appDir: string) {
  const raw = await readFile(path.join(/* turbopackIgnore: true */ appDir, 'latest.json'), 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  return raw === null ? null : AppRelease.parse(JSON.parse(raw));
}
