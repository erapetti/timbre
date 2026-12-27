# App Android del timbre

Kotlin y Jetpack Compose, para Android 8.0 (API 26) o posterior con Google Play Services. La especificación está en [SPECS.md](../SPECS.md) y las diferencias, en [IMPLEMENTATION_HINTS.md](../IMPLEMENTATION_HINTS.md).

## Compilar

Requiere JDK 21 y el SDK de Android con las licencias aceptadas (`ANDROID_HOME`). Gradle se descarga solo, y el plugin de Android descarga la plataforma y las build-tools que falten.

```bash
./gradlew assembleDebug
```

```bash
./gradlew testDebugUnitTest lintDebug
```

| Variante | Id de la app | Servidor | Uso |
|---|---|---|---|
| `debug` | `uy.timbre.debug` | `http://localhost:3000` | Desarrollo. Acepta HTTP y pushes simulados |
| `staging` | `uy.timbre.staging` | `url.staging` | Pruebas, minificada y firmada como la final |
| `release` | `uy.timbre` | `url.release` | La que usan los miembros |

Las tres se pueden instalar a la vez en el mismo teléfono.

## Configuración

Va en `android/timbre.properties`, que no está en el repositorio. Cada valor también se puede pasar con `-Ptimbre.<nombre>=…` o con una variable de entorno (`TIMBRE_URL_RELEASE`, por ejemplo).

```properties
url.release=https://<dominio>
url.staging=https://<dominio de pruebas>
firebase.projectId=
firebase.appId=
firebase.apiKey=
firebase.senderId=
versionCode=1
versionName=1.0.0
keystore.file=/ruta/fuera/del/repositorio/timbre.jks
keystore.password=
keystore.alias=timbre
keystore.keyPassword=
```

Sin los datos de Firebase la app compila y funciona mientras está abierta, pero no recibe timbres con la app cerrada.

## Crear el proyecto Firebase

Lo hace el cliente, una sola vez, con su cuenta de Google:

1. En https://console.firebase.google.com, crear un proyecto. Google Analytics no hace falta.
2. En la configuración del proyecto, agregar una app Android con el paquete `uy.timbre`. Para recibir pushes en las otras variantes, agregar también `uy.timbre.staging` y `uy.timbre.debug`.
3. Descargar `google-services.json` y copiar sus valores a `timbre.properties`. No hace falta dejar el archivo en el proyecto.

   | `timbre.properties` | `google-services.json` |
   |---|---|
   | `firebase.projectId` | `project_info.project_id` |
   | `firebase.senderId` | `project_info.project_number` |
   | `firebase.appId` | `client[].client_info.mobilesdk_app_id` del paquete que se compila |
   | `firebase.apiKey` | `client[].api_key[].current_key` |

4. En "Cuentas de servicio", generar una clave privada nueva. Ese JSON va solo en el servidor, con permisos de lectura para el usuario del servicio, y su ruta en `FCM_SERVICE_ACCOUNT`.

Los valores del paso 3 quedan dentro del APK y no son secretos. La clave del paso 4 sí lo es.

## Firmar

La keystore la crea y la guarda el cliente, con una copia de respaldo. **Si se pierde, no se pueden publicar más actualizaciones**: cada miembro tendría que desinstalar la app y vincularse de nuevo.

```bash
keytool -genkeypair -keystore timbre.jks -alias timbre -keyalg RSA -keysize 4096 -validity 10000
```

## Publicar una versión

1. Subir `versionCode` (siempre mayor que el anterior) y `versionName`.
2. Compilar:

   ```bash
   ./gradlew assembleRelease
   ```

3. Calcular el hash de `app/build/outputs/apk/release/app-release.apk`:

   ```bash
   sha256sum app/build/outputs/apk/release/app-release.apk
   ```

4. Copiar el APK a `APP_DIR` del servidor, por ejemplo como `timbre-2.apk`, y recién después escribir `latest.json`:

   ```json
   {
     "version_code": 2,
     "version_name": "1.1.0",
     "url": "https://<dominio>/app/timbre-2.apk",
     "sha256": "<hash>",
     "min_supported_version_code": 1,
     "changelog": "Qué cambió"
   }
   ```

La app busca versiones nuevas al abrirse y una vez por día. Con `min_supported_version_code` mayor que la versión instalada, solo deja actualizar, pero el timbre sigue sonando.

## Probar sin Firebase

Con el backend de DEV corriendo y un teléfono con depuración USB, o el emulador:

```bash
adb reverse tcp:3000 tcp:3000
```

```bash
./gradlew installDebug
```

Al abrir la app, vincularla con el código `DEVADMN2`. Mientras está abierta recibe los timbres por WebSocket. Para simular un push con la app cerrada, usar el `visit_id` que aparece en el log del backend:

```bash
adb shell am broadcast -n uy.timbre.debug/uy.timbre.DebugPushReceiver --es kind ring --es visit_id <visit_id> --es phase 1 --es state RINGING_P1
```

El emulador necesita KVM y no da ubicación por GPS ni un audio representativo. El sonido con el teléfono bloqueado, la batería y los ajustes de cada fabricante hay que probarlos en teléfonos reales.

## Estructura

`app/src/main/java/uy/timbre/`:

| Carpeta | Contenido |
|---|---|
| `App.kt` | Arma los objetos de la app y la sincroniza con el servidor |
| `data/` | Modelos, API REST, WebSocket y datos guardados |
| `ring/` | Decisión de sonar, presencia, sonido, notificaciones y estado de las visitas |
| `call/` | WebRTC y Telecom |
| `push/` | FCM y arranque del teléfono |
| `update/` | Actualización del APK |
| `ui/` | Pantallas |

`ring/Decision.kt` y `ring/Visits.kt` concentran las reglas y se prueban sin teléfono: ahí apuntan casi todos los tests.
