import { expect, test as base, type Page } from '@playwright/test';
import { parse } from 'acorn';
import { SEED } from '../../src/seed.ts';
import { startServer, type Server } from '../api/server.ts';
import { ack, act, nobody, peer } from './member.ts';

let s: Server;
let ip = 0;
/** Cada test es un visitante con su propia IP, y falla si la página tira un error o viola su CSP. */
const test = base.extend<{ errors: string[] }>({
  errors: [async ({ page, context }, use) => {
    await context.setExtraHTTPHeaders({ 'x-real-ip': `10.20.0.${++ip}` });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (/Content Security Policy|Permissions policy/i.test(m.text())) errors.push(m.text()); });
    await use(errors);
    expect(errors).toEqual([]);
  }, { auto: true }],
});
test.beforeAll(async () => { s = await startServer(); });
test.beforeEach(() => s.reseed());
test.afterAll(() => s.stop());

const url = `/t/${SEED.qrToken}`;
const open = (page: Page) => page.goto(s.base + url);
const title = (page: Page) => page.locator('#title');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const stored = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('timbre') ?? 'null'));
async function ring(page: Page): Promise<string> {
  await open(page);
  await button(page, 'Tocar el timbre').click();
  await expect(title(page)).toHaveText('Avisando en la casa…');
  await expect.poll(() => stored(page)).not.toBeNull();
  return (await stored(page)).id;
}
const state = async (id: string) => (await s.call('GET', `/api/v1/member/visits/${id}`, { token: SEED.members.ana.token })).json.visit.state;

test.describe('página', () => {
  test('autocontenida, sin cookies, ES2017 y con el botón accesible', async ({ page, context }) => {
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    const res = await open(page);
    expect(requests.filter((r) => !r.startsWith('data:'))).toEqual([s.base + url]);
    const html = await res!.text();
    expect(Buffer.byteLength(html)).toBeLessThan(60_000);
    parse(/<script[^>]*>([\s\S]*)<\/script>/.exec(html)![1]!, { ecmaVersion: 2017 });
    const box = (await button(page, 'Tocar el timbre').boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(160);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Av. Italia 1234, apto 5');
    await expect(title(page)).toHaveText('');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await button(page, 'Tocar el timbre').click();
    await expect(title(page)).toHaveText('Avisando en la casa…');
    expect(await context.cookies()).toEqual([]);
    expect(requests.every((r) => r.startsWith(s.base) || r.startsWith('data:'))).toBe(true);
  });

  test('va en español aunque el navegador esté en otro idioma', async ({ browser }) => {
    const page = await browser.newPage({ locale: 'en-US', extraHTTPHeaders: { 'x-real-ip': '10.21.0.1' } });
    await open(page);
    await button(page, 'Tocar el timbre').click();
    await expect(title(page)).toHaveText('Avisando en la casa…');
    expect(await page.locator('html').getAttribute('lang')).toBe('es');
    // Ningún texto quedó vacío.
    expect(await page.$$eval('[data-t]', (l) => l.filter((e) => !e.textContent || e.textContent === 'undefined').length)).toBe(0);
    await page.close();
  });

  test('timbra sin JavaScript', async ({ browser }) => {
    const page = await browser.newPage({ javaScriptEnabled: false, extraHTTPHeaders: { 'x-real-ip': '10.21.0.2' } });
    await open(page);
    await button(page, 'Tocar el timbre').click();
    await expect(page.getByRole('status')).toHaveText('Avisando en la casa…');
    await act(s, /\/v\/([^?]+)/.exec(page.url())![1]!, 'pedro', { type: 'going' });
    await expect(page.getByRole('status')).toHaveText('Alguien de la casa va para la puerta.'); // por el meta refresh
    await page.close();
  });

  test('funciona con sessionStorage bloqueado', async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('bloqueado', 'SecurityError'); } }));
    await open(page);
    await button(page, 'Tocar el timbre').click();
    await expect(button(page, 'Llamada de voz')).toBeVisible();
  });
});

