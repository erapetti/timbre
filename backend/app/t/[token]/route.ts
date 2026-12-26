import { page, type Call } from '../../../src/http/api.ts';
import { invalidQrPage, messagePage, visitorPage } from '../../../src/http/pages.ts';
import { getHousehold } from '../../../src/store.ts';
import { ApiError, hashIp, ipKey, sameSecret } from '../../../src/util.ts';

export const dynamic = 'force-dynamic';
const onError = (e: ApiError) => (e.status === 404 ? invalidQrPage() : messagePage(e.status, e.message));

async function household({ rt, params }: Call) {
  const home = await getHousehold(rt.db);
  if (!sameSecret(params.token!, home.qrToken)) throw new ApiError(404, 'invalid_qr', 'Este código QR ya no es válido');
  return home;
}

export const GET = page(async (c) => {
  const token = c.params.token!;
  if (token.length === 8) {
    // URL corta impresa en el QR (10.3): alias con límite fuerte contra enumeración.
    if (!c.rt.limits.shortUrl.take(ipKey(c.ip))) throw new ApiError(429, 'rate_limited', 'Esperá un momento antes de volver a intentar');
    const { qrToken } = await getHousehold(c.rt.db);
    if (qrToken.startsWith(token)) return new Response(null, { status: 302, headers: { location: `/t/${qrToken}`, 'cache-control': 'no-store' } });
  }
  return visitorPage(await household(c));
}, onError);

/** Timbrar sin JavaScript. */
export const POST = page(async (c) => {
  const home = await household(c);
  const { visit, token } = await c.rt.engine.createVisit({ ipHash: hashIp(c.ip, c.rt.config.hashSecret), userAgent: c.req.headers.get('user-agent') });
  return new Response(null, { status: 303, headers: { location: `/t/${home.qrToken}/v/${visit.id}?t=${token}`, 'cache-control': 'no-store' } });
}, onError);
