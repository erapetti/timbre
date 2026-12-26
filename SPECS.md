# Timbre Virtual — Especificación funcional y técnica

> Versión: 0.3 (borrador para validación)
> Fecha: 2026-12-26
> Estado: **Borrador.** Las decisiones marcadas con **[SUPUESTO]** las tomé yo y quedan sujetas a confirmación. Las preguntas abiertas están en la sección 15.

---

## 1. Objetivo

Reemplazar (o complementar) el timbre físico de una casa con un **timbre virtual**:

- En la puerta hay un **código QR**. Quien llega (un delivery, un visitante) lo escanea con su celular y abre una **página web** que muestra la dirección de la casa y un botón de timbre.
- Al pulsar el timbre suenan los celulares de los **miembros del hogar**, que tienen instalada una **app Android**. Primero suenan los que están en la casa.
- El visitante puede además pedir una **llamada de voz o de video** con la casa. Atiende **un solo miembro** (no hay llamadas grupales).

### 1.1 Principios de diseño

1. **Fricción cero para el visitante.** El visitante no instala nada, no se registra y no acepta permisos para timbrar. La página es un único archivo HTML autocontenido: sin fuentes, íconos, scripts ni hojas de estilo externas.
2. **Los permisos se piden solo cuando hacen falta.** Cámara y micrófono se piden únicamente si el visitante elige llamada de voz o video.
3. **Un solo responsable por visita.** Cuando un miembro se hace cargo ("Voy" o atiende la llamada), los demás dejan de sonar.
4. **Prioridad a quien está en casa.** Los miembros que están en la casa se enteran primero. Los demás se enteran si no hay nadie en casa o si nadie responde a tiempo.
5. **Privacidad.** No se graban llamadas. La página del visitante no expone datos de los miembros más allá de lo configurado.

---

## 2. Glosario

| Término | Definición |
|---|---|
| **Hogar** | La casa: una dirección física con un QR asociado y un grupo de miembros. El sistema atiende **una sola casa** (una instalación = un hogar). |
| **Miembro** | Persona del hogar que tiene la app Android instalada y vinculada al hogar. |
| **Administrador** | Miembro con permisos para gestionar el hogar (miembros, QR, WiFi, ajustes). Puede haber más de uno. |
| **Visitante** | Persona que escanea el QR (delivery, visita, cartero). Anónimo. |
| **Visita** | Una sesión que empieza cuando el visitante pulsa el timbre y termina cuando se resuelve o expira. Es la unidad central del sistema. |
| **Presencia** | Si un miembro está "en casa" o "fuera" en un momento dado (por WiFi o GPS). |
| **Fase 1 / Fase 2** | Fase 1: suenan los miembros en casa. Fase 2 (escalamiento): suenan todos los miembros. |
| **"Voy"** | Acción del miembro que avisa que va a abrir la puerta. Detiene el timbrado del resto. |
| **Backend** | Servidor central: API, señalización, envío de notificaciones y estado de las visitas. |
| **TURN/STUN** | Servidores de relay e ICE para que WebRTC funcione detrás de NAT. |

---

## 3. Alcance

### 3.1 Dentro del alcance (v1)

- Página web del visitante (un único HTML autocontenido, mobile-first).
- App Android para miembros (APK con distribución directa, **fuera de Google Play**).
- Backend: API REST, canal de eventos en tiempo real, señalización WebRTC, envío de push y lógica de visitas.
- Servidor TURN/STUN.
- Gestión del hogar desde la app: alta de miembros, configuración de WiFi y ubicación, generación del QR imprimible.
- Historial de visitas (solo eventos, sin audio ni video).
- Mecanismo propio de actualización del APK.

### 3.2 Fuera del alcance (v1)

- App iOS.
- Apertura remota de cerraduras o portones.
- Grabación de llamadas o fotos del visitante.
- Llamadas grupales o transferencia de llamada entre miembros.
- Publicación en Google Play.
- Integración con timbres físicos o cámaras IP.

---

## 4. Arquitectura general

```
┌────────────────────┐      HTTPS (POST + SSE)       ┌────────────────────────┐
│  Navegador visitante│ ───────────────────────────▶ │        Backend          │
│  (visit.html)       │ ◀─────────────────────────── │  API REST + eventos     │
└─────────┬──────────┘                               │  Motor de visitas       │
          │  WebRTC (audio/video, SRTP)              │  Señalización WebRTC    │
          │                                          │  Emisor de push         │
          ▼                                          └───────┬────────┬───────┘
┌────────────────────┐                                       │        │
│  TURN/STUN (coturn)│ ◀── relay si no hay P2P directo       │ FCM    │ WebSocket (TLS)
└─────────┬──────────┘                                       ▼        ▼
          │                                       ┌──────────────────────────┐
          └──────────── WebRTC ─────────────────▶ │   App Android (miembros)  │
                                                  └──────────────────────────┘
```

### 4.1 Componentes

| # | Componente | Responsabilidad |
|---|---|---|
| C1 | **Página del visitante** | Mostrar la dirección, timbrar, mostrar el estado de la visita, pedir y sostener la llamada de voz o video. |
| C2 | **App Android** | Recibir avisos, sonar, detectar presencia, responder ("Voy", mensajes rápidos, atender), sostener la llamada y administrar el hogar. |
| C3 | **Backend** | Fuente de verdad del estado de cada visita, asignación atómica del miembro que atiende, escalamiento por fases, push, señalización y persistencia. |
| C4 | **TURN/STUN** | Conectividad WebRTC en redes móviles o con NAT simétrico. |
| C5 | **Base de datos** | Hogares, miembros, dispositivos, visitas, eventos y configuración. |

### 4.2 Stack recomendado **[SUPUESTO]**

La fábrica puede proponer alternativas equivalentes, justificándolas.

- **Backend:** Node.js 22 LTS + TypeScript (Fastify o NestJS), PostgreSQL 16 y Redis (estado efímero de visitas, locks y pub/sub). Se despliega con Docker Compose.
- **Push (decidido):** Firebase Cloud Messaging (FCM), mensajes *data-only* de prioridad alta. FCM funciona aunque el APK no esté en Google Play. Requisito: todos los teléfonos de los miembros deben tener Google Play Services. El proyecto Firebase lo crea el cliente y la fábrica documenta cómo hacerlo.
- **TURN:** coturn con credenciales efímeras (mecanismo *REST API / shared secret*), en UDP y TCP 3478 y TLS 5349.
- **App Android:** Kotlin y Jetpack Compose. minSdk 26 (Android 8.0), targetSdk 35. WebRTC mediante una build mantenida de libwebrtc (por ejemplo `io.getstream:stream-webrtc-android`). OkHttp para WebSocket.
- **Página del visitante:** HTML5 + CSS + JavaScript vanilla (ES2017), sin frameworks, **inline** en un solo archivo.
- **Infraestructura (decidido):** VPS o nube con IP pública, dominio propio y TLS con Let's Encrypt. HTTPS es obligatorio porque `getUserMedia` solo funciona en contextos seguros.

