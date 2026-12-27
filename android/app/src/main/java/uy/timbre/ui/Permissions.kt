package uy.timbre.ui

import android.Manifest.permission
import android.annotation.SuppressLint
import android.app.NotificationManager
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.getSystemService
import androidx.lifecycle.compose.LifecycleResumeEffect
import uy.timbre.R
import uy.timbre.app
import uy.timbre.ring.granted

/** Un acceso que la app necesita. `ask` son permisos normales; `settings`, una pantalla de Ajustes. */
class Access(
    val title: String,
    val why: String,
    val optional: Boolean = false,
    val ok: (Context) -> Boolean,
    val ask: List<String> = emptyList(),
    val settings: ((Context) -> Intent)? = null,
)

private fun packageUri(c: Context) = Uri.fromParts("package", c.packageName, null)
fun appSettings(c: Context) = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, packageUri(c))
private fun ignoresBattery(c: Context) = c.getSystemService<PowerManager>()!!.isIgnoringBatteryOptimizations(c.packageName)

/** SPECS 8.7. La cámara se pide recién la primera vez que se usa. */
@SuppressLint("BatteryLife", "InlinedApi")
val ACCESSES: List<Access> = buildList {
    add(Access(
        "Notificaciones", "Para avisarte cuando tocan el timbre.",
        ok = { it.getSystemService<NotificationManager>()!!.areNotificationsEnabled() },
        ask = if (Build.VERSION.SDK_INT >= 33) listOf(permission.POST_NOTIFICATIONS) else emptyList(),
        settings = { Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, it.packageName) },
    ))
    if (Build.VERSION.SDK_INT >= 34) add(Access(
        "Pantalla completa", "Para mostrar el timbre aunque el teléfono esté bloqueado.",
        ok = { it.getSystemService<NotificationManager>()!!.canUseFullScreenIntent() },
        settings = { Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, packageUri(it)) },
    ))
    add(Access(
        "Ubicación", "Para saber si estás en casa: primero les suena a quienes están ahí. Se consulta solo cuando tocan el timbre y no se guarda en el servidor.",
        ok = { it.granted(permission.ACCESS_FINE_LOCATION) },
        ask = listOf(permission.ACCESS_FINE_LOCATION, permission.ACCESS_COARSE_LOCATION),
    ))
    if (Build.VERSION.SDK_INT >= 29) add(Access(
        "Ubicación todo el tiempo", "El timbre suena con la app cerrada. En la pantalla que sigue elegí «Permitir todo el tiempo».",
        ok = { it.granted(permission.ACCESS_BACKGROUND_LOCATION) },
        ask = listOf(permission.ACCESS_BACKGROUND_LOCATION),
    ))
    add(Access(
        "Micrófono", "Para hablar con quien está en la puerta sin demoras al atender.",
        ok = { it.granted(permission.RECORD_AUDIO) }, ask = listOf(permission.RECORD_AUDIO),
    ))
    if (Build.VERSION.SDK_INT >= 31) add(Access(
        "Dispositivos cercanos", "Para atender con auriculares Bluetooth.", optional = true,
        ok = { it.granted(permission.BLUETOOTH_CONNECT) }, ask = listOf(permission.BLUETOOTH_CONNECT),
    ))
    add(Access(
        "Batería sin restricciones", "Para que el aviso llegue enseguida aunque no uses el teléfono hace rato.",
        ok = ::ignoresBattery, settings = { Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, packageUri(it)) },
    ))
    add(Access(
        "Uso de apps", "En horario silencioso, para que te suene solo si usaste el teléfono hace poco. No se mira qué apps usás ni se envía nada.", optional = true,
        ok = { it.app.sensors.hasUsageAccess() }, settings = { Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS) },
    ))
    if (Build.VERSION.SDK_INT >= 29) add(Access(
        "Actividad física", "En horario silencioso, para saber si te estás moviendo.", optional = true,
        ok = { it.granted(permission.ACTIVITY_RECOGNITION) }, ask = listOf(permission.ACTIVITY_RECOGNITION),
    ))
}

