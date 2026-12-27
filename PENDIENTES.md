# Pendientes

**Probar contra MySQL 8**

Estado: pendiente

Fecha: 2026-12-26

No se corrió nada contra MySQL 8, que es el motor de PROD: en esta máquina solo hay MariaDB 11.8. Antes de desplegar, correr las suites (`npm test`) con `DB_HOST`, `DB_PORT`, `DB_USER` y `DB_PASSWORD` apuntando a un MySQL 8 descartable.

----------

**Probar el envío real por FCM**

Estado: pendiente

Fecha: 2026-12-26

El cliente FCM se probó contra un servidor simulado. Falta crear el proyecto Firebase (pasos en `android/README.md`) y mandar un push a un teléfono.

----------

**Probar la página en un teléfono Android**

Estado: pendiente

Fecha: 2026-12-26

La página se probó en Chrome 159 de escritorio con perfil de Android. El emulador de esta máquina no sirve: sin KVM, Chrome se cierra con cualquier página. Pasos en `backend/README.md`, "Probar en un Android". Revisar sobre todo los permisos de cámara y micrófono, el cambio de cámara, el audio por el altavoz y qué pasa al bloquear la pantalla. También falta Safari de iOS (SPECS 13, criterios 6 y 11).

----------

**Instalación del servidor**

Estado: pendiente

Fecha: 2026-12-26

Guía o script con nginx (TLS, SSE, WebSocket, límites por IP y página 429), MySQL, coturn, la unit `timbre.service` y los backups diarios. El backend ya aplica los límites por IP; falta que nginx no registre los `?t=` (ver IMPLEMENTATION_HINTS.md). SPECS 8.1, 9.4, 9.5 y 10.2.

----------

**Revisar la cancelación por cierre de página en GOING**

Estado: pendiente

Fecha: 2026-12-26

Hoy se cumple SPECS 7.2: 60 s sin señal del visitante cancelan la visita. La página mantiene la pantalla encendida, pero si la persona bloquea el celular a mano la visita puede cancelarse cuando alguien ya está yendo a abrir. Requiere una decisión del cliente.

----------

**Probar la app en teléfonos reales**

Estado: pendiente

Fecha: 2026-12-27

La app se probó en un emulador con Android 13, con los pushes simulados por adb. Falta, en al menos un Samsung, un Xiaomi y un Pixel:

- Que suene con el teléfono bloqueado con PIN, en reposo durante horas y con la app cerrada, y cuánto demora.
- Audio de la llamada: altavoz, auricular, Bluetooth, eco y una llamada telefónica en el medio.
- Presencia por GPS y al cambiar de red WiFi.
- Los pasos de batería de cada fabricante que muestra el asistente.
- Escanear la invitación con la cámara e imprimir el QR.
- Android 8 (la versión mínima) y Android 14 o posterior, que piden otros permisos.

----------

**Datos para compilar la versión final**

Estado: pendiente

Fecha: 2026-12-27

Los tiene que dar el cliente: el proyecto Firebase, el dominio y la keystore. Pasos en `android/README.md`.

----------

**Prueba de llamadas con coturn**

Estado: pendiente

Fecha: 2026-12-26

Verificar una llamada real, también forzando `relay`. Hasta ahora solo se probó que las credenciales tengan el formato correcto. SPECS 13, criterio 5.

----------