---

## 5. Modelo de datos

### 5.1 Entidades persistentes (PostgreSQL)

> **Una sola casa:** la tabla `household` tiene **un único registro**, creado en la instalación (ver 8.1). Se mantiene la entidad (en lugar de un archivo de configuración) para que el admin pueda editarla desde la app y para no cerrar la puerta a un futuro multi-hogar. No hay endpoint para crear hogares.

**Hogar (`household`)**
| Campo | Tipo | Notas |
|---|---|---|
| id | UUID | |
| address_line | text | Dirección que ve el visitante (ej.: "Av. Italia 1234, apto 5"). |
| display_name | text, opcional | Ej.: "Familia Pérez". Se muestra en la página solo si está cargado. |
| visitor_note | text, opcional | Texto libre para el visitante (ej.: "Dejar paquetes en la portería"). Máx. 200 caracteres. |
| qr_token | text, único | Token aleatorio de 128 bits en base64url. Identifica al hogar en la URL pública. Se puede **rotar**. |
| geo_lat, geo_lng | numeric | Ubicación de la casa, para el geofence. |
| geo_radius_m | int | Radio del geofence. Default: 80 m. |
| phase1_timeout_s | int | Tiempo de espera de la fase 1 antes de escalar. Default: 25 s. |
| visit_timeout_s | int | Tiempo total sin respuesta antes de expirar. Default: 120 s. |
| allow_calls | bool | Si el visitante puede pedir llamadas. Default: true. |
| allow_video | bool | Si puede pedir video. Default: true. |
| allow_voice_messages | bool | Si el visitante puede dejar mensajes de audio. Default: true. |
| voice_message_max_s | int | Duración máxima del mensaje de audio. Default: 60 s. |
| quiet_hours | json | Horario silencioso del hogar (opcional). Ver 8.6. |
| created_at, updated_at | timestamptz | |

**Red WiFi del hogar (`household_wifi`)**: id, household_id, ssid, bssid (opcional, recomendado), label. Puede haber varias (por ejemplo un repetidor o una banda de 5 GHz).

**Miembro (`member`)**
| Campo | Tipo | Notas |
|---|---|---|
| id | UUID | |
| household_id | UUID | Siempre el único hogar del sistema. |
| display_name | text | Nombre que ven los demás miembros. |
| role | enum | `admin` \| `member` |
| dnd_until | timestamptz, opcional | No molestar temporal. |
| dnd_schedule | json, opcional | No molestar recurrente. |
| notify_when_away | bool | Si recibe la fase 2 cuando está fuera. Default: true. |
| status | enum | `active` \| `disabled` |

**Dispositivo (`device`)**: id, member_id, fcm_token, app_version, android_version, model, last_seen_at, last_presence (`home` \| `away` \| `unknown`), last_presence_at, last_presence_source (`wifi` \| `gps` \| `none`). **[SUPUESTO]** Un dispositivo activo por miembro. Si el miembro vincula un dispositivo nuevo, el anterior se desvincula.

**Invitación (`invite`)**: id, household_id, code (8 caracteres alfanuméricos sin ambiguos), created_by, expires_at (24 h), used_by, used_at.

**Visita (`visit`)**: id, household_id, created_at, ended_at, final_state, handled_by_member_id, handled_action (`going` \| `voice` \| `video` \| `message`), visitor_ip_hash, visitor_user_agent (truncado), call_duration_s.

**Mensaje del visitante (`visitor_message`)**: id, visit_id, created_at, text (opcional, máx. 280 caracteres), audio_object_key (opcional), audio_mime (`audio/webm;codecs=opus` \| `audio/mp4`), audio_duration_s, audio_size_bytes, heard_by (lista de member_id que lo escucharon o leyeron). El audio se guarda en disco o en almacenamiento de objetos compatible con S3 (volumen Docker en v1), **no** en la base de datos.

**Evento de visita (`visit_event`)**: id, visit_id, ts, type, actor (`visitor` \| `member:<id>` \| `system`), payload (json). Es la bitácora completa de la visita y alimenta el historial y la depuración.

### 5.2 Estado efímero (Redis)

- Estado vivo de cada visita activa (ver máquina de estados, sección 7).
- Lock de asignación `visit:{id}:owner` (operación SET NX) para garantizar que atienda **un solo** miembro.
- Rate limit por `qr_token` y por IP.
- Canales pub/sub para distribuir eventos a las instancias del backend.

---

## 6. Página del visitante (C1)

### 6.1 Acceso

- URL: `https://<dominio>/t/<qr_token>`. El QR codifica exactamente esa URL.
- El backend responde **un único documento HTML** con todo inline (CSS, JS y SVG). Los datos del hogar (dirección, nota, flags) se inyectan en el servidor dentro del HTML, así que **no hay requests adicionales** para mostrar la página.
- Restricciones duras:
  - **0** recursos externos: sin fuentes web, CDNs, analytics, íconos remotos ni favicon remoto (el favicon va inline como data URI SVG o se omite).
  - Peso total ≤ **60 KB** sin comprimir (objetivo) y ≤ 100 KB como máximo.
  - Tipografía: stack de sistema (`system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`).
  - Íconos: SVG inline.
  - Compatibilidad: Chrome Android ≥ 80, Safari iOS ≥ 14, Samsung Internet ≥ 12, Firefox Android ≥ 90.
  - **Timbrar funciona sin JavaScript**: el botón de timbre está dentro de un `<form method="POST">` como fallback. Con JS se usa `fetch` y la página no se recarga.
  - Headers: `Cache-Control: no-store`, CSP estricta (`default-src 'none'; script-src 'nonce-…'; style-src 'nonce-…'; img-src data:; connect-src 'self'; media-src 'self' blob:`), `Referrer-Policy: no-referrer` y `Permissions-Policy: camera=(self), microphone=(self)`.
- Si el token no existe o fue rotado, se muestra una página autocontenida que dice "Este código QR ya no es válido" (HTTP 404).

### 6.2 Pantallas y estados

La página es una SPA mínima con estos estados visuales:

