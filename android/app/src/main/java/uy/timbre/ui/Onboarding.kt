package uy.timbre.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import kotlinx.serialization.json.put
import uy.timbre.app
import uy.timbre.data.ApiException
import uy.timbre.data.AppRelease
import uy.timbre.data.userMessage
import uy.timbre.launchUpdate
import uy.timbre.data.Session
import uy.timbre.update.UpdateState

/** Código de invitación: suelto o dentro de la URL del QR (https://dominio/app#invite=CODIGO). */
fun inviteCode(text: String): String? {
    val raw = Regex("#invite=([A-Za-z0-9]+)").find(text)?.groupValues?.get(1) ?: text
    return raw.replace(Regex("[\\s-]"), "").uppercase().takeIf { Regex("[2-9A-HJ-NP-Z]{8}").matches(it) }
}

@Composable
fun LinkScreen() {
    val context = LocalContext.current
    val app = context.app
    val run = rememberRunner()
    val messages = LocalMessages.current
    var code by rememberSaveable { mutableStateOf("") }
    var name by rememberSaveable { mutableStateOf("") }
    var naming by rememberSaveable { mutableStateOf(false) }
    var problem by rememberSaveable { mutableStateOf<String?>(null) }

    Page(if (naming) "¿Cómo te llamás?" else "Vincular este teléfono", onBack = if (naming) ({ naming = false }) else null) {
        if (!naming) {
            Note("Te avisa cuando tocan el timbre de tu casa. Para empezar necesitás una invitación de quien administra el hogar.")
            WideButton("Escanear el QR de invitación") {
                val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
                GmsBarcodeScanning.getClient(context, options).startScan()
                    .addOnSuccessListener { scanned ->
                        val found = inviteCode(scanned.rawValue.orEmpty())
                        if (found == null) run { messages.showSnackbar("Ese QR no es una invitación del timbre") }
                        else {
                            code = found
                            problem = null
                            naming = true
                        }
                    }
                    .addOnFailureListener { run { messages.showSnackbar("No se pudo abrir el escáner. Escribí el código.") } }
            }
            OutlinedTextField(
                code, { code = it.uppercase().take(12); problem = null }, Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp),
                label = { Text("O escribí el código de 8 caracteres") }, singleLine = true,
                isError = problem != null, supportingText = problem?.let { { Text(it) } },
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, autoCorrectEnabled = false),
            )
            WideButton("Continuar", enabled = inviteCode(code) != null) { naming = true }
        } else {
            Note("Solo lo ven las otras personas de la casa. El visitante nunca ve nombres.")
            OutlinedTextField(name, { name = it.take(60) }, Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp), label = { Text("Tu nombre") }, singleLine = true)
            WideButton(if (run.busy) "Vinculando…" else "Vincular", enabled = name.isNotBlank() && !run.busy) {
                run {
                    try {
                        app.store.link(app.api.accept(inviteCode(code)!!, name.trim(), app.device()))
                        app.linked()
                    } catch (e: ApiException) {
                        if (e.code != "invalid_invite") throw e
                        // El problema es el código, no el nombre: se vuelve a ese paso para corregirlo.
                        problem = e.userMessage()
                        naming = false
                    }
                }
            }
        }
    }
}

private enum class Step { ADDRESS, LOCATION, WIFI, ACCESS, TEST }

@Composable
fun Onboarding(session: Session, onDone: () -> Unit) {
    val app = LocalContext.current.app
    // Solo el primer administrador configura la casa: después ya tiene ubicación.
    val first = rememberSaveable { session.me.isAdmin && session.household.lat == null }
    val steps = remember { if (first) Step.entries else listOf(Step.ACCESS, Step.TEST) }
    var index by rememberSaveable { mutableStateOf(0) }
    val next: () -> Unit = { if (index < steps.lastIndex) index++ else onDone() }
    val back: (() -> Unit)? = if (index > 0) ({ index-- }) else null
    val run = rememberRunner()
    BackHandler(back != null) { back?.invoke() }

    when (steps[index]) {
        Step.ADDRESS -> {
            var address by rememberSaveable { mutableStateOf(session.household.address) }
            Page("La casa", back) {
                Progress(index, steps.size)
                Note("Es lo que ve quien escanea el QR de la puerta.")
                OutlinedTextField(address, { address = it.take(255) }, Modifier.fillMaxWidth().padding(20.dp), label = { Text("Dirección") })
                WideButton("Continuar", enabled = address.isNotBlank() && !run.busy) {
                    run {
                        app.store.save(household = app.api.patchHousehold { put("address_line", address.trim()) })
                        next()
                    }
                }
            }
        }
        Step.LOCATION -> LocationScreen(session.household, back, onSaved = next)
        Step.WIFI -> Page("WiFi de casa", back) {
            Progress(index, steps.size)
            Note("Cuando tu teléfono está conectado a esta red, el timbre sabe que estás en casa.")
            AddCurrentWifi()
            for (w in session.household.wifi) Line(w.label ?: w.ssid, "${w.ssid} · ${w.bssid ?: "cualquier equipo"}")
            WideButton("Continuar", onClick = next)
        }
        Step.ACCESS -> Page("Permisos", back) {
            Progress(index, steps.size)
            Note("Cada permiso tiene un motivo. Podés cambiarlos después en Mi perfil → Diagnóstico.")
            AccessList()
            VendorHelp()
            WideButton("Continuar", onClick = next)
        }
        Step.TEST -> Page("Probar el timbre", back) {
            Progress(index, steps.size)
            Note("Vas a escuchar el timbre solo en este teléfono. Para una prueba completa, tocá el botón y bloqueá la pantalla. Si no suena en unos segundos, volvé atrás y revisá los permisos.")
            WideButton("Probar timbre", enabled = !run.busy) { run { app.api.testRing() } }
            TextButton(onDone, Modifier.fillMaxWidth().padding(horizontal = 20.dp)) { Text("Terminar") }
        }
    }
}

@Composable
private fun Progress(index: Int, total: Int) =
    LinearProgressIndicator({ (index + 1f) / total }, Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp))

/** La versión instalada quedó por debajo de la mínima. El timbre sigue sonando. */
@Composable
fun UpdateRequiredScreen(release: AppRelease) = Page("Hay que actualizar") {
    Note("Esta versión de la app ya no es compatible con el timbre de tu casa. Mientras tanto los avisos siguen llegando.")
    UpdateCard(release)
}

@Composable
fun UpdateCard(release: AppRelease) {
    val context = LocalContext.current
    val app = context.app
    val state by app.updater.state.collectAsStateWithLifecycle()
    Column(Modifier.padding(vertical = 8.dp)) {
        Line("Versión ${release.versionName}", release.changelog.ifEmpty { "Hay una versión nueva de la app" })
        (state as? UpdateState.Failed)?.let {
            Text(it.message, Modifier.padding(horizontal = 20.dp), color = MaterialTheme.colorScheme.error)
        }
        val busy = state is UpdateState.Downloading || state is UpdateState.Installing
        WideButton(
            when (val s = state) {
                is UpdateState.Downloading -> "Descargando… ${s.percent} %"
                UpdateState.Installing -> "Instalando…"
                else -> "Actualizar"
            },
            enabled = !busy,
        ) {
            // El permiso para instalar se pide recién en la primera actualización.
            if (!context.packageManager.canRequestPackageInstalls()) {
                context.open(android.content.Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, android.net.Uri.fromParts("package", context.packageName, null)))
            } else app.launchUpdate(release)
        }
    }
}
