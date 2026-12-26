/** Páginas HTML autocontenidas que sirve el backend. */
import { randomBytes } from 'node:crypto';
import { runtime } from './api.ts';
import type { Visit } from '../machine.ts';
import type { Household } from '../store.ts';

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** JSON apto para incrustar en un <script>. */
const inline = (v: unknown): string => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');

function html(body: string, opts: { status?: number; title?: string; script?: string; head?: string } = {}): Response {
  const nonce = randomBytes(16).toString('base64');
  const doc = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(opts.title ?? 'Timbre')}</title><link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Ccircle cx='12' cy='12' r='12' fill='%23f3b233'/%3E%3C/svg%3E">${opts.head ?? ''}<style nonce="${nonce}">${runtime().web.css}</style></head><body><main>${body}</main><footer><a href="/privacy" data-t="privacy">Privacidad</a></footer>${opts.script ? `<script nonce="${nonce}">${opts.script}</script>` : ''}</body></html>`;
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

const icon = (d: string, id = ''): string => `<svg viewBox="0 0 24 24" aria-hidden="true"${id && ` id="${id}"`}><path d="${d}"/></svg>`;
const BELL = icon('M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22Zm7-6v-5a7 7 0 0 0-5.5-6.84V3.5a1.5 1.5 0 0 0-3 0v.66A7 7 0 0 0 5 11v5l-2 2v1h18v-1l-2-2Z');
const PHONE = 'M6.6 10.8a15 15 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1L6.6 10.8Z';
const HANGUP = 'M12 9c-1.6 0-3.15.25-4.6.72v3.1a1 1 0 0 1-.56.9c-.98.49-1.87 1.12-2.66 1.85a1 1 0 0 1-1.4-.02L.3 13.07a1 1 0 0 1 0-1.4A16.9 16.9 0 0 1 12 7c4.54 0 8.66 1.79 11.7 4.67a1 1 0 0 1 0 1.4l-2.48 2.48a1 1 0 0 1-1.4.02 11.3 11.3 0 0 0-2.67-1.85 1 1 0 0 1-.56-.9v-3.1A15 15 0 0 0 12 9Z';
const VIDEO = 'M17 10.5V7a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3.5l4 4v-11l-4 4Z';
const MIC = 'M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5.3-3a5.3 5.3 0 0 1-10.6 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-1.7Z';
const FLIP = 'M12 5V1L7 6l5 5V7a5 5 0 0 1 4.24 7.65l1.46 1.46A7 7 0 0 0 12 5Zm0 12a5 5 0 0 1-4.24-7.65L6.3 7.89A7 7 0 0 0 12 19v4l5-5-5-5v4Z';
const TRASH = 'M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12ZM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4Z';
const HOUSE = 'M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8h5Z';

const heading = (h: Household): string =>
  `<div class="plate"><div><h1>${esc(h.addressLine)}</h1>${h.displayName ? `<p>${esc(h.displayName)}</p>` : ''}</div></div>${h.visitorNote ? `<p class="soft">${esc(h.visitorNote)}</p>` : ''}`;

export const messagePage = (status: number, title: string, text = ''): Response =>
  html(`<h1>${esc(title)}</h1>${text ? `<p>${esc(text)}</p>` : ''}`, { status, title });
export const invalidQrPage = (): Response => messagePage(404, 'Este código QR ya no es válido');