| Estado | Qué ve el visitante | Acciones disponibles |
|---|---|---|
| **V0 Inicio** | Dirección (grande), display_name y visitor_note si existen, y un botón circular grande con el ícono de timbre. | Timbrar |
| **V1 Timbrando** | Animación del timbre y el texto "Avisando en la casa…". Debajo aparecen los botones **"Llamada de voz"** y **"Videollamada"** (si el hogar los permite). | Llamada de voz · Videollamada · Cancelar |
| **V2 Alguien va** | "Alguien de la casa va para la puerta", con un indicador de hace cuánto. | Llamada de voz · Videollamada · Volver a timbrar (deshabilitado durante 60 s) |
| **V3 Mensaje recibido** | Burbuja con el mensaje rápido del miembro (ej.: "Dejalo en la puerta, gracias"). Puede combinarse con V1 o V2. | Según el estado subyacente |
| **V4 Pidiendo permiso** | Explicación breve ("Tu navegador te va a pedir acceso al micrófono/cámara para hablar con la casa"), seguida del prompt nativo. | Cancelar |
| **V5 Llamando** | "Llamando a la casa…", con la vista previa de la cámara propia si es video. | Colgar |
| **V6 En llamada** | Voz: avatar genérico y "Hablando con la casa", cronómetro, mute y colgar. Video: video remoto si el miembro activó su cámara (si no, avatar), PiP con la cámara propia, botones para cambiar de cámara (frontal/trasera), mute, cámara on/off y colgar. | Colgar, mute, cámara, girar cámara |
| **V7 Finalizada** | "Gracias. La visita terminó." y el resumen del resultado. Tras 10 s vuelve a V0. | Timbrar de nuevo |
| **V8 Sin respuesta** | "No pudimos contactar a nadie de la casa." Se muestra visitor_note si existe y un compositor para **dejar un mensaje** de texto o de audio (ver 6.5). | Enviar mensaje · Grabar audio · Volver a timbrar |
| **V8b Mensaje enviado** | "Tu mensaje fue enviado a la casa." | Volver al inicio |
| **V9 Error / sin conexión** | Mensaje claro y un botón de reintentar. | Reintentar |
| **V10 Permiso denegado** | "No pudimos acceder al micrófono/cámara. Podés seguir esperando o habilitarlo en la configuración del navegador." La visita sigue activa como timbre. | Reintentar · Seguir sin llamada |

Reglas de UI:

- Botón de timbre ≥ 160 px de diámetro, contraste AA y área táctil amplia.
- Modo claro y oscuro según `prefers-color-scheme`.
- Idioma: español (voseo rioplatense). **[SUPUESTO]** Si `navigator.language` no empieza con `es`, se muestran los textos en inglés. Ambos diccionarios van inline.
- Vibración (`navigator.vibrate`) al confirmar el timbre, si está disponible.
- Si el visitante cierra la pestaña o la recarga durante una visita activa, se recupera con el `visit_token` guardado en `sessionStorage`.

### 6.3 Comunicación con el backend

- **Timbrar:** `POST /api/v1/public/{qr_token}/visits` → `201 {visit_id, visit_token, state}`. `visit_token` es un token opaco de 128 bits que autoriza al visitante a operar sobre **esa** visita.
- **Eventos:** `GET /api/v1/public/visits/{visit_id}/events` (Server-Sent Events, header `Authorization: Bearer <visit_token>` o query param `t=` porque `EventSource` no admite headers). Si no hay SSE, se hace polling cada 2 s a `GET /api/v1/public/visits/{visit_id}`.
- **Acciones del visitante:** `POST /api/v1/public/visits/{visit_id}/actions` con `{type: "request_call", media: "audio"|"video"}`, `{type: "cancel"}`, `{type: "hangup"}`, `{type: "ring_again"}` o `{type: "leave_message", text}`.
- **Mensaje con audio:** `POST /api/v1/public/visits/{visit_id}/message` en `multipart/form-data` con `text` (opcional) y `audio` (opcional, al menos uno de los dos). Solo se permite con la visita en `EXPIRED` y una vez por visita.
- **Señalización WebRTC:** `POST /api/v1/public/visits/{visit_id}/signal` con `{kind: "offer"|"answer"|"ice"|"bye", data}`. Los mensajes entrantes llegan por el mismo SSE.
- **Credenciales TURN:** se incluyen en el evento `call_accepted` (usuario y contraseña efímeros, TTL de 10 min).

### 6.4 Lógica WebRTC del visitante

1. El visitante pulsa "Llamada de voz" o "Videollamada".
2. Se llama a `getUserMedia({audio: true, video: <bool> ? {facingMode: "user"} : false})` **antes** de enviar el pedido al backend. Así el permiso ya está resuelto cuando atiende un miembro y la conexión es inmediata.
3. Si el permiso se deniega, pasa a V10 y **no** se envía el pedido de llamada.
4. Si se concede, envía `request_call` y pasa a V5.
5. Cuando llega `call_accepted`, el visitante crea el `RTCPeerConnection` con los ICE servers recibidos, agrega sus tracks, genera la **offer** y la envía. ICE es trickle.
6. Al recibir la answer, la llamada pasa a V6.
7. Se cuelga al pulsar colgar, al recibir `bye`, al pasar 30 s en `iceConnectionState = failed/disconnected` o al cumplirse la duración máxima (5 min, configurable).

---

### 6.5 Mensaje del visitante (texto y audio)

Disponible en V8 (visita `EXPIRED`) si el hogar no lo deshabilitó. La interfaz es similar a la de una app de mensajería:

```
┌───────────────────────────────────────────┐
│ [ Escribí un mensaje…              ]  (🎤) │
└───────────────────────────────────────────┘
```

- **Área de texto** (máx. 280 caracteres, con contador) y, a su derecha, un **botón circular**: muestra el ícono de micrófono 🎤 cuando el texto está vacío y el de enviar ➤ cuando hay texto. Los íconos son SVG inline.
- **Grabar:** pulsar el micrófono (un toque, **no** mantener presionado) inicia la grabación. Recién ahí el navegador pide el permiso de micrófono, si no se concedió antes (por ejemplo, en una llamada). Mientras graba:
  - El botón cambia a ⏹ (rojo) y aparece un indicador "● Grabando 0:07 / 1:00" con una animación de nivel de audio (`AnalyserNode`).
  - La grabación termina al **volver a pulsar** el botón o al llegar a `voice_message_max_s` (default 60 s, configurable por el admin). En el segundo caso se corta automáticamente con una vibración breve.
  - Un botón 🗑 descarta la grabación en curso.
- **Revisar:** al terminar se muestra un mini reproductor (▶, duración) con las opciones 🗑 descartar y ➤ enviar. Se puede enviar audio y texto juntos en un solo mensaje.
- **Enviar:** `POST …/message` (multipart). Se muestra el progreso y, al confirmarse, se pasa a V8b. Si falla, se reintenta hasta 3 veces conservando la grabación en memoria.
- **Permiso denegado:** se oculta el micrófono, aparece "No pudimos acceder al micrófono, podés escribir un mensaje" y el texto sigue disponible.
- **Implementación:** `MediaRecorder`, con formato elegido por `MediaRecorder.isTypeSupported` y este orden de preferencia: `audio/webm;codecs=opus` (Chrome/Android) y `audio/mp4` (Safari iOS). Mono, unos 32 kbps. Para 60 s el archivo queda en ~250 KB. El backend rechaza archivos de más de 1,5 MB o de duración mayor que `voice_message_max_s + 2` s, valida el MIME real por magic bytes y **no** transcodifica, porque Android reproduce ambos formatos con `MediaPlayer`/ExoPlayer.
- **Navegador sin `MediaRecorder`:** no se muestra el micrófono, solo el texto.
- **Límites:** un mensaje por visita, sujeto también al rate limit por IP.

