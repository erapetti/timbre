# Eventos: SSE, WebSocket y push

## Formato

```json
{ "type": "visit_state", "visit_id": "…", "seq": 7, "ts": "2026-12-26T12:00:00.000Z", "state": "GOING", "owner": true }
```

`seq` crece dentro de cada visita y es compartido por visitante y miembros, así que cada uno puede ver saltos.

| Tipo | Quién lo recibe | Campos |
|---|---|---|
| `visit_state` | todos | Visitante: esquema `VisitorVisit` de `openapi.json`. Miembros: `MemberVisit` |
| `message` | todos | `from`: `household` (al visitante, con `text`), `member` (`member_id`, `text`) o `visitor` (`message_id`, `message_seq`, `text`, `audio_duration_s`) |
| `call_accepted` | visitante y quien atendió | `media`, `with_video`, `ice_servers` |
| `signal` | la otra punta de la llamada | `kind`: `offer`, `answer`, `ice` o `bye`; `data` |
| `stop_ringing` | miembros, salvo quien actuó | `reason`: `going`, `call_answered`, `declined`, `finished`, `cancelled` o `expired`; `owner_member` si hay |
| `ring_again` | owner | |
| `error` | el miembro que mandó el mensaje | `code`, `message` (sin `seq`) |

`notice` en el `visit_state` del visitante:

| Valor | Significado |
|---|---|
| `going_no_call` | Alguien va a la puerta y no puede atender la llamada |
| `arriving` | Alguien está llegando |
| `contacting_owner` | Se intenta comunicar con quien está yendo |
| `call_retrying` | No se pudo conectar, se reintenta |
| `call_failed` | No se pudo conectar |

## Visitante (SSE)

`GET /api/v1/public/visits/{id}/events`. Sin `Last-Event-ID` empieza con los mensajes recibidos y el estado actual; con él, reenvía lo que falta. El servidor cierra al terminar la visita y responde 204 a las reconexiones. Si pasan 60 s sin stream, polling ni acciones, la visita se cancela.

Admite hasta 5 streams abiertos por visita; el siguiente recibe 429.

## Señalización WebRTC

El visitante crea la conexión al recibir `call_accepted` y manda la primera oferta. La app no tiene que ofrecer antes de eso.

- `offer` y `answer`: `data` es `{"type", "sdp"}`. `ice`: `data` es el `RTCIceCandidateInit` (`candidate`, `sdpMid`, `sdpMLineIndex`). Los candidatos se mandan a medida que aparecen.
- Cualquiera de las dos puntas puede renegociar con otra `offer`: el visitante lo hace al pasar de voz a video, y la app, al prender su cámara. Si las dos ofrecen a la vez, cede el visitante; la app debe ignorar la oferta que recibe y esperar la respuesta a la suya.
- Para que el visitante vuelva a ver el avatar cuando la casa apaga la cámara, la app tiene que quitar la pista y renegociar, no solo mandar negro.
- Después de 1000 eventos en una visita, `signal` responde 429 (`bye` se acepta siempre).

## Miembros (WebSocket)

`/ws/member` con `Authorization: Bearer <device_token>`. Al conectar llega el estado de cada visita activa. Se cierra con código 4401 si se revoca el dispositivo.

La app puede mandar:

```json
{ "type": "subscribe", "visit_id": "…", "last_event_id": 5 }
{ "type": "signal", "visit_id": "…", "kind": "answer", "data": {} }
{ "type": "call_connected", "visit_id": "…" }
{ "type": "ping" }
```

`subscribe` pide los eventos posteriores a `last_event_id`; hace falta solo al reconectar. Para colgar se manda `signal` con `kind: "bye"`, y `data: {"reason": "connection_lost"}` si se cayó la conexión.

## Push (FCM, data-only)

Todos los valores son texto. `collapse_key` es el `visit_id`.

| `kind` | Destinatarios | Prioridad |
|---|---|---|
| `ring` | todos | alta |
| `call_request` | todos, o solo quien dijo "Voy" (`exclusive`) | alta |
| `stop_ringing`, `call_cancelled` | los demás | alta |
| `ring_again` | owner | alta |
| `missed` | todos: "Nadie atendió" | alta, para cortar el sonido |
| `visitor_message` | todos | normal |
| `admin_alert` | administradores (`reason: ip_blocked`) | normal |

Campos: `visit_id`, `phase`, `quiet`, `state`, `sent_at` y, según el caso, `media`, `exclusive`, `test`, `owner_name` y `action`. `visitor_message` trae `visit_id`, `body`, `count` y `silent`.