test.describe('timbre', () => {
  test('CU-01: avisan que van, se puede volver a timbrar a los 60 s y termina', async ({ page }) => {
    const id = await ring(page);
    await ack(s, id, 'pedro', true);
    await act(s, id, 'pedro', { type: 'message', preset_id: 'going' });
    await expect(title(page)).toHaveText('Alguien de la casa va para la puerta');
    await expect(page.locator('#said')).toHaveText('Ya voy, esperá un momento');
    await expect(page.locator('#tick')).toHaveText(/Avisó hace 0:0\d/);
    await expect(page.locator('#again')).toBeDisabled();
    await expect(page.locator('#again')).toHaveText(/Volver a timbrar \((1:00|0:5\d)\)/);
    await expect(page.locator('body')).not.toContainText('Pedro');
    await act(s, id, 'pedro', { type: 'done' });
    await expect(title(page)).toHaveText('Gracias. La visita terminó.');
    await expect(button(page, 'Tocar el timbre')).toBeVisible({ timeout: 13_000 }); // vuelve sola al inicio
    expect(await stored(page)).toBeNull();
  });

  test('volver a timbrar le avisa a quien está yendo', async ({ page }) => {
    const id = await ring(page);
    await act(s, id, 'pedro', { type: 'going' });
    await s.db.run('UPDATE visit SET going_since = going_since - INTERVAL 61 SECOND');
    await page.reload();
    await button(page, 'Volver a timbrar').click();
    await expect(page.locator('#note')).toHaveText('Volvimos a avisar');
    await expect(page.locator('#again')).toBeDisabled();
  });

  test('CU-03: mensaje que finaliza la visita', async ({ page }) => {
    const id = await ring(page);
    await act(s, id, 'lucia', { type: 'message', text: 'Dejalo en la <b>portería</b>, gracias', finish: true });
    await expect(title(page)).toHaveText('Gracias. La visita terminó.');
    await expect(page.locator('#said')).toHaveText('Dejalo en la <b>portería</b>, gracias');
  });

  test('cancelar y volver a timbrar', async ({ page }) => {
    const id = await ring(page);
    await button(page, 'Cancelar').click();
    await expect(title(page)).toHaveText('Cancelaste la visita.');
    await button(page, 'Volver a timbrar').click();
    await expect(title(page)).toHaveText('Avisando en la casa…');
    await expect.poll(async () => (await stored(page))?.id).not.toBe(id);
  });

  test('recargar recupera la visita y no crea otra', async ({ page }) => {
    const id = await ring(page);
    await act(s, id, 'ana', { type: 'message', text: 'Un minuto' });
    await page.reload();
    await expect(title(page)).toHaveText('Avisando en la casa…');
    await expect(page.locator('#said')).toHaveText('Un minuto');
    expect((await stored(page)).id).toBe(id);
  });

  test('una visita vieja guardada vuelve al inicio', async ({ page }) => {
    await ring(page);
    await s.db.run("UPDATE visit SET state = 'ENDED', ended_at = created_at - INTERVAL 1 HOUR WHERE state = 'RINGING_P1'");
    await page.reload();
    await expect(button(page, 'Tocar el timbre')).toBeVisible();
  });

  test('sin EventSource sigue por polling', async ({ page }) => {
    await page.addInitScript(() => { delete (window as any).EventSource; });
    const id = await ring(page);
    await act(s, id, 'pedro', { type: 'going' });
    await expect(title(page)).toHaveText('Alguien de la casa va para la puerta');
  });

  test('si se corta la conexión lo dice y después se pone al día', async ({ page, context }) => {
    await open(page);
    await context.setOffline(true);
    await button(page, 'Tocar el timbre').click();
    await expect(title(page)).toHaveText(/No pudimos conectarnos/);
    await context.setOffline(false);
    await button(page, 'Reintentar').click();
    await expect(title(page)).toHaveText('Avisando en la casa…');
    await expect.poll(() => stored(page)).not.toBeNull();
    const { id } = await stored(page);
    await context.setOffline(true);
    await page.evaluate(() => dispatchEvent(new Event('online'))); // un pedido que falla
    await expect(page.locator('#note')).toHaveText('Sin conexión. Reintentando…');
    await act(s, id, 'pedro', { type: 'going' });
    await context.setOffline(false);
    await expect(title(page)).toHaveText('Alguien de la casa va para la puerta');
    await expect(page.locator('#note')).toBeHidden();
  });

  test('límite de timbrazos por IP, y QR rotado', async ({ page }) => {
    for (let i = 0; i < 4; i++) {
      await ring(page);
      await button(page, 'Cancelar').click();
      await expect(title(page)).toHaveText('Cancelaste la visita.');
    }
    await button(page, 'Volver a timbrar').click();
    await expect(title(page)).toHaveText('Esperá un momento antes de volver a tocar');
    await s.call('POST', '/api/v1/household/rotate-qr', { token: SEED.members.ana.token });
    expect((await open(page))!.status()).toBe(404);
    await expect(page.getByRole('heading')).toHaveText('Este código QR ya no es válido');
  });
});