**Notificación a los miembros:** al recibir un mensaje se envía un push (prioridad normal) a **todos** los miembros sin No molestar: "Timbre perdido: mensaje de voz (0:12)" o "Timbre perdido: «primeras palabras del texto…»", con un sonido corto de notificación. El audio se descarga desde la app con `GET /api/v1/history/messages/{id}/audio` (autenticado con el device token y con soporte de `Range`).

## 7. Máquina de estados de la visita (backend)

### 7.1 Estados

| Estado | Descripción |
|---|---|
| `RINGING_P1` | Timbrando en fase 1 (miembros en casa). |
| `RINGING_P2` | Timbrando en fase 2 (todos los miembros habilitados). |
| `GOING` | Un miembro pulsó "Voy". El resto dejó de sonar. |
| `CALL_REQUESTED` | El visitante pidió llamada. Los teléfonos suenan con el patrón de llamada. |
| `CALL_CONNECTING` | Un miembro aceptó y se está negociando WebRTC. |
| `IN_CALL` | Llamada establecida. |
| `ENDED` | Final: la visita terminó normalmente. |
| `EXPIRED` | Final: nadie respondió dentro de `visit_timeout_s`. |
| `CANCELLED` | Final: el visitante canceló. |

El estado vivo incluye además: `owner_member_id` (quien se hizo cargo), `call_media` (`audio`/`video`), `call_requested_at`, `phase` (1 o 2), `notified_member_ids` y `acks` (ver 8.2).

### 7.2 Transiciones

| Desde | Evento | Hacia | Efectos |
|---|---|---|---|
| — | Visitante timbra | `RINGING_P1` | Push a todos los dispositivos con `phase=1` (ver 8.2). Arranca el timer P1. |
| `RINGING_P1` | Todos los ack son `away`, o no hay ningún miembro en casa | `RINGING_P2` | Push `phase=2` a los habilitados (`notify_when_away`, sin DND). |
| `RINGING_P1` | Vence `phase1_timeout_s` sin "Voy" ni atención | `RINGING_P2` | Ídem. |
| `RINGING_P1/P2` | Miembro pulsa "Voy" | `GOING` | `owner = miembro`. Evento `stop_ringing` a todos los demás. El visitante ve V2. |
| `RINGING_P1/P2` | Visitante pide llamada | `CALL_REQUESTED` | Push `call_request` a los mismos destinatarios de la fase vigente, con el patrón de llamada. Se reinicia el timer de fase. |
| `GOING` | Visitante pide llamada | `CALL_REQUESTED` | **Se avisa primero solo al owner** (el que dijo "Voy") durante 20 s. Si no atiende, se avisa a la fase vigente. Ver 7.3-a. |
| `CALL_REQUESTED` | Miembro pulsa "Atender" (gana el lock) | `CALL_CONNECTING` | `owner = miembro`. `call_cancelled` a los demás, que ven "Atendió Ana". Al visitante le llega `call_accepted` con las credenciales TURN. |
| `CALL_REQUESTED` | Miembro pulsa "Voy" (sin atender) | `GOING` | Se cancela el pedido de llamada. El visitante ve "Alguien de la casa va para la puerta y no puede atender la llamada ahora". |
| `CALL_REQUESTED` | Miembro pulsa "Atender" y pierde el lock | (sin cambio) | Ese miembro ve "Ya atendió Ana". |
| `CALL_CONNECTING` | ICE conectado | `IN_CALL` | Se registra `call_started_at`. |
| `CALL_CONNECTING` | 20 s sin conectar | `CALL_REQUESTED` | Se libera el owner, se informa al visitante "No se pudo conectar, reintentando…" y se vuelve a avisar. Máximo 2 reintentos. Después pasa a `GOING` si había owner previo o a `RINGING_P2` si no. |
| `IN_CALL` | Cualquiera cuelga o se cumple la duración máxima | `ENDED` | Se registra la duración. |
| `IN_CALL` | Se cae la conexión (30 s sin recuperarse) | `ENDED` | `final_state = ENDED`, `reason = connection_lost`. |
| `GOING` | Owner pulsa "Listo / Ya atendí" o pasan 5 min | `ENDED` | |
| `RINGING_*` / `CALL_REQUESTED` | Vence `visit_timeout_s` | `EXPIRED` | El visitante ve V8. Se envía notificación silenciosa de "Timbre perdido" a todos. |
| no final | Visitante cancela o cierra (sin heartbeat del SSE durante 60 s) | `CANCELLED` | `stop_ringing` a todos. |
| cualquiera | Miembro envía mensaje rápido | (sin cambio) | El visitante ve V3. Si el mensaje es de tipo "me hago cargo" (ver 8.4), pasa también a `GOING`. |

### 7.3 Flujos no especificados originalmente: decisiones tomadas

**a) Un miembro pulsa "Voy" y después el visitante pide llamada.**
Se avisa **solo al miembro que dijo "Voy"**, porque es quien está yendo y quien tiene contexto, con un sonido de llamada corto y la opción "Atender" (voz o video) o "Ya llego" (rechaza la llamada y mantiene `GOING`). Si en 20 s no atiende ni responde, se avisa al resto con el patrón de llamada. El visitante ve "Alguien de la casa va para la puerta. Intentando comunicarte…".

**b) El visitante pide llamada y un miembro pulsa "Voy" en lugar de atender.**
Se cancela el pedido de llamada para todos y la visita pasa a `GOING`. El visitante ve el aviso correspondiente y conserva la opción de volver a pedir llamada, lo que aplica el caso (a).

**c) Dos miembros pulsan "Voy" o "Atender" casi a la vez.**
El backend resuelve con un lock atómico: gana el primero que llega al servidor. El segundo ve "Ya va Ana" o "Ya atendió Ana" en su pantalla, sin sonido.

**d) El visitante vuelve a timbrar.**
- En `RINGING_*`: el botón está deshabilitado (ya se está avisando).
- En `GOING`: se permite "Volver a timbrar" a partir de 60 s desde el "Voy". Solo le suena al owner, con un aviso breve ("El visitante sigue esperando").
- En estado final: crea una **visita nueva**, sujeta al rate limit.

**e) Nadie está en casa.**
Si en fase 1 todos los ack son `away`, o no hay dispositivos que respondan en 5 s, se escala de inmediato a fase 2 sin esperar el timeout. Los miembros fuera de casa pueden atender por voz o video (útil para indicar "dejalo en la puerta" o "dejalo con el vecino"), pero **no** se les ofrece el botón "Voy". En su lugar ven "Enviar mensaje".