fun Context.open(vararg intents: Intent) {
    for (intent in intents) try {
        return startActivity(intent)
    } catch (_: ActivityNotFoundException) {
    } catch (_: SecurityException) {
    }
}

/** Pide un acceso y avisa cuando el usuario vuelve, lo haya dado o no. */
@Composable
fun rememberAsker(onDone: () -> Unit): (Access) -> Unit {
    val context = LocalContext.current
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        // Rechazado dos veces, Android ya no muestra el diálogo: queda ir a Ajustes.
        if (result.isNotEmpty() && result.values.none { it }) {
            val activity = context as? androidx.activity.ComponentActivity
            if (activity != null && result.keys.none(activity::shouldShowRequestPermissionRationale)) context.open(appSettings(context))
        }
        if (result.values.any { it }) context.app.sensors.watchMovement()
        onDone()
    }
    return { access ->
        if (access.ask.isNotEmpty() && !access.ok(context)) launcher.launch(access.ask.toTypedArray())
        else access.settings?.let { context.open(it(context), appSettings(context)) } ?: context.open(appSettings(context))
    }
}

/** Se recompone al volver de Ajustes. */
@Composable
fun rememberResumes(): Int {
    var n by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) {
        n++
        onPauseOrDispose { }
    }
    return n
}

@Composable
fun AccessList() {
    val context = LocalContext.current
    var asked by remember { mutableIntStateOf(0) }
    val ask = rememberAsker { asked++ }
    val resumes = rememberResumes()
    Column {
        for (a in ACCESSES) {
            val ok = remember(resumes, asked) { a.ok(context) }
            Line(a.title, if (a.optional) "${a.why} (opcional)" else a.why, onClick = { ask(a) }) {
                if (ok) Symbol(R.drawable.ic_check, "Concedido", tint = MaterialTheme.colorScheme.primary)
                else TextButton({ ask(a) }) { Text("Permitir") }
            }
        }
    }
}

/** Fabricantes que cierran las apps en segundo plano por su cuenta (8.7). */
class Vendor(val name: String, val help: String, val screens: List<ComponentName>)

fun vendor(): Vendor? {
    val brand = "${Build.MANUFACTURER} ${Build.BRAND}".lowercase()
    fun any(vararg names: String) = names.any { it in brand }
    return when {
        any("xiaomi", "redmi", "poco") -> Vendor("Xiaomi", "Activá «Inicio automático» para Timbre. En la información de la app, en Ahorro de batería, elegí «Sin restricciones» y en Otros permisos permití «Mostrar en pantalla de bloqueo».",
            listOf(ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity")))
        any("huawei", "honor") -> Vendor("Huawei", "En Inicio de aplicaciones, pasá Timbre a gestión manual y activá las tres opciones.",
            listOf(ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"),
                ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity")))
        any("oppo", "realme", "oneplus") -> Vendor("Oppo", "Activá «Inicio automático» para Timbre y permití la actividad en segundo plano en el uso de batería.",
            listOf(ComponentName("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"),
                ComponentName("com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity")))
        any("vivo") -> Vendor("Vivo", "Activá «Inicio automático» para Timbre.",
            listOf(ComponentName("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity")))
        any("samsung") -> Vendor("Samsung", "En Batería, Límites de uso en segundo plano, agregá Timbre a «Aplicaciones que nunca se suspenden».",
            listOf(ComponentName("com.samsung.android.lool", "com.samsung.android.sm.battery.ui.BatteryActivity")))
        else -> null
    }
}

@Composable
fun VendorHelp() {
    val context = LocalContext.current
    val v = remember { vendor() } ?: return
    Section("Ajuste propio de ${v.name}")
    Line("Que Timbre no se cierre solo", v.help, onClick = {
        context.open(*v.screens.map { Intent().setComponent(it) }.toTypedArray(), appSettings(context))
    }) { Symbol(R.drawable.ic_next, null) }
}
