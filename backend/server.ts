import { createServer, type IncomingMessage } from 'node:http';
import next from 'next';
import { loadConfig } from './src/config.ts';
import { createRuntime, publishRuntime } from './src/runtime.ts';
import { memberSocket } from './src/server/ws.ts';
import { log } from './src/util.ts';

const config = loadConfig();
const dev = process.env.NODE_ENV !== 'production';
const rt = await createRuntime(config);
await rt.db.one('SELECT 1 FROM household LIMIT 1'); // falla temprano si faltan las migraciones
publishRuntime(rt);

const app = next({ dev, dir: import.meta.dirname, hostname: config.host, port: config.port });
await app.prepare();
const handle = app.getRequestHandler();
const upgradeNext = app.getUpgradeHandler();
const ws = memberSocket(rt);

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
/** Detrás de nginx la IP real viene en X-Real-IP; solo se le cree a una conexión local. */
function clientIp(req: IncomingMessage): string {
  const peer = req.socket.remoteAddress ?? 'unknown';
  const real = req.headers['x-real-ip'];
  return LOOPBACK.has(peer) && typeof real === 'string' && real ? real : peer;
}

/** Solo hay rutas propias: lo que Next expone por su cuenta (/_next, optimizador de imágenes, su 404) no hace falta. */
const ROUTES = /^\/(?:t\/|api\/v1\/|app(?:[/?]|$)|privacy(?:\?|$)|healthz(?:\?|$)|metrics(?:\?|$))/;

const server = createServer((req, res) => {
  res.setHeader('x-content-type-options', 'nosniff');
  req.headers['x-timbre-ip'] = clientIp(req); // pisa cualquier valor que mande el cliente
  if (config.production) res.setHeader('strict-transport-security', 'max-age=31536000');
  if (!ROUTES.test(req.url ?? '')) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end('No existe');
    return;
  }
  handle(req, res).catch((err) => {
    log('error', 'Falló un request', { err });
    if (!res.headersSent) res.statusCode = 500;
    res.end();
  });
});
server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => socket.destroy());
  if (/^\/ws\/member(\?|$)/.test(req.url ?? '')) void ws.upgrade(req, socket, head);
  else if (dev) void upgradeNext(req, socket, head);
  else socket.destroy();
});

await rt.worker.start();
server.listen(config.port, config.host, () => log('info', 'Backend escuchando', { url: `http://${config.host}:${config.port}`, production: config.production, db: config.db.database }));

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), 8000).unref();
  ws.close();
  server.close();
  server.closeAllConnections(); // los SSE no terminan solos
  await rt.worker.stop();
  await rt.engine.idle();
  await rt.db.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
