import type { z } from 'zod';
import type { Auth } from '../home.ts';
import type { Runtime } from '../runtime.ts';
import { ApiError, ipKey, log } from '../util.ts';

export function runtime(): Runtime {
  const rt = (globalThis as Record<symbol, unknown>)[Symbol.for('timbre.runtime')];
  if (!rt) throw new Error('El backend se inicia con server.ts, no con "next start"');
  return rt as Runtime;
}

export interface Call { req: Request; url: URL; params: Record<string, string>; rt: Runtime; ip: string }
type Handler = (c: Call) => Promise<Response | object | void>;
type RouteContext = { params: Promise<any> };

// ApiError puede venir del grafo de módulos del servidor o del de Next: no sirve instanceof.
export const asApiError = (err: unknown): ApiError | null =>
  err instanceof Error && typeof (err as ApiError).status === 'number' && typeof (err as ApiError).code === 'string' && 'details' in err ? (err as ApiError) : null;

const NO_STORE = { 'cache-control': 'no-store' };
export const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: NO_STORE });

const context = async (req: Request, ctx: RouteContext): Promise<Call> => {
  const params = (await ctx.params) ?? {}; // Next no los pasa en rutas sin segmentos dinámicos
  if (params.id !== undefined && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(params.id)) throw new ApiError(404, 'not_found', 'No existe');
  const url = new URL(req.url);
  const rt = runtime();
  const ip = req.headers.get('x-timbre-ip') ?? 'unknown';
  if (/^\/(t|api\/v1\/public)\//.test(url.pathname)) {
    const key = ipKey(ip);
    const ring = req.method === 'POST' && (url.pathname.startsWith('/t/') || url.pathname.endsWith('/visits'));
    if (!rt.limits.visitor.take(key) || (ring && !rt.limits.ring.take(key))) throw new ApiError(429, 'rate_limited', 'Esperá un momento antes de volver a tocar');
  }
  return { req, url, params, rt, ip };
};

/** Ruta JSON: traduce errores de negocio, `undefined` a 204 y objetos a 200. */
export const api = (fn: Handler) => async (req: Request, ctx: RouteContext): Promise<Response> => {
  try {
    const r = await fn(await context(req, ctx));
    if (r instanceof Response) return r;
    return r === undefined ? new Response(null, { status: 204, headers: NO_STORE }) : json(r);
  } catch (err) {
    const e = asApiError(err);
    if (e) return json({ error: { code: e.code, message: e.message, ...e.details } }, e.status);
    log('error', 'Error no controlado', { path: new URL(req.url).pathname, err });
    return json({ error: { code: 'internal', message: 'Error interno' } }, 500);
  }
};

/** Ruta HTML: los errores se muestran con `onError`. */
export const page = (fn: Handler, onError: (e: ApiError) => Response) => async (req: Request, ctx: RouteContext): Promise<Response> => {
  try {
    return (await fn(await context(req, ctx))) as Response;
  } catch (err) {
    const e = asApiError(err);
    if (!e) log('error', 'Error no controlado', { path: new URL(req.url).pathname, err });
    return onError(e ?? new ApiError(500, 'internal', 'Hubo un problema. Probá de nuevo en un momento'));
  }
};

const bearer = (req: Request): string | null => /^Bearer (\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1] ?? null;

type MemberCall = Call & { auth: Auth };
export const memberApi = (fn: (c: MemberCall) => Promise<Response | object | void>) =>
  api(async (c) => fn({ ...c, auth: await c.rt.home.authDevice(bearer(c.req)) }));
export const adminApi = (fn: (c: MemberCall) => Promise<Response | object | void>) =>
  memberApi(async (c) => {
    if (c.auth.member.role !== 'admin') throw new ApiError(403, 'admin_only', 'Solo para administradores');
    return fn(c);
  });

/** Autentica al visitante y cuenta el request como señal de que sigue ahí. */
export async function visitorAuth(c: Call) {
  const visit = await c.rt.engine.authVisitor(c.params.id!, bearer(c.req) ?? c.url.searchParams.get('t'));
  await c.rt.engine.touchVisitor(visit.id);
  return visit;
}

/** Lee el cuerpo cortando apenas supera el máximo, aunque no venga Content-Length. */
export async function readBody(req: Request, max: number): Promise<Buffer> {
  const tooLarge = () => new ApiError(413, 'body_too_large', 'El pedido es demasiado grande');
  if (Number(req.headers.get('content-length') ?? 0) > max) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (req.body) {
    for await (const chunk of req.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > max) throw tooLarge();
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks);
}

export async function body<T extends z.ZodType>(req: Request, schema: T): Promise<z.output<T>> {
  const raw = (await readBody(req, 64 * 1024)).toString('utf8');
  let data: unknown;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new ApiError(400, 'invalid_json', 'El cuerpo no es JSON válido');
  }
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new ApiError(422, 'invalid_body', 'Datos inválidos', { issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
  }
  return r.data;
}