test.describe('llamadas', () => {
  /** Se decodifica imagen de verdad en ese <video>. */
  const playing = (page: Page, id: string) => expect.poll(() => page.locator(id).evaluate((v: HTMLVideoElement) => v.videoWidth > 0 && v.currentTime > 0)).toBe(true);
  const noCapture = (page: Page) => expect.poll(() => page.evaluate(() => (document.getElementById('local') as HTMLVideoElement).srcObject)).toBeNull();

  test('CU-02: videollamada sin la cámara de la casa, que después la prende', async ({ page, browser }) => {
    const id = await ring(page);
    const ana = await peer(browser, s, id, 'ana');
    await button(page, 'Videollamada').click();
    await expect(page.locator('#callStatus')).toHaveText('Llamando a la casa…');
    await playing(page, '#local');
    await ana.accept();
    await expect(page.locator('#callStatus')).toHaveText('Hablando con la casa');
    await expect(page.locator('#timer')).toHaveText(/0:0[1-9]/);
    await expect(page.locator('#avatar')).toBeVisible();
    await expect.poll(async () => { const x = await ana.stats(); return x.audio > 5 && x.video > 5; }).toBe(true);
    await ana.sendVideo(); // renegociación iniciada por el miembro
    await expect(page.locator('#avatar')).toBeHidden();
    await playing(page, '#remote');

    await button(page, 'Cambiar de cámara').click();
    await expect(page.locator('#local')).not.toHaveClass('front');
    const before = (await ana.stats()).video;
    await expect.poll(async () => (await ana.stats()).video).toBeGreaterThan(before + 5);
    await button(page, 'Silenciar micrófono').click();
    await expect(button(page, 'Silenciar micrófono')).toHaveAttribute('aria-pressed', 'true');
    await button(page, 'Cámara').click();
    await expect(page.locator('#local')).toBeHidden();

    ana.hangup();
    await expect(title(page)).toHaveText('Gracias. La visita terminó.');
    await expect(page.locator('#sub')).toHaveText(/La llamada duró 0:\d\d/);
    await noCapture(page);
    await ana.close();
  });

  test('de voz a video durante la llamada, y cuelga el visitante', async ({ page, browser }) => {
    const id = await ring(page);
    const ana = await peer(browser, s, id, 'ana');
    await button(page, 'Llamada de voz').click();
    await expect.poll(() => state(id)).toBe('CALL_REQUESTED');
    await ana.accept();
    await expect(page.locator('#callStatus')).toHaveText('Hablando con la casa');
    await expect.poll(async () => (await ana.stats()).audio).toBeGreaterThan(5);
    await button(page, 'Cámara').click();
    await playing(page, '#local');
    await expect.poll(async () => (await ana.stats()).video).toBeGreaterThan(5);
    await button(page, 'Colgar').click();
    await expect(title(page)).toHaveText('Gracias. La visita terminó.');
    await expect.poll(() => state(id)).toBe('ENDED');
    await noCapture(page);
    await ana.close();
  });

  test('CU-05: llamada a quien ya está yendo', async ({ page }) => {
    const id = await ring(page);
    await act(s, id, 'pedro', { type: 'going' });
    await button(page, 'Llamada de voz').click();
    await expect(page.locator('#callStatus')).toHaveText('Alguien de la casa va para la puerta. Intentando comunicarte…');
    await act(s, id, 'pedro', { type: 'decline_call' });
    await expect(title(page)).toHaveText('Alguien de la casa está llegando');
    await noCapture(page);
  });

  test('7.3-b: piden llamada y contestan "Voy"; colgar antes de que atiendan', async ({ page }) => {
    const id = await ring(page);
    await button(page, 'Llamada de voz').click();
    await expect.poll(() => state(id)).toBe('CALL_REQUESTED');
    await button(page, 'Colgar').click();
    await expect(title(page)).toHaveText('Avisando en la casa…');
    await noCapture(page);
    await button(page, 'Llamada de voz').click();
    await expect.poll(() => state(id)).toBe('CALL_REQUESTED');
    await act(s, id, 'ana', { type: 'going' });
    await expect(title(page)).toHaveText(/no puede atender la llamada ahora/);
  });

  test('CU-06: permiso denegado, y la visita sigue', async ({ page }) => {
    await page.addInitScript(() => {
      const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = (c) => (c!.video ? Promise.reject(new DOMException('no', 'NotAllowedError')) : real(c));
    });
    const id = await ring(page);
    await button(page, 'Videollamada').click();
    await expect(title(page)).toHaveText('No pudimos acceder al micrófono o a la cámara');
    expect(await state(id)).toBe('RINGING_P1');
    await button(page, 'Seguir sin llamada').click();
    await expect(title(page)).toHaveText('Avisando en la casa…');
    await button(page, 'Videollamada').click();
    await button(page, 'Llamada de voz').click();
    await expect.poll(() => state(id)).toBe('CALL_REQUESTED');
  });

  test('cancelar mientras el navegador pide permiso no deja el micrófono abierto', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as any;
      const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (c) => { await new Promise<void>((r) => { w.allow = r; }); return (w.stream = await real(c)); };
    });
    const id = await ring(page);
    await button(page, 'Llamada de voz').click();
    await expect(title(page)).toHaveText(/Tu navegador te va a pedir acceso al micrófono/);
    await button(page, 'Cancelar').click();
    await expect(title(page)).toHaveText('Avisando en la casa…');
    await page.evaluate(() => (window as any).allow());
    await expect.poll(() => page.evaluate(() => (window as any).stream?.getTracks().every((t: MediaStreamTrack) => t.readyState === 'ended'))).toBe(true);
    expect(await state(id)).toBe('RINGING_P1');
  });

  test('recargar en plena llamada la termina en las dos puntas', async ({ page, browser }) => {
    const id = await ring(page);
    const ana = await peer(browser, s, id, 'ana');
    await button(page, 'Llamada de voz').click();
    await expect.poll(() => state(id)).toBe('CALL_REQUESTED');
    await ana.accept();
    await expect(page.locator('#callStatus')).toHaveText('Hablando con la casa');
    await page.reload();
    await expect.poll(() => state(id)).toBe('ENDED');
    await ana.close();
  });

  test('la casa sin llamadas o sin video no los ofrece', async ({ page }) => {
    await s.db.run('UPDATE household SET allow_video = 0');
    await ring(page);
    await expect(button(page, 'Llamada de voz')).toBeVisible();
    await expect(button(page, 'Videollamada')).toBeHidden();
    await s.db.run('UPDATE household SET allow_calls = 0');
    await page.reload();
    await expect(button(page, 'Cancelar')).toBeVisible();
    await expect(button(page, 'Llamada de voz')).toBeHidden();
  });
});

