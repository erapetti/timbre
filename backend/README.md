# Backend del timbre virtual

Next.js 16 sobre Node.js 26, con MariaDB 11 en DEV y MySQL 8 en PROD. La especificación está en [SPECS.md](../SPECS.md) y las diferencias, en [IMPLEMENTATION_HINTS.md](../IMPLEMENTATION_HINTS.md).

## DEV

Requiere Node 26 y MariaDB local con un usuario igual al del sistema (autenticación por socket) que pueda crear bases.

```bash
npm install
```

```bash
npm run db:reset
```

```bash
npm run dev
```

`db:reset` crea `timbre_dev`, **borra sus datos** y carga los de prueba. Se niega a correr en producción o en una base que no termine en `_dev` o `_test`.

El timbre queda en http://localhost:3000/t/casa-de-prueba-DEV-01x. Tokens de los miembros: `dev-token-ana` (admin), `dev-token-pedro`, `dev-token-lucia` y `dev-token-juan`. Códigos de invitación: `DEVCASA2` y `DEVADMN2` (admin). Los pushes no se envían: se escriben en el log.

## Tests

```bash
npm test
```

Cada suite crea y siembra su propia base, así que pueden correr a la vez y con el servidor de DEV levantado.

- `test:engine` (`timbre_test`): máquina de estados, timers, concurrencia y reglas, con reloj simulado.
- `test:api` (`timbre_api_test`): compila y prueba el servidor real por HTTP, SSE y WebSocket.
- `test:e2e` (`timbre_api_test`; no correrla a la vez que `test:api`): la página del visitante con Playwright, en el Google Chrome instalado, con pantalla de Android y cámara y micrófono simulados. Las llamadas son WebRTC real contra un miembro de prueba.

## Probar en un Android

El navegador solo da cámara y micrófono con HTTPS o en `localhost`. Sin certificado, alcanza con un cable USB, la depuración USB activada y el servidor de DEV corriendo:

```bash
adb reverse tcp:3000 tcp:3000
```

Después, abrir http://localhost:3000/t/casa-de-prueba-DEV-01x en el Chrome del teléfono. Para contestar como miembro, usar la app (ver [android/README.md](../android/README.md)) o, con el `visit_id` que aparece en el log:

```bash
curl -X POST localhost:3000/api/v1/member/visits/<visit_id>/actions -H 'authorization: Bearer dev-token-ana' -H 'content-type: application/json' -d '{"type":"going"}'
```

## Estructura

| Archivo | Contenido |
|---|---|
| `server.ts` | Proceso único: Next, WebSocket y worker |
| `src/machine.ts` | Máquina de estados, sin acceso a la base |
| `src/engine.ts` | Transacciones, eventos y pushes |
| `src/worker.ts` | Timers, visitantes que se fueron y retención |
| `src/home.ts` | Hogar, miembros, dispositivos e historial |
| `web/` | Página del visitante: `visit.js` (ES2017, sin compilar) y `visit.css`. `src/http/pages.ts` los incrusta en el HTML |
| `app/` | Rutas HTTP |
| `docs/openapi.json` | API REST. Se regenera con `npm run openapi` |
| `docs/EVENTOS.md` | Eventos SSE, WebSocket y push |

## Producción

```bash
npm ci && npm run build
```

Después, `timbre migrate`, `timbre bootstrap --address "<dirección>"` y `timbre issue-admin-invite` (`node bin/timbre.ts <comando>`). El servicio se inicia con `NODE_ENV=production node server.ts`; los comandos necesitan las mismas variables.

| Variable | Obligatoria | Uso |
|---|---|---|
| `PUBLIC_URL` | sí | `https://<dominio>` |
| `DB_NAME`, `DB_USER` | sí | Base de datos |
| `DB_PASSWORD`, `DB_HOST`, `DB_PORT`, `DB_SOCKET`, `DB_POOL` | no | Conexión (default `127.0.0.1:3306`, 10 conexiones) |
| `HASH_SECRET` | sí | Clave para los hashes de IP |
| `TURN_SECRET`, `TURN_HOST` | sí | `static-auth-secret` y host de coturn |
| `FCM_SERVICE_ACCOUNT` | sí | Ruta al JSON de la cuenta de servicio de Firebase |
| `AUDIO_DIR` | sí | Audios, por ejemplo `/var/lib/timbre/audio` |
| `PRIVACY_CONTACT` | sí | Responsable que figura en la política de privacidad |
| `APP_DIR` | no | APK y `latest.json` (default `/var/lib/timbre/app`) |
| `HOST`, `PORT` | no | Default `127.0.0.1:3000` |
| `METRICS_TOKEN` | no | Permite leer `/metrics` desde otra máquina |
| `CALL_MAX_S`, `MAX_ACTIVE_VISITS`, `MAX_VISITS_PER_HOUR`, `MAX_VISITS_PER_IP_HOUR`, `BLOCK_AFTER_EXPIRED` | no | Límites (300, 3, 20, 10, 5) |

Para publicar una versión de la app, copiar el APK a `APP_DIR` y escribir ahí `latest.json` con `version_code`, `version_name`, `url` (`https://<dominio>/app/<archivo>.apk`), `sha256`, `min_supported_version_code` y `changelog`.
