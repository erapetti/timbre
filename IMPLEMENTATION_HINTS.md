# Notas de implementación

Diferencias entre [SPECS.md](SPECS.md) v0.4 y el backend, y decisiones sobre puntos que la especificación deja abiertos. SPECS.md no se modifica: lo que cambie se anota acá.

## Divergencias

| SPECS | Qué dice | Qué se hizo | Por qué |
|---|---|---|---|
| 4.2 | Fastify o NestJS | Next.js 16 con servidor propio (`backend/server.ts`) | Pedido del cliente. Next no soporta WebSocket ni procesos de fondo: `server.ts` agrega `/ws/member` y el worker de timers. No se puede arrancar con `next start`. |
| 4.2 | MySQL 8.0 | MySQL 8 en PROD y MariaDB 11 en DEV | Pedido del cliente. El SQL usa solo lo común a los dos. **Todavía no se probó contra MySQL 8** (ver PENDIENTES.md). |
| 5.1 `scheduled_job` | `expected_version` descarta el job si la visita cambió | En cada transición se cancelan los timers pendientes y se reprograman con la versión nueva, conservando su vencimiento | Tomado literalmente, el timeout total de la visita se descartaría con el primer cambio de fase. |
| 5.1 `visitor_message` | `heard_by` es una lista en la fila | Tabla `visitor_message_heard`; la API devuelve la lista | Dos miembros que escuchan a la vez no se pisan. |
| 5.1 `visit_event` | La bitácora es la única tabla de eventos | Se agregó `visit_outbox` para reenviar eventos (`Last-Event-ID`) | Contiene SDP, ICE y credenciales TURN: se borra 1 h después de terminar la visita y no pasa a la bitácora. |
| 5.1 `visit_ack` | Seis valores de `reason` | Se agregó `in_call` y la columna `phase` | 7.3-j pide `will_ring=false` durante una llamada sin decir el motivo. La fase evita que un ack atrasado cuente en la siguiente. |
| 6 | Página del visitante completa | Versión básica: timbrar, estados, mensajes de la casa, cancelar y dejar texto. Faltan llamadas, audio e inglés | Es el componente C1; el encargo era el backend. La API de llamadas y audio está completa. |
| 6.3 | Polling del estado | También devuelve `events` y acepta `?after=<seq>` | Sin SSE no habría forma de recibir `call_accepted`, señales ni mensajes. |
| 9.3 | `owner: true` en `visit_state` | Para el visitante es un booleano; los miembros reciben además `owner_member` | 8.3 pide mostrar quién atendió. |
| 9.4 | TTL de 60 s en los pushes | 60 s salvo "Timbre perdido" por mensaje del visitante, que usa 24 h | Con 60 s, un teléfono sin señal nunca se enteraría del mensaje. |

## Agregados a la API

- `call_connected` como acción del visitante, del miembro y por WebSocket. SPECS 7.2 pasa a `IN_CALL` con "ICE conectado", pero no dice cómo se entera el backend. Vale el primer aviso.
- `GET /me`, `GET /member/visits/{id}`, `POST /me/device/test-ring` ("Probar timbre", 8.1), `DELETE /household/members/{id}/device`, `DELETE /household/invites/{id}` y `PATCH /household/wifi/{id}`.
- Invitación con `member_id`: vincula un teléfono nuevo a un miembro que ya existe (S2).
- Campos `household.paused` (pausar el timbre, 9.4) y `household.quick_messages` (8.4).
- Evento `ring_again` por WebSocket para el owner.
- El fin de la llamada por conexión caída lo informa el cliente con `bye` y `data.reason = "connection_lost"`.

## Decisiones sobre puntos abiertos

- **Colgar antes de que atiendan** (`hangup` en `CALL_REQUESTED`): vuelve a `GOING` si alguien había dicho "Voy"; si no, a la fase en que estaba.
- **`CALL_REQUESTED` sin nadie que suene:** se aplica la misma regla de escalamiento que al timbrar.
- **Pedir llamada desde `GOING`** reinicia `visit_timeout_s`: el original pudo haber vencido.
- **"Voy" fuera de casa:** el backend no lo rechaza. Ocultar el botón es tarea de la app, porque la presencia puede ser errónea.
- **Mensajes con efecto** ("dejame un mensaje", "Enviar y finalizar"): si la visita ya tiene owner, solo los puede mandar esa persona. Texto sin efecto puede mandar cualquiera.
- **"Que atienda otro" y fase 2:** el push de fase 2 llega a todos. La app decide si vuelve a sonar a quien ya pasó.
- **Visitante que cierra la página en `GOING`:** se cancela a los 60 s, como dice 7.2. Ojo: bloquear el celular mientras espera puede cortar el SSE y cancelar una visita que alguien está yendo a atender. Conviene revisar esa regla.
- **Bloqueo por abuso:** N = 5 visitas expiradas seguidas (`BLOCK_AFTER_EXPIRED`). No cuentan las que un miembro derivó a mensaje.
- **IPv6:** los límites usan el prefijo /64.
- **Rotación del device token:** el nuevo llega en la respuesta de `PUT /me/device` pasados 30 días. El anterior vale hasta que se usa el nuevo, para no desvincular un teléfono que perdió la respuesta.
- **Duración del audio:** se calcula leyendo el archivo, no se confía en lo que diga el cliente.
- **`/metrics`:** solo desde la propia máquina, o con `METRICS_TOKEN`.

## Para quien configure nginx

- Mandar `X-Real-IP $remote_addr` siempre: el backend toma de ahí la IP cuando la conexión es local.
- `proxy_buffering off` y `proxy_read_timeout` mayor que 15 s (cada cuánto sale un ping) en `/events`; encabezados `Upgrade` en `/ws/member`, donde el ping es cada 30 s.
- No registrar el query string de `/t/*/v/*` ni de `/api/v1/public/visits/*`: ahí viaja el `visit_token`.