**f) El miembro que dijo "Voy" no aparece.**
Pasados 5 min en `GOING` la visita se cierra como `ENDED`. Si el visitante vuelve a timbrar después de los 60 s, aplica (d).

**g) El visitante pide video y el miembro solo quiere voz.**
El miembro puede atender con "Atender sin video": recibe el video del visitante pero no envía el suyo. Por defecto el miembro **nunca** envía video salvo que lo active explícitamente durante la llamada. El visitante también puede cambiar de voz a video durante la llamada (renegociación). **[SUPUESTO]** Esto último es prioridad P2.

**h) El miembro tiene el teléfono en "No molestar" del sistema.**
La app usa un canal de notificación de categoría *call* con full-screen intent, y en el onboarding pide el permiso para saltear el No molestar del sistema. Si el usuario no lo concede, se le avisa que puede no enterarse de los timbres.

**i) Un miembro tiene activado el No molestar de la app.**
No recibe la fase 1 ni la fase 2. Recibe solo la notificación silenciosa de "Timbre perdido" o "Visita atendida por X" para el historial.

**j) Llamada en curso y otro visitante timbra en la misma casa.**
Se crea una segunda visita independiente. Los miembros que no están en llamada la reciben normalmente. Al miembro en llamada le llega una notificación discreta sin sonido fuerte.

---

## 8. App Android (C2)

### 8.1 Instalación inicial, onboarding y vinculación

**Instalación inicial (una sola vez, en el servidor):**

1. El técnico despliega el stack (`docker compose up`).
2. Ejecuta `docker compose run backend bootstrap --address "<dirección>"`, que crea el único hogar, genera el `qr_token` e imprime un **código de invitación de administrador** (válido por 24 h, también como QR en la terminal).
3. Ese comando es idempotente: si el hogar ya existe, no lo recrea y solo emite un nuevo código de admin. Así se resuelve la **recuperación** si se pierden todos los teléfonos admin (no hay códigos de recuperación en la app).

**Onboarding en la app:**

1. Instalación del APK (ver sección 11).
2. Pantalla de bienvenida: **"Vincular este teléfono"**. Se escanea el QR de invitación o se ingresa el código de 8 caracteres. No hay opción de crear hogar.
3. Nombre visible del miembro (solo lo ven los demás miembros).
4. **Solo el primer admin:** se completa la configuración de la casa, con dirección (confirmación), ubicación en el mapa (prellenada por GPS, ajustable arrastrando un pin; el mapa es OpenStreetMap vía osmdroid, sin API key) y radio. Después se ofrece "Estoy conectado al WiFi de casa: usar esta red", que registra SSID y BSSID.
5. Asistente de permisos, con explicación previa de cada uno (ver 8.7).
6. Prueba final: "Probar timbre" dispara una visita de prueba que solo le suena a ese dispositivo.

**Autenticación [SUPUESTO]:** no hay usuario ni contraseña. La vinculación por invitación entrega un **device token** de larga duración (token opaco, rotado cada 30 días), guardado en EncryptedSharedPreferences / Android Keystore. Un admin puede revocar cualquier dispositivo.

### 8.2 Recepción de un timbre y determinación de presencia

Para no depender de un estado de presencia desactualizado en el servidor, la presencia se evalúa **en el dispositivo, en el momento de recibir el timbre**:

1. El backend envía un push FCM *data-only*, prioridad alta, con `visit_id`, `phase` y `kind`, a **todos** los dispositivos habilitados del hogar.
2. La app, al recibirlo (en `FirebaseMessagingService.onMessageReceived`, con un margen de unos 10 s), evalúa la presencia:
   - **WiFi:** si el teléfono está conectado a un SSID/BSSID del hogar, queda como `home` (fuente `wifi`).
   - **GPS:** si no, toma la última ubicación conocida (`FusedLocationProvider.lastLocation`, con antigüedad ≤ 10 min). Si no hay, pide una ubicación actual con prioridad balanceada y timeout de 4 s. Si está dentro del radio, queda como `home` (fuente `gps`).
   - Si no se puede determinar, queda como `unknown`.
3. La app envía un **ack** al backend (`POST /api/v1/member/visits/{id}/ack {presence, source}`) y abre el WebSocket de la visita.
4. Según la presencia y la fase:
   - `phase=1` y `home`: **suena** (full-screen intent, ringtone y vibración).
   - `phase=1` y `away`/`unknown`: no suena. Se muestra una notificación silenciosa "Están tocando el timbre en casa…" y se espera la fase 2.
   - `phase=2`: **suena** para todos los habilitados que todavía no estén sonando. **[SUPUESTO]** Los `unknown` se tratan como `away`.
5. El backend escala de fase 1 a fase 2 de inmediato si todos los ack son `away`/`unknown`, o si a los 5 s ningún dispositivo reportó `home`.

Además, la app reporta presencia **proactivamente** (ante un cambio de red WiFi o una transición del geofence de Google Play Services, y como mínimo cada 30 min con WorkManager). Esto permite mostrar en la app "Quién está en casa" y sirve de respaldo si un ack no llega.

### 8.3 Pantalla de timbre entrante

Se muestra como full-screen intent sobre la pantalla de bloqueo (`setShowWhenLocked`, `setTurnScreenOn`) y como notificación CallStyle cuando la app está en primer plano o la pantalla desbloqueada.

**Timbrado simple (`RINGING_*`):**
- Título: "🔔 Están tocando el timbre". Subtítulo: hace cuánto, y "Sonando también a: Pedro, Lucía" (miembros en casa).
- Botones: **"Voy"** (principal), **"Mensaje"** (abre los mensajes rápidos) y **"Silenciar"** (solo para este dispositivo; la visita sigue para los demás).
- A miembros fuera de casa: en lugar de "Voy", "Enviar mensaje" y "Silenciar".
- Sonido: patrón **A** (ding-dong repetido), loop hasta 60 s.

**Pedido de llamada (`CALL_REQUESTED`):**
- La notificación existente se **actualiza** (no se crea otra): "📞 Piden llamada de voz" o "📹 Piden videollamada".
- Botones: **"Atender"** (en video: "Atender" y "Atender sin mi cámara"), **"Voy"** y **"Mensaje"**.
- Sonido: patrón **B**, distinto (ringtone de llamada) y con vibración de llamada.

**Al resolverse por otro miembro:** la notificación se reemplaza por una silenciosa: "Ana va a la puerta" o "Ana atendió la llamada", que se autodescarta a los 30 s.

### 8.4 Mensajes rápidos

Lista predefinida y editable por el admin. Se envían al visitante y aparecen en su pantalla (V3).

