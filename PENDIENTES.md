# Pendientes

**Probar contra MySQL 8**

Estado: pendiente

Fecha: 2026-12-26

No se corrió nada contra MySQL 8, que es el motor de PROD: en esta máquina solo hay MariaDB 11.8. Antes de desplegar, correr las dos suites (`npm test`) con `DB_HOST`, `DB_PORT`, `DB_USER` y `DB_PASSWORD` apuntando a un MySQL 8 descartable.

----------

**Probar el envío real por FCM**

Estado: pendiente

Fecha: 2026-12-26

El cliente FCM se probó contra un servidor simulado. Falta crear el proyecto Firebase, documentar cómo hacerlo (SPECS 4.2) y mandar un push a un teléfono.

----------

**Completar la página del visitante**

Estado: pendiente

Fecha: 2026-12-26

Faltan llamada de voz y video (WebRTC), grabación de audio, textos en inglés y tests E2E con Playwright. La API que necesitan está hecha. SPECS 6.2 a 6.5.

----------

**Instalación del servidor**

Estado: pendiente

Fecha: 2026-12-26

Guía o script con nginx (TLS, SSE, WebSocket, límites por IP y página 429), MySQL, coturn, la unit `timbre.service` y los backups diarios. Los límites por IP de nginx no tienen reemplazo completo en el backend. SPECS 8.1, 9.4, 9.5 y 10.2.

----------

**Revisar la cancelación por cierre de página en GOING**

Estado: pendiente

Fecha: 2026-12-26

Hoy se cumple SPECS 7.2: 60 s sin señal del visitante cancelan la visita. Si bloquea el celular mientras espera, puede cancelarse cuando alguien ya está yendo a abrir. Requiere una decisión del cliente.

----------

**App Android**

Estado: pendiente

Fecha: 2026-12-26

Componente C2 completo. Contrato en `backend/docs/openapi.json` y `backend/docs/EVENTOS.md`.

----------

**Prueba de llamadas con coturn**

Estado: pendiente

Fecha: 2026-12-26

Verificar una llamada real, también forzando `relay`. Hasta ahora solo se probó que las credenciales tengan el formato correcto. SPECS 13, criterio 5.

----------