test.describe('mensajes', () => {
  test('CU-04: graba, escucha, descarta, y envía audio con texto; hasta 3', async ({ page }) => {
    const id = await ring(page);
    await nobody(s, id);
    await expect(title(page)).toHaveText('No pudimos contactar a nadie de la casa');
    await button(page, 'Grabar un mensaje de audio').click();
    await expect(page.locator('#recTime')).toHaveText(/0:01 \/ 1:00/);
    await button(page, 'Descartar la grabación').click();
    await expect(page.locator('#rec')).toBeHidden();
    await button(page, 'Grabar un mensaje de audio').click();
    await expect(page.locator('#recTime')).toHaveText(/0:02/);
    await button(page, 'Terminar la grabación').click();
    await button(page, 'Escuchar la grabación').click();
    await expect(button(page, 'Pausar')).toBeVisible();
    await page.locator('#text').fill('Vine a leer el contador');
    await button(page, 'Enviar mensaje').click();
    await expect(title(page)).toHaveText('Tu mensaje fue enviado a la casa');

    const { visits } = (await s.call('GET', '/api/v1/history', { token: SEED.members.ana.token })).json;
    const [m] = visits.find((v: any) => v.visit_id === id).messages;
    expect(m.text).toBe('Vine a leer el contador');
    expect(m.audio.mime).toBe('audio/webm;codecs=opus');
    expect(m.audio.duration_s).toBeGreaterThan(1.5);
    expect(m.audio.duration_s).toBeLessThan(4);

    await page.reload(); // se puede seguir dejando mensajes después de recargar
    for (const text of ['dos', 'tres']) {
      if (text === 'tres') await button(page, 'Enviar otro').click();
      await page.locator('#text').fill(text);
      await button(page, 'Enviar mensaje').click();
      await expect(title(page)).toHaveText('Tu mensaje fue enviado a la casa');
    }
    await expect(button(page, 'Enviar otro')).toBeHidden();
    await button(page, 'Volver al inicio').click();
    await expect(button(page, 'Tocar el timbre')).toBeVisible();
  });

  test('la grabación se corta sola al llegar al máximo', async ({ page }) => {
    await s.db.run('UPDATE household SET voice_message_max_s = 5');
    const id = await ring(page);
    await act(s, id, 'ana', { type: 'message', preset_id: 'leave_message' });
    await expect(title(page)).toHaveText('En este momento no pueden atenderte');
    await button(page, 'Grabar un mensaje de audio').click();
    await expect(button(page, 'Escuchar la grabación')).toBeVisible({ timeout: 7_000 });
    await expect(page.locator('#recTime')).toHaveText('0:05');
    await button(page, 'Enviar mensaje').click();
    await expect(title(page)).toHaveText('Tu mensaje fue enviado a la casa');
  });

  test('sin micrófono queda el texto; si falla el envío no se pierde', async ({ page, context }) => {
    await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError')); });
    const id = await ring(page);
    await nobody(s, id);
    await button(page, 'Grabar un mensaje de audio').click();
    await expect(page.locator('#note')).toHaveText('No pudimos acceder al micrófono, podés escribir un mensaje');
    await expect(button(page, 'Grabar un mensaje de audio')).toBeHidden();
    await page.locator('#text').fill('Hola');
    await context.setOffline(true);
    await button(page, 'Enviar mensaje').click();
    await expect(page.locator('#note')).toHaveText('No se pudo enviar. Probá de nuevo.');
    await context.setOffline(false);
    await expect(page.locator('#text')).toHaveValue('Hola');
    await button(page, 'Enviar mensaje').click();
    await expect(title(page)).toHaveText('Tu mensaje fue enviado a la casa');
  });
});