| Mensaje (default) | Efecto en el estado |
|---|---|
| "Ya voy, esperá un momento" | → `GOING` (owner = emisor) |
| "Dejalo en la puerta, gracias" | → `ENDED` |
| "Dejalo en la portería" | → `ENDED` |
| "Ahora no puedo atender" | Sin cambio (siguen sonando los demás) |
| Texto libre (máx. 140 caracteres) | Sin cambio |

### 8.5 Pantalla de llamada

- Usa `ConnectionService` **self-managed** (Telecom), para integrarse con Bluetooth y auriculares y respetar las llamadas GSM. Si una llamada telefónica entra durante la llamada del timbre, se le da prioridad al sistema.
- Video del visitante a pantalla completa (si aplica) y PiP propio si el miembro activó la cámara.
- Controles: mute, altavoz (activado por defecto en video y desactivado en voz), cámara on/off (off por defecto), cambiar cámara y colgar.
- Foreground service tipo `phoneCall|microphone|camera` mientras dura la llamada.
- Muestra la duración y el aviso de los 30 s finales antes de la duración máxima.

### 8.6 Otras pantallas

- **Inicio:** estado de presencia propio ("Estás en casa (WiFi)"), quién está en casa, la última visita y un switch de No molestar (1 h / hasta mañana / indefinido).
- **Historial:** lista de visitas de los últimos 90 días con fecha, resultado (atendida por X / mensaje / perdida / cancelada), tipo y duración. Incluye los mensajes que dejaron los visitantes en V8: el texto y un **reproductor de audio** (play/pausa, barra de progreso y duración). Los mensajes no escuchados o leídos se marcan con un badge, también visible en el ícono de la app.
- **Hogar (solo admin):** dirección, nota para el visitante, display name, redes WiFi (agregar la actual o eliminar), ubicación y radio, tiempos de fase, flags de llamadas y video, horario silencioso del hogar (en ese horario solo suena la fase 1 para quienes estén en casa y nunca se escala), mensajes rápidos, miembros (invitar, cambiar rol, revocar) y **QR** (ver 8.8).
- **Mi perfil:** nombre, `notify_when_away`, No molestar programado, tonos (patrones A y B), volumen e información del dispositivo.
- **Diagnóstico:** estado de permisos, optimización de batería, último push recibido, latencia del último timbre, conexión al backend y un botón "Probar timbre".

### 8.7 Permisos Android

| Permiso | Uso | Momento de pedirlo |
|---|---|---|
| `POST_NOTIFICATIONS` (13+) | Avisos | Onboarding |
| `USE_FULL_SCREEN_INTENT` (14+ requiere habilitación manual fuera de Play) | Pantalla de timbre sobre el bloqueo | Onboarding, con deep link a ajustes |
| `ACCESS_FINE_LOCATION` + `ACCESS_BACKGROUND_LOCATION` | Presencia por GPS y geofence | Onboarding (background en un segundo paso, como exige Android) |
| `ACCESS_WIFI_STATE`, `ACCESS_NETWORK_STATE` | Leer SSID/BSSID (requiere ubicación concedida) | Implícitos |
| `RECORD_AUDIO` | Llamadas | Onboarding (para no demorar la primera atención) |
| `CAMERA` | Video propio | Al primer uso |
| `FOREGROUND_SERVICE_PHONE_CALL`, `_MICROPHONE`, `_CAMERA`, `MANAGE_OWN_CALLS` | Llamada | Implícitos |
| `ACCESS_NOTIFICATION_POLICY` | Saltear el No molestar del sistema | Onboarding (opcional, recomendado) |
| `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` | Recibir pushes con la app inactiva | Onboarding |
| `REQUEST_INSTALL_PACKAGES` | Autoactualización (sección 11) | Al primer update |
| `RECEIVE_BOOT_COMPLETED` | Reprogramar geofences y workers | Implícito |

La app debe incluir guías específicas para los fabricantes con optimización de batería agresiva (Xiaomi, Huawei, Samsung, Oppo): un enlace a la pantalla de autostart y una explicación.

### 8.8 QR imprimible

- El admin genera desde la app un **PDF A6/A5** con el QR (URL `https://<dominio>/t/<qr_token>`), la leyenda "Escaneá para tocar el timbre", la dirección y una URL corta legible de fallback (`<dominio>/t/<primeros 8 caracteres>`, ver 10.3).
- **Rotar QR:** invalida el token anterior y genera uno nuevo, previa confirmación ("El QR impreso dejará de funcionar").
- Puede compartir el PDF o imprimirlo directamente (Android Print Framework).

---

## 9. Backend (C3)

### 9.1 API pública (visitante): sin autenticación salvo `visit_token`

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/t/{qr_token}` | Devuelve el HTML autocontenido. |
| POST | `/t/{qr_token}` | Fallback sin JS: crea la visita y devuelve el HTML en estado V1 (polling vía `<meta refresh>` cada 3 s). |
| POST | `/api/v1/public/{qr_token}/visits` | Crea una visita. |
| GET | `/api/v1/public/visits/{id}` | Estado actual (polling). |
| GET | `/api/v1/public/visits/{id}/events` | SSE. |
| POST | `/api/v1/public/visits/{id}/actions` | Acciones del visitante. |
| POST | `/api/v1/public/visits/{id}/signal` | Señalización WebRTC. |
| POST | `/api/v1/public/visits/{id}/message` | Mensaje de texto y/o audio (multipart, solo en `EXPIRED`). |

### 9.2 API de miembros: `Authorization: Bearer <device_token>`

| Método | Ruta | Descripción |
|---|---|---|
| POST | `/api/v1/invites/{code}/accept` | Unirse a un hogar. |
| GET/PATCH | `/api/v1/household` | Ver y editar el hogar (PATCH solo admin). |
| POST | `/api/v1/household/rotate-qr` | Rotar el QR (admin). |
| GET/POST/DELETE | `/api/v1/household/wifi` | Redes WiFi (admin). |
| GET/POST/PATCH/DELETE | `/api/v1/household/members` | Miembros e invitaciones (admin). |
| PATCH | `/api/v1/me` | Perfil, No molestar y preferencias. |
| PUT | `/api/v1/me/device` | Registrar o actualizar el token FCM y la versión. |
| POST | `/api/v1/me/presence` | Reporte proactivo de presencia. |
| POST | `/api/v1/member/visits/{id}/ack` | Ack de recepción con presencia. |
| POST | `/api/v1/member/visits/{id}/actions` | `going`, `accept_call {with_video}`, `decline_call`, `message {text, preset_id}`, `done`, `mute_self`. |
| GET | `/api/v1/history` | Historial paginado. |
| GET | `/api/v1/history/messages/{id}/audio` | Audio de un mensaje de visitante (con soporte de Range). |
| POST | `/api/v1/history/messages/{id}/heard` | Marcar un mensaje como escuchado o leído. |
| DELETE | `/api/v1/history/messages/{id}` | Borrar un mensaje (admin). |
| GET | `/api/v1/app/latest` | Versión más reciente del APK (sección 11). |
| WS | `/ws/member` | Canal en tiempo real: estado de visitas y señalización WebRTC. |

### 9.3 Formato de eventos (SSE y WS)

```json
{ "type": "visit_state", "visit_id": "…", "state": "GOING",
  "owner": true, "ts": "2026-12-26T12:00:00Z", "seq": 7 }
