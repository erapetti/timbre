/** Páginas HTML autocontenidas que sirve el backend. */
import { randomBytes } from 'node:crypto';
import { VISITOR_CLIENT } from './visitor-client.ts';
import type { Visit } from '../machine.ts';
import type { Household } from '../store.ts';

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** JSON apto para incrustar en un <script>. */
const inline = (v: unknown): string => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');

const CSS = `*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;font:18px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#f6f7f9;color:#16202c;padding:24px}
main{width:100%;max-width:440px;flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:16px}
h1{font-size:1.7rem;line-height:1.25;margin:0}p{margin:0}.muted{color:#51606f}form{margin:0;width:100%}[hidden]{display:none!important}
button,.btn{font:inherit;min-height:48px;padding:10px 22px;border-radius:24px;border:2px solid #1d5fbf;background:transparent;color:#1d5fbf;cursor:pointer;text-decoration:none}
button:disabled{opacity:.5;cursor:default}button.primary,.btn.primary{background:#1d5fbf;color:#fff}
.bell{width:190px;height:190px;border-radius:50%;padding:0;border:0;background:#1d5fbf;color:#fff}.bell svg{width:88px;height:88px}
.on .bell{animation:r 1s infinite}@keyframes r{25%{transform:rotate(6deg)}75%{transform:rotate(-6deg)}}@media(prefers-reduced-motion:reduce){.on .bell{animation:none}}
.bubble{background:#dbe8fb;color:#16202c;border-radius:16px;padding:12px 18px}textarea{width:100%;font:inherit;padding:12px;border-radius:12px;border:1px solid #6b7a8a;background:transparent;color:inherit}
footer{font-size:1rem;margin-top:24px}a{color:#1d5fbf}
@media(prefers-color-scheme:dark){body{background:#10161d;color:#eef2f6}.muted{color:#a9b6c3}button,.btn{border-color:#7db0ff;color:#7db0ff}button.primary,.btn.primary{background:#7db0ff;color:#0c1420}a{color:#7db0ff}}`;

function html(body: string, opts: { status?: number; title?: string; script?: string; head?: string } = {}): Response {
  const nonce = randomBytes(16).toString('base64');
  const doc = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(opts.title ?? 'Timbre')}</title><link rel="icon" href="data:,">${opts.head ?? ''}<style nonce="${nonce}">${CSS}</style></head><body><main>${body}</main><footer><a href="/privacy">Privacidad</a></footer>${opts.script ? `<script nonce="${nonce}">${opts.script}</script>` : ''}</body></html>`;
  return new Response(doc, {
    status: opts.status ?? 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src data:; connect-src 'self'; media-src 'self' blob:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      'referrer-policy': 'no-referrer',
      'permissions-policy': 'camera=(self), microphone=(self)',
      'x-content-type-options': 'nosniff',
    },
  });
}

const BELL = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22Zm7-6v-5a7 7 0 0 0-5.5-6.84V3.5a1.5 1.5 0 0 0-3 0v.66A7 7 0 0 0 5 11v5l-2 2v1h18v-1l-2-2Z"/></svg>';

const heading = (h: Household): string =>
  `<h1>${esc(h.addressLine)}</h1>${h.displayName ? `<p>${esc(h.displayName)}</p>` : ''}${h.visitorNote ? `<p class="muted">${esc(h.visitorNote)}</p>` : ''}`;

export const messagePage = (status: number, title: string, text = ''): Response =>
  html(`<h1>${esc(title)}</h1>${text ? `<p>${esc(text)}</p>` : ''}`, { status, title });
export const invalidQrPage = (): Response => messagePage(404, 'Este código QR ya no es válido');

export function visitorPage(h: Household): Response {
  if (h.paused) return html(`${heading(h)}<p>El timbre está desactivado temporalmente.</p>`);
  const body = `${heading(h)}
<form id="f" method="POST" action="/t/${h.qrToken}"><button class="bell" id="bell" aria-label="Tocar el timbre">${BELL}</button></form>
<p id="status" role="status" aria-live="polite">Tocá para avisar que llegaste</p>
<p id="bubble" class="bubble" aria-live="polite" hidden></p>
<div id="msg" hidden><label for="text">Podés dejar un mensaje:</label><textarea id="text" maxlength="280" rows="3"></textarea><button class="primary" id="send">Enviar mensaje</button></div>
<button id="again" hidden>Volver a timbrar</button><button id="cancel" hidden>Cancelar</button>`;
  return html(body, { title: h.addressLine, script: `(${VISITOR_CLIENT})(${inline({ qr: h.qrToken })})` });
}

const STATUS: Record<Visit['state'], string> = {
  RINGING_P1: 'Avisando en la casa…', RINGING_P2: 'Avisando en la casa…', GOING: 'Alguien de la casa va para la puerta.',
  CALL_REQUESTED: 'Llamando a la casa…', CALL_CONNECTING: 'Conectando…', IN_CALL: 'Hablando con la casa.',
  ENDED: 'Gracias. La visita terminó.', EXPIRED: 'No pudimos contactar a nadie de la casa.', CANCELLED: 'La visita terminó.',
};

/** Estado de la visita para navegadores sin JavaScript. */
export function fallbackPage(h: Household, v: Visit, message: string | null): Response {
  const final = v.endedAt !== null;
  const text = v.endReason === 'declined_by_member' ? 'En este momento no pueden atenderte.' : STATUS[v.state];
  return html(
    `${heading(h)}<p role="status">${text}</p>${message ? `<p class="bubble">${esc(message)}</p>` : ''}${final ? `<a class="btn primary" href="/t/${h.qrToken}">Volver al inicio</a>` : ''}`,
    { title: h.addressLine, head: final ? '' : '<meta http-equiv="refresh" content="3">' });
}

export const privacyPage = (contact: string): Response => html(
  `<h1>Privacidad</h1><p>Al tocar el timbre guardamos la fecha y el resultado de la visita, un código derivado de tu dirección IP (no la IP), el tipo de navegador y los mensajes de texto o audio que decidas dejar.</p>
<p>Los usamos solo para avisar a la casa, mostrarle el historial de visitas y evitar abusos. Las llamadas no se graban. No usamos cookies ni compartimos los datos con fines comerciales.</p>
<p>Las visitas y los mensajes se borran a los 90 días; el código derivado de la IP, a los 30.</p>
<p>Responsable: ${esc(contact)}. Podés pedir acceso, rectificación o supresión de tus datos según la Ley 18.331 (Uruguay).</p>`, { title: 'Privacidad' });

export const appPage = (r: { version_name: string; url: string; sha256: string } | null): Response => html(
  r ? `<h1>App Timbre ${esc(r.version_name)}</h1><a class="btn primary" href="${esc(r.url)}">Descargar APK</a>
<p class="muted">Para instalarla, Android te va a pedir habilitar «Instalar apps desconocidas» para tu navegador. Aceptalo, volvé atrás y abrí el archivo descargado.</p>
<p class="muted"><small>SHA-256:<br>${r.sha256.replace(/(.{16})/g, '$1<wbr>')}</small></p>`
    : '<h1>App Timbre</h1><p>Todavía no hay una versión publicada.</p>', { title: 'App Timbre' });