export function visitorPage(h: Household): Response {
  if (h.paused) return html(`${heading(h)}<h2>El timbre está desactivado temporalmente</h2>`, { title: h.addressLine });
  // Sin JavaScript solo se ve el formulario; el resto lo muestra web/visit.js según el estado (SPECS 6.2).
  const body = `${heading(h)}
<div class="ringing" id="anim" hidden>${BELL}</div>
<h2 id="title" role="status" aria-live="polite" tabindex="-1">Tocá para avisar que llegaste</h2>
<p id="tick" class="soft" hidden></p><p id="sub" hidden></p>
<div id="bubble" aria-live="polite" hidden><p class="soft" data-t="house">La casa dice:</p><p class="bubble" id="said"></p></div>
<p id="note" class="err" role="status" hidden></p>
<form id="home" method="POST" action="/t/${h.qrToken}"><button class="bell" id="bell" aria-label="Tocar el timbre" data-l="bell">${BELL}</button></form>
<section id="calls" hidden><button class="primary wide" id="voice">${icon(PHONE)} <span data-t="voice"></span></button><button class="primary wide" id="video">${icon(VIDEO)} <span data-t="video"></span></button></section>
<section id="denied" hidden><button class="primary wide" id="retryCall" data-t="retry"></button><button class="wide" id="voiceInstead" data-t="voice"></button><button class="wide" id="skip" data-t="skip"></button></section>
<section id="compose" hidden><label for="text" data-t="leave"></label>
<div class="rec" id="rec" hidden><span><span id="dot" class="err" aria-hidden="true">●</span><button class="round" id="play">${icon('M8 5v14l11-7L8 5Z', 'iPlay')}${icon('M6 5h4v14H6V5Zm8 0h4v14h-4V5Z', 'iPause')}</button></span><span><span id="recTime"></span><span class="bar"><i id="level"></i></span></span><button class="round" id="discard" data-l="discard">${icon(TRASH)}</button></div>
<div class="row"><textarea id="text" maxlength="280" rows="2" aria-describedby="count"></textarea><button class="round primary" id="go">${icon(MIC, 'iMic')}${icon('M6 6h12v12H6V6Z', 'iStop')}${icon('M2 21 23 12 2 3v7l15 2-15 2v7Z', 'iSend')}</button></div>
<p id="count" class="soft"></p><p id="live" role="status"></p></section>
<section id="sent" hidden><button class="primary wide" id="another" data-t="another"></button><button class="wide" id="start" data-t="start"></button></section>
<button class="wide" id="again" hidden></button><button class="wide" id="new" data-t="again" hidden></button>
<button class="primary wide" id="retry" data-t="retry" hidden></button><button class="wide" id="cancel" data-t="cancel" hidden></button>
<div id="call" hidden><video id="remote" autoplay playsinline></video><div id="avatar">${icon(HOUSE)}</div>
<div id="info"><h2 id="callStatus" aria-hidden="true"></h2><p id="timer"></p><p id="callNote"></p></div>
<video id="local" autoplay playsinline muted hidden></video>
<div id="ctl"><button class="round" id="mute" data-l="mute">${icon(MIC)}</button><button class="round" id="camera" data-l="camera">${icon(VIDEO)}</button><button class="round" id="flip" data-l="flip">${icon(FLIP)}</button><button class="round stop" id="hangup" data-l="hangup">${icon(HANGUP)}</button></div></div>`;
  const cfg = { qr: h.qrToken, calls: h.allowCalls, video: h.allowVideo, voice: h.allowVoiceMessages, maxS: h.voiceMessageMaxS };
  return html(body, { title: h.addressLine, script: `(${runtime().web.js.trim()})(${inline(cfg)})` });
}

const STATUS: Record<Visit['state'], string> = {
  RINGING_P1: 'Avisando en la casa…', RINGING_P2: 'Avisando en la casa…', GOING: 'Alguien de la casa va para la puerta.',
  CALL_REQUESTED: 'Llamando a la casa…', CALL_CONNECTING: 'Conectando…', IN_CALL: 'Hablando con la casa.',
  ENDED: 'Gracias. La visita terminó.', EXPIRED: 'No pudimos contactar a nadie de la casa.', CANCELLED: 'La visita terminó.',
};

/** Estado de la visita para navegadores sin JavaScript. */
/** `qr` es el token de la URL y no el vigente: si se rotó el QR, el visitante no tiene que enterarse del nuevo. */
export function fallbackPage(h: Household, qr: string, v: Visit, message: string | null): Response {
  const final = v.endedAt !== null;
  const text = v.endReason === 'declined_by_member' ? 'En este momento no pueden atenderte.' : STATUS[v.state];
  return html(
    `${heading(h)}<h2 role="status">${text}</h2>${message ? `<p class="bubble">${esc(message)}</p>` : ''}${final ? `<a class="btn primary" href="/t/${esc(encodeURIComponent(qr))}">Volver al inicio</a>` : ''}`,
    { title: h.addressLine, head: final ? '' : '<meta http-equiv="refresh" content="3">' });
}

export const privacyPage = (contact: string): Response => html(
  `<h1>Privacidad</h1><p>Al tocar el timbre guardamos la fecha y el resultado de la visita, un código derivado de tu dirección IP (no la IP), el tipo de navegador y los mensajes de texto o audio que decidas dejar.</p>
<p>Los usamos solo para avisar a la casa, mostrarle el historial de visitas y evitar abusos. Las llamadas no se graban. No usamos cookies ni compartimos los datos con fines comerciales.</p>
<p>Las visitas y los mensajes se borran a los 90 días; el código derivado de la IP, a los 30.</p>
<p>Responsable: ${esc(contact)}. Podés pedir acceso, rectificación o supresión de tus datos según la Ley 18.331 (Uruguay).</p>`, { title: 'Privacidad' });

export const appPage = (r: { version_name: string; url: string; sha256: string } | null): Response => html(
  r ? `<h1>App Timbre ${esc(r.version_name)}</h1><a class="btn primary" href="${esc(r.url)}">Descargar APK</a>
<p class="soft">Para instalarla, Android te va a pedir habilitar «Instalar apps desconocidas» para tu navegador. Aceptalo, volvé atrás y abrí el archivo descargado.</p>
<p class="soft"><small>SHA-256:<br>${r.sha256.replace(/(.{16})/g, '$1<wbr>')}</small></p>`
    : '<h1>App Timbre</h1><p>Todavía no hay una versión publicada.</p>', { title: 'App Timbre' });