```

Tipos: `visit_state`, `message`, `call_accepted` (incluye `ice_servers`), `signal` (`offer|answer|ice|bye`), `stop_ringing`, `error`. Cada evento lleva un `seq` monótono por visita. Al reconectar, el cliente manda `Last-Event-ID` y el servidor reenvía lo que falte.

### 9.4 Reglas de negocio del backend

- **Asignación atómica** de owner con Redis `SET visit:{id}:owner <member> NX`.
- **Timers** (fase 1, timeout de la visita, owner exclusivo de 20 s, máximo de `GOING`) implementados con una cola de jobs diferidos (BullMQ o equivalente), idempotentes ante múltiples instancias.
- **Rate limiting:**
  - Por `qr_token`: máximo 1 visita activa simultánea por visitante (según la cookie de sesión o el `visit_token`), máximo 3 visitas activas en total por hogar, y máximo 20 visitas por hora por hogar (configurable).
  - Por IP: máximo 10 creaciones de visita por hora.
  - Al superar el límite: HTTP 429 y un mensaje amable en la página.
- **Anti-abuso:** si un hogar recibe más de N visitas expiradas seguidas desde la misma IP, se bloquea esa IP para ese hogar durante 24 h y se avisa al admin. El admin puede **pausar el timbre** (la página muestra "El timbre está desactivado temporalmente").
- **Push:** prioridad alta, TTL de 60 s (un timbre viejo no sirve), `collapse_key = visit_id`. Ante un token FCM inválido, el dispositivo se marca como `stale`.
- **Retención:** visitas y eventos 90 días. Los mensajes de visitantes (texto y audio) también 90 días: un job diario borra los audios vencidos del almacenamiento. Un admin puede borrar un mensaje antes de ese plazo. Los hashes de IP 30 días.

### 9.5 TURN/STUN

- coturn con `use-auth-secret` y credenciales `timestamp:visit_id` con TTL de 10 min, generadas por el backend solo al aceptar la llamada.
- Puertos 3478 UDP/TCP y 5349 TLS (para redes que bloquean UDP), y el rango de relay UDP 49152–65535.
- `iceTransportPolicy: "all"`. Se debe verificar que la llamada funcione forzando `relay` (criterio de aceptación).

---

## 10. Requisitos no funcionales

### 10.1 Rendimiento

| Métrica | Objetivo |
|---|---|
| Carga de la página del visitante en 4G (LCP) | ≤ 1,5 s p95 |
| Desde "Timbrar" hasta que suena el teléfono (en casa, con la app en segundo plano y la pantalla apagada) | ≤ 3 s p95, ≤ 6 s p99 |
| Desde "Atender" hasta el audio bidireccional | ≤ 3 s p95 |
| Propagación de `stop_ringing` a los demás dispositivos | ≤ 2 s p95 |

### 10.2 Disponibilidad y operación

- Backend: 99,5 % mensual.
- Logs estructurados (JSON) con `visit_id` como correlation id. Métricas: visitas por estado, latencia de push y tasa de fallas ICE. Healthcheck `/healthz`.
- Backups diarios de PostgreSQL con 7 días de retención.

### 10.3 Seguridad y privacidad

- TLS 1.2+ en todo. HSTS.
- `qr_token` de 128 bits. La URL corta del QR (8 caracteres) es solo un alias que **redirige** al token completo, con rate limiting fuerte contra enumeración. **[SUPUESTO]** Si preocupa la enumeración, se puede omitir la URL corta.
- El visitante **nunca** ve nombres ni teléfonos de los miembros. Siempre se refiere a ellos como "Alguien de la casa" o "la casa". Los eventos enviados al visitante no incluyen ningún identificador de miembro.
- La página del visitante no usa cookies de seguimiento ni analytics. Solo `sessionStorage` para retomar la visita.
- Medios WebRTC cifrados (DTLS-SRTP). El servidor no graba ni almacena medios.
- Tokens de dispositivo revocables. Toda acción de admin queda registrada en el log de auditoría.
- Cumplimiento: Ley 18.331 de Protección de Datos Personales (Uruguay). La página del visitante incluye un enlace a una política de privacidad breve, autocontenida y servida por el mismo backend. País: Uruguay (confirmado).

### 10.4 Accesibilidad

- Página del visitante: WCAG 2.1 AA, tamaño de fuente base ≥ 18 px, botones con `aria-label` y anuncios de estado con `aria-live`.
- App: TalkBack, escalado de fuente y contraste.

---

## 11. Distribución y actualización del APK (fuera de Google Play)

- El APK se firma con una keystore propia, custodiada por el cliente (la fábrica entrega el procedimiento de firma; la keystore **no** queda en el repositorio).
- Se descarga desde `https://<dominio>/app`: una página simple con el botón de descarga, el hash SHA-256 y las instrucciones para habilitar "Instalar apps desconocidas".
- **Autoactualización:** al iniciar la app y cada 24 h se consulta `/api/v1/app/latest` → `{version_code, version_name, url, sha256, min_supported_version_code, changelog}`. Si hay una versión nueva, la app ofrece instalarla: la descarga con DownloadManager, verifica el SHA-256 y la instala con `PackageInstaller`. Si la versión instalada es menor que `min_supported_version_code`, la app bloquea el uso hasta actualizar (en ese estado sigue sonando, pero muestra un banner persistente).
- Builds `debug`, `staging` y `release` con backends distintos.

---

## 12. Casos de uso detallados

### CU-01 Solo timbrado (camino feliz)

1. El visitante escanea el QR y la página carga en V0.
2. Pulsa el timbre. `POST /visits` → `RINGING_P1`. La página pasa a V1.
3. El backend envía el push `phase=1` a los 4 miembros. Ana y Pedro están en el WiFi de casa (ack `home`) y les suena. Lucía y Juan están fuera (ack `away`): notificación silenciosa.
4. Pedro pulsa **"Voy"**. → `GOING`, owner = Pedro.
5. A Ana se le corta el sonido y ve "Pedro va a la puerta". Lucía y Juan ven la notificación silenciosa actualizada.
6. El visitante ve V2: "Alguien de la casa va para la puerta".
7. Pedro abre la puerta y pulsa "Listo" en la app (o pasan 5 min). → `ENDED`. El visitante ve V7.

### CU-02 Llamada de voz o video (camino feliz)

1–2. Igual que CU-01.
3. En V1, el visitante pulsa "Videollamada" → V4, y el navegador pide cámara y micrófono → los concede.
4. `request_call(video)` → `CALL_REQUESTED`. La página pasa a V5.
5. La notificación de Ana y Pedro cambia a "📹 Piden videollamada" con el patrón B.
6. Ana pulsa "Atender sin mi cámara". Gana el lock → `CALL_CONNECTING`. Pedro ve "Ana atendió".
7. El visitante recibe `call_accepted` y negocia WebRTC → `IN_CALL`. Ana ve y oye al visitante, y el visitante oye a Ana y ve un avatar genérico de la casa.
8. Ana cuelga → `ENDED`.

### CU-03 Nadie en casa

1. El visitante timbra. Todos los ack son `away` → escalamiento inmediato a `RINGING_P2`.
2. Les suena a los 4 (sin el botón "Voy").
3. Lucía envía el mensaje rápido "Dejalo en la portería" → `ENDED`. El visitante ve el mensaje en V3 y luego V7.

### CU-04 Nadie responde

1. `RINGING_P1` → a los 25 s, `RINGING_P2` → a los 120 s en total, `EXPIRED`.
2. El visitante ve V8, pulsa el micrófono y graba un audio de 12 s ("Vine a leer el contador de UTE, vuelvo el lunes"), lo escucha y lo envía.
3. Todos los miembros reciben la notificación "Timbre perdido: mensaje de voz (0:12)", con sonido corto de notificación (no de timbre). Al tocarla se abre el historial con el reproductor.

### CU-05 "Voy" y después llamada (decisión 7.3-a)

1. CU-01 hasta el paso 6 (Pedro dijo "Voy").
2. El visitante pulsa "Llamada de voz" → concede el micrófono → `CALL_REQUESTED`, que se avisa **solo a Pedro**.
3. a) Pedro atiende → llamada normal. b) Pedro pulsa "Ya llego" → vuelve a `GOING` y el visitante ve "Alguien de la casa está llegando". c) Pasan 20 s sin respuesta → se avisa a Ana (en casa) con el patrón B.

### CU-06 Permiso denegado

1. El visitante pide videollamada y deniega la cámara → V10.
2. La visita sigue en `RINGING_*` o `GOING` sin cambios. Puede reintentar o elegir "Llamada de voz" (solo micrófono).

### CU-07 Alta de un miembro nuevo

1. Ana (admin) entra a Hogar → Miembros → "Invitar". Se genera un QR o código válido por 24 h.
2. Juan instala el APK, elige "Vincular este teléfono", escanea el código, carga su nombre y pasa por los permisos.
3. Juan pulsa "Probar timbre" y verifica que le suena.

---

## 13. Criterios de aceptación (resumen para QA)

1. La página del visitante pesa ≤ 100 KB, hace **0** requests a dominios externos (verificado con DevTools y CSP en modo report) y funciona con JS deshabilitado para timbrar.
2. Con la app en segundo plano, la pantalla apagada y la optimización de batería exenta, el teléfono suena en ≤ 6 s en el 99 % de 100 timbres de prueba (en al menos un Samsung, un Xiaomi y un Pixel).
3. Con 2 miembros en casa y 2 fuera, solo suenan los 2 en casa durante la fase 1. Con 0 en casa, el escalamiento es inmediato.
4. Con 3 dispositivos pulsando "Atender" en una ventana de 200 ms, exactamente uno queda en llamada y los otros reciben "Ya atendió X".
5. La llamada funciona visitante 4G ↔ miembro WiFi, visitante 4G ↔ miembro 4G y con `iceTransportPolicy=relay` forzado.
6. Las llamadas funcionan en Chrome Android y Safari iOS, tanto voz como video, con cambio de cámara frontal/trasera.
7. Todos los flujos de la sección 7.3 tienen tests automatizados en el backend (máquina de estados) y casos de QA manual.
8. Rotar el QR invalida el anterior en ≤ 5 s.
9. La autoactualización del APK funciona desde la versión N−1 hasta la N y verifica el SHA-256.
10. No se almacena audio, video ni imágenes de las llamadas en ningún componente. El único audio almacenado es el mensaje de voz que el visitante deja voluntariamente, que se borra a los 90 días.
11. El mensaje de audio se graba, previsualiza y envía en Chrome Android y Safari iOS, y se reproduce en la app. El corte automático ocurre exactamente al alcanzar `voice_message_max_s`.

---

## 14. Entregables esperados de la fábrica

1. Código fuente en un repositorio git (monorepo sugerido: `/backend`, `/android`, `/web-visitor`, `/infra`).
2. `docker-compose.yml` de producción (backend, Postgres, Redis, coturn, reverse proxy con TLS).
3. APK firmado de release, más el procedimiento de firma y publicación de versiones.
4. Especificación OpenAPI 3.1 de la API REST y documentación de los eventos SSE/WS.
5. Tests: unitarios de la máquina de estados (cobertura ≥ 90 % en ese módulo), integración de la API y E2E de la página del visitante (Playwright).
6. Manual de instalación y operación, y guía de usuario para miembros (una página).
7. Plantilla imprimible del QR.

### 14.1 Priorización sugerida

| Prioridad | Contenido |
|---|---|
| **P0 (MVP)** | Página del visitante con timbrado. App con onboarding, recepción del timbre, presencia por WiFi, "Voy" y escalamiento por fases. Backend con máquina de estados, FCM y QR. |
| **P1** | Llamada de voz y video (WebRTC + TURN). Presencia por GPS y geofence. Mensajes rápidos. Historial. Autoactualización. |
| **P2** | Mensaje del visitante en V8 (texto y audio). Horario silencioso. Renegociación de voz a video. Inglés en la página. Antiabuso avanzado. |

---

## 15. Preguntas abiertas

| # | Pregunta | Supuesto actual |
|---|---|---|
| Q1 | ~~¿FCM o sin servicios de Google?~~ | **Resuelto:** FCM |
| Q2 | ~~¿Dónde corre el backend?~~ | **Resuelto:** VPS o nube |
| Q3 | ~~¿Una sola casa o multi-hogar?~~ | **Resuelto:** una sola casa |
| Q4 | ~~¿Suenan los miembros fuera de casa?~~ | **Resuelto:** sí, con opt-out por miembro (`notify_when_away`) |
| Q5 | ~~¿El visitante ve el nombre de quien atiende?~~ | **Resuelto:** no, siempre genérico |
| Q6 | ~~Tiempos por defecto~~ | **Resuelto:** 25 s / 120 s / 5 min, editables |
| Q7 | ~~País~~ | **Resuelto:** Uruguay, Ley 18.331 |
| Q8 | ~~¿Mensaje cuando nadie responde?~~ | **Resuelto:** texto y audio (ver 6.5) |
