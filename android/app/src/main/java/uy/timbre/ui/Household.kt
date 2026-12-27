package uy.timbre.ui

import android.Manifest.permission
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.view.MotionEvent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TimeInput
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import java.time.ZoneId
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import org.osmdroid.tileprovider.tilesource.TileSourceFactory
import org.osmdroid.util.GeoPoint
import org.osmdroid.views.CustomZoomButtonsController
import org.osmdroid.views.MapView
import org.osmdroid.views.overlay.Marker
import org.osmdroid.views.overlay.Polygon
import uy.timbre.R
import uy.timbre.app
import uy.timbre.data.AppJson
import uy.timbre.data.Household
import uy.timbre.data.Invite
import uy.timbre.data.Member
import uy.timbre.data.Members
import uy.timbre.data.Profile
import uy.timbre.data.QuickMessage
import uy.timbre.data.Range
import uy.timbre.data.Schedule
import uy.timbre.data.Wifi
import uy.timbre.ring.granted

fun JsonObjectBuilder.put(key: String, schedule: Schedule?) {
    put(key, AppJson.encodeToJsonElement(schedule))
}

@Composable
fun HouseholdTab(h: Household, go: (Screen) -> Unit, bar: @Composable () -> Unit) {
    val app = LocalContext.current.app
    val run = rememberRunner()
    suspend fun patch(change: JsonObjectBuilder.() -> Unit) = app.store.save(household = app.api.patchHousehold(change))
    val open: @Composable () -> Unit = { Symbol(R.drawable.ic_next, null) }

    @Composable
    fun flag(title: String, detail: String?, key: String, value: Boolean, enabled: Boolean = true) =
        SwitchLine(title, detail, value, enabled && !run.busy) { on -> run { patch { put(key, on) } } }

    @Composable
    fun seconds(title: String, key: String, value: Int, min: Int, max: Int, hint: String) =
        TextLine(title, "$value", number = true, max = 3, suffix = " segundos", hint = hint, check = between(min, max)) { v -> patch { put(key, v.toInt()) } }

    Page("Hogar", bottom = bar) {
        Line("Código QR", "Verlo, imprimirlo o cambiarlo", onClick = { go(Screen.QR) }, trailing = open)
        Line("Miembros", "Invitar y administrar", onClick = { go(Screen.MEMBERS) }, trailing = open)
        flag("Pausar el timbre", "Quien escanea el QR ve que está desactivado", "paused", h.paused)

        Section("Lo que ve el visitante")
        TextLine("Dirección", h.address, check = required) { v -> patch { put("address_line", v) } }
        TextLine("Nombre de la casa", h.displayName.orEmpty(), max = 120, hint = "Por ejemplo, Familia Pérez. Opcional.") { v -> patch { put("display_name", v.ifEmpty { null }) } }
        TextLine("Nota", h.visitorNote.orEmpty(), max = 200, hint = "Por ejemplo, Dejar paquetes en la portería. Opcional.") { v -> patch { put("visitor_note", v.ifEmpty { null }) } }

        Section("Saber quién está en casa")
        Line("Redes WiFi", if (h.wifi.isEmpty()) "Ninguna" else h.wifi.joinToString { it.label ?: it.ssid }, onClick = { go(Screen.WIFI) }, trailing = open)
        Line("Ubicación", if (h.lat == null) "Sin definir" else "Radio de ${h.radiusM} m", onClick = { go(Screen.LOCATION) }, trailing = open)

        Section("Llamadas y mensajes")
        flag("Permitir llamadas", null, "allow_calls", h.allowCalls)
        flag("Permitir videollamadas", null, "allow_video", h.allowVideo, h.allowCalls)
        flag("Permitir mensajes de voz", "Cuando nadie atiende", "allow_voice_messages", h.allowVoiceMessages)
        seconds("Duración de los mensajes de voz", "voice_message_max_s", h.voiceMessageMaxS, 5, 120, "Entre 5 y 120 segundos")
        Line("Mensajes rápidos", "${h.quickMessages.size} mensajes", onClick = { go(Screen.QUICK_MESSAGES) }, trailing = open)

        Section("Horarios y tiempos")
        Line("Horario silencioso", h.quietHours.describe(), onClick = { go(Screen.QUIET_HOURS) }, trailing = open)
        seconds("Avisar también a quienes están afuera", "phase1_timeout_s", h.phase1TimeoutS, 5, 120, "Cuánto se espera a quienes están en casa")
        seconds("Esperar la respuesta de los teléfonos", "ack_window_s", h.ackWindowS, 3, 60, "Si en este tiempo a nadie le suena, se avisa a todos")
        seconds("Dar la visita por perdida", "visit_timeout_s", h.visitTimeoutS, 30, 600, "Después el visitante puede dejar un mensaje")
    }
}

// ───────────────────────── WiFi ─────────────────────────

@Composable
fun AddCurrentWifi() {
    val context = LocalContext.current
    val app = context.app
    val run = rememberRunner()
    val messages = LocalMessages.current
    val add: () -> Unit = {
        run {
            val wifi = app.sensors.currentWifi()
            if (wifi == null) messages.showSnackbar("No se pudo leer la red. Revisá que el WiFi y la ubicación estén encendidos.")
            else {
                app.api.addWifi(wifi.first, wifi.second, null)
                app.store.save(household = app.api.household())
            }
        }
    }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { if (it.values.any { ok -> ok }) add() }
    WideButton("Estoy en el WiFi de casa: usar esta red", enabled = !run.busy) {
        // Android solo muestra el nombre de la red con permiso de ubicación.
        if (context.granted(permission.ACCESS_FINE_LOCATION)) add() else ask.launch(arrayOf(permission.ACCESS_FINE_LOCATION, permission.ACCESS_COARSE_LOCATION))
    }
}

@Composable
fun WifiScreen(h: Household, back: () -> Unit) {
    val app = LocalContext.current.app
    var renaming by remember { mutableStateOf<Wifi?>(null) }
    var deleting by remember { mutableStateOf<Wifi?>(null) }
    suspend fun reload() = app.store.save(household = app.api.household())
    Page("Redes WiFi", back) {
        Note("Con el teléfono conectado a una de estas redes, el timbre sabe que esa persona está en casa. Si tenés repetidores o una red de 5 GHz, conectate a cada una y agregala.")
        for (w in h.wifi) Line(w.label ?: w.ssid, "${w.ssid} · ${w.bssid ?: "cualquier equipo"}", onClick = { renaming = w }) {
            IconButton({ deleting = w }) { Symbol(R.drawable.ic_delete, "Eliminar ${w.label ?: w.ssid}") }
        }
        AddCurrentWifi()
    }
    renaming?.let { w ->
        TextDialog("Nombre de la red", w.label.orEmpty(), 60, hint = "Por ejemplo, Repetidor del fondo", onClose = { renaming = null }) { v ->
            app.api.renameWifi(w.id, v.ifEmpty { null })
            reload()
        }
    }
    deleting?.let { w ->
        Confirm("Eliminar la red", "${w.label ?: w.ssid} deja de contar como estar en casa.", "Eliminar", { deleting = null }) {
            app.api.deleteWifi(w.id)
            reload()
        }
    }
}

// ───────────────────────── Ubicación ─────────────────────────

@Composable
fun LocationScreen(h: Household, back: (() -> Unit)?, onSaved: () -> Unit = { back?.invoke() }) {
    val context = LocalContext.current
    val app = context.app
    val run = rememberRunner()
    val messages = LocalMessages.current
    var lat by rememberSaveable { mutableStateOf(h.lat) }
    var lng by rememberSaveable { mutableStateOf(h.lng) }
    var radius by rememberSaveable { mutableIntStateOf(h.radiusM) }
    val here: () -> Unit = {
        run {
            val found = app.sensors.location()
            if (found == null) messages.showSnackbar("No se pudo obtener la ubicación. Tocá el mapa para marcar la casa.")
            else {
                lat = found.latitude
                lng = found.longitude
            }
        }
    }
    val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { if (it.values.any { ok -> ok }) here() }
    val locate: () -> Unit = {
        if (context.granted(permission.ACCESS_FINE_LOCATION)) here() else ask.launch(arrayOf(permission.ACCESS_FINE_LOCATION, permission.ACCESS_COARSE_LOCATION))
    }
    LaunchedEffect(Unit) { if (lat == null) locate() }

    Page("Ubicación de la casa", back, scroll = false) {
        Note("Tocá el mapa o arrastrá el pin hasta la casa. Dentro del círculo se considera que estás en casa.")
        HouseMap(lat, lng, radius, Modifier.weight(1f).fillMaxWidth().clipToBounds()) { a, b ->
            lat = a
            lng = b
        }
        Text("© colaboradores de OpenStreetMap", Modifier.padding(horizontal = 20.dp), style = MaterialTheme.typography.labelSmall)
        Line("Radio: $radius m") { Slider(radius.toFloat(), { radius = (it / 10).toInt() * 10 }, Modifier.size(width = 200.dp, height = 48.dp), valueRange = 20f..500f) }
        Row(Modifier.padding(horizontal = 20.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(locate, enabled = !run.busy) { Text("Usar mi ubicación") }
        }
        WideButton("Guardar", enabled = lat != null && !run.busy) {
            run {
                app.store.save(household = app.api.patchHousehold {
                    put("geo_lat", lat)
                    put("geo_lng", lng)
                    put("geo_radius_m", maxOf(20, radius))
                })
                onSaved()
            }
        }
    }
}

@Composable
private fun HouseMap(lat: Double?, lng: Double?, radius: Int, modifier: Modifier, onMove: (Double, Double) -> Unit) {
    val context = LocalContext.current
    val map = remember {
        MapView(context).apply {
            setTileSource(TileSourceFactory.MAPNIK)
            setMultiTouchControls(true)
            zoomController.setVisibility(CustomZoomButtonsController.Visibility.SHOW_AND_FADEOUT)
            minZoomLevel = 4.0
            controller.setZoom(13.0)
            controller.setCenter(GeoPoint(-34.9011, -56.1645)) // Montevideo, hasta saber dónde está la casa
        }
    }
    val circle = remember {
        Polygon(map).apply {
            fillPaint.color = Color.argb(50, 27, 107, 90)
            outlinePaint.color = Color.rgb(27, 107, 90)
            outlinePaint.strokeWidth = 4f
            setOnClickListener { _, _, _ -> false }
        }
    }
    val marker = remember {
        Marker(map).apply {
            isDraggable = true
            setAnchor(Marker.ANCHOR_CENTER, Marker.ANCHOR_BOTTOM)
            setInfoWindow(null)
            title = "La casa"
            setOnMarkerDragListener(object : Marker.OnMarkerDragListener {
                override fun onMarkerDragStart(m: Marker) = Unit
                override fun onMarkerDrag(m: Marker) = Unit
                override fun onMarkerDragEnd(m: Marker) = onMove(m.position.latitude, m.position.longitude)
            })
        }
    }
    val tap = remember {
        object : org.osmdroid.views.overlay.Overlay() {
            override fun onSingleTapConfirmed(e: MotionEvent, view: MapView): Boolean {
                val p = view.projection.fromPixels(e.x.toInt(), e.y.toInt())
                onMove(p.latitude, p.longitude)
                return true
            }
        }
    }
    DisposableEffect(Unit) {
        map.onResume()
        onDispose {
            map.onPause()
            map.onDetach()
        }
    }
    var centered by remember { mutableStateOf(false) }
    AndroidView({ map }, modifier) { view ->
        view.overlays.clear()
        view.overlays += tap
        if (lat != null && lng != null) {
            val point = GeoPoint(lat, lng)
            circle.points = Polygon.pointsAsCircle(point, radius.toDouble())
            marker.position = point
            view.overlays += circle
            view.overlays += marker
            if (!centered) {
                view.controller.setZoom(18.0)
                view.controller.setCenter(point)
                centered = true
            }
        }
        view.invalidate()
    }
}

// ───────────────────────── Miembros ─────────────────────────

@Composable
fun MembersScreen(me: Profile, back: () -> Unit) {
    val app = LocalContext.current.app
    val run = rememberRunner()
    var data by remember { mutableStateOf<Members?>(null) }
    var selected by remember { mutableStateOf<Member?>(null) }
    var invite by remember { mutableStateOf<Invite?>(null) }
    var asking by remember { mutableStateOf<Pair<String, suspend () -> Unit>?>(null) }
    suspend fun reload() {
        data = app.api.members()
    }
    LaunchedEffect(Unit) { run { reload() } }

    Page("Miembros", back) {
        val d = data
        if (d == null) {
            if (run.busy) CircularProgressIndicator(Modifier.padding(24.dp).align(Alignment.CenterHorizontally)) else WideButton("Reintentar") { run { reload() } }
            return@Page
        }
        for (m in d.members) {
            val state = when {
                m.status == "disabled" -> "Dado de baja"
                m.device == null -> "Sin teléfono vinculado"
                m.device.status == "stale" -> "No le están llegando los avisos"
                else -> listOfNotNull(m.device.model, m.device.lastSeenAt?.let { "visto: ${whenText(it)}" }).joinToString(" · ")
            }
            Line(m.name + (if (m.id == me.id) " (vos)" else ""), (if (m.role == "admin") "Administra · " else "") + state, onClick = { selected = m }) { Symbol(R.drawable.ic_next, null) }
        }
        WideButton("Invitar a alguien", enabled = !run.busy) { run { invite = app.api.invite("member"); reload() } }
        TextButton({ run { invite = app.api.invite("admin"); reload() } }, Modifier.padding(horizontal = 12.dp), enabled = !run.busy) { Text("Invitar como administrador") }
        if (d.invites.isNotEmpty()) Section("Invitaciones pendientes")
        for (i in d.invites) Line(
            i.code, listOfNotNull(if (i.role == "admin") "Administrador" else null, i.memberId?.let { id -> "Para ${d.members.find { it.id == id }?.name}" }, "Vence: ${whenText(i.expiresAt)}").joinToString(" · "),
            onClick = { invite = i },
        ) {
            IconButton({ asking = "Anular la invitación ${i.code}" to { app.api.deleteInvite(i.id); reload() } }) { Symbol(R.drawable.ic_delete, "Anular la invitación") }
        }
    }

    invite?.let { InviteDialog(it) { invite = null } }
    selected?.let { m ->
        var renaming by remember { mutableStateOf(false) }
        val act: (String, suspend () -> Unit) -> Unit = { text, block ->
            selected = null
            asking = text to { block(); reload(); app.sync() }
        }
        if (renaming) TextDialog("Nombre", m.name, 60, check = required, onClose = { selected = null }) { v ->
            app.api.patchMember(m.id) { put("display_name", v) }
            reload()
            app.sync()
        } else AlertDialog(
            onDismissRequest = { selected = null },
            title = { Text(m.name) },
            text = {
                Column {
                    if (m.status == "disabled") {
                        TextButton({ act("Reactivar a ${m.name}") { app.api.patchMember(m.id) { put("status", "active") } } }) { Text("Reactivar") }
                    } else {
                        TextButton({ renaming = true }) { Text("Cambiar el nombre") }
                        if (m.role == "admin") TextButton({ act("Quitarle la administración a ${m.name}") { app.api.patchMember(m.id) { put("role", "member") } } }) { Text("Quitar como administrador") }
                        else TextButton({ act("Que ${m.name} administre el hogar") { app.api.patchMember(m.id) { put("role", "admin") } } }) { Text("Hacer administrador") }
                        TextButton({ selected = null; run { invite = app.api.invite(m.role, m.id); reload() } }) { Text("Vincular un teléfono nuevo") }
                        if (m.device != null) TextButton({ act("Desvincular el teléfono de ${m.name}") { app.api.revokeDevice(m.id) } }) { Text("Desvincular su teléfono") }
                        TextButton({ act("Dar de baja a ${m.name}") { app.api.removeMember(m.id) } }) { Text("Dar de baja", color = MaterialTheme.colorScheme.error) }
                    }
                }
            },
            confirmButton = { TextButton({ selected = null }) { Text("Cerrar") } },
        )
    }
    asking?.let { (text, block) -> Confirm("¿Seguro?", "$text.", "Confirmar", { asking = null }, block) }
}

@Composable
private fun InviteDialog(invite: Invite, onClose: () -> Unit) {
    val context = LocalContext.current
    val url = invite.url ?: "${uy.timbre.BuildConfig.BASE_URL}/app#invite=${invite.code}"
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text("Invitación") },
        text = {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
                QrImage(url, Modifier.size(220.dp))
                Text(invite.code, style = MaterialTheme.typography.headlineMedium, fontFamily = FontFamily.Monospace)
                Text("Vale 24 horas y para un solo teléfono. En la app: Vincular este teléfono.")
            }
        },
        confirmButton = {
            TextButton({
                val text = "Te invito al timbre de casa. Instalá la app desde $url y vinculala con el código ${invite.code} (vence en 24 horas)."
                context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null))
            }) { Text("Compartir") }
        },
        dismissButton = { TextButton(onClose) { Text("Cerrar") } },
    )
}

// ───────────────────────── QR ─────────────────────────

@Composable
fun QrImage(text: String, modifier: Modifier) {
    val bitmap = remember(text) { QrPoster.matrix(text).let { m ->
        Bitmap.createBitmap(m.width, m.height, Bitmap.Config.RGB_565).apply {
            for (x in 0 until m.width) for (y in 0 until m.height) setPixel(x, y, if (m[x, y]) Color.BLACK else Color.WHITE)
        }.asImageBitmap()
    } }
    Image(bitmap, "Código QR", modifier.background(androidx.compose.ui.graphics.Color.White).padding(12.dp), filterQuality = androidx.compose.ui.graphics.FilterQuality.None)
}

@Composable
fun QrScreen(h: Household, back: () -> Unit) {
    val context = LocalContext.current
    val app = context.app
    var small by rememberSaveable { mutableStateOf(true) }
    var rotating by remember { mutableStateOf(false) }
    Page("Código QR", back) {
        val url = h.qrUrl
        if (url == null) {
            val run = rememberRunner()
            LaunchedEffect(Unit) { run { app.store.save(household = app.api.household()) } }
            CircularProgressIndicator(Modifier.padding(24.dp))
            return@Page
        }
        QrImage(url, Modifier.padding(20.dp).size(260.dp).align(Alignment.CenterHorizontally))
        Note("Pegalo en la puerta. Quien lo escanea puede tocar el timbre sin instalar nada.")
        FlowRow(Modifier.padding(horizontal = 20.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(small, { small = true }, { Text("A6 (postal)") })
            FilterChip(!small, { small = false }, { Text("A5 (media hoja)") })
        }
        WideButton("Imprimir") { QrPoster.print(context, h, small) }
        OutlinedButton({ QrPoster.share(context, h, small) }, Modifier.fillMaxWidth().padding(horizontal = 20.dp)) { Text("Compartir el PDF") }
        HorizontalDivider(Modifier.padding(vertical = 16.dp))
        Line("Cambiar el QR", "Si alguien lo está usando mal. El impreso deja de servir.", onClick = { rotating = true })
    }
    if (rotating) Confirm("Cambiar el QR", "El QR impreso dejará de funcionar. Vas a tener que imprimir el nuevo.", "Cambiar", { rotating = false }) {
        app.api.rotateQr()
        app.store.save(household = app.api.household())
    }
}

// ───────────────────────── Mensajes rápidos ─────────────────────────

private val EFFECTS = listOf(
    "none" to "Solo lo muestra", "going" to "Avisa que vas a la puerta", "leave_message" to "Le pide que deje un mensaje", "finish" to "Termina la visita",
)

@Composable
fun QuickMessagesScreen(h: Household, back: () -> Unit) {
    val app = LocalContext.current.app
    var editing by remember { mutableStateOf<QuickMessage?>(null) }
    suspend fun save(list: List<QuickMessage>) =
        app.store.save(household = app.api.patchHousehold { put("quick_messages", AppJson.encodeToJsonElement(list)) })
    Page("Mensajes rápidos", back) {
        Note("Respuestas de un toque que se muestran en el celular del visitante.")
        for (m in h.quickMessages) Line(m.text, EFFECTS.toMap()[m.effect], onClick = { editing = m })
        WideButton("Agregar") { editing = QuickMessage("m${System.currentTimeMillis()}", "", "none") }
    }
    editing?.let { m ->
        val run = rememberRunner()
        val exists = h.quickMessages.any { it.id == m.id }
        var text by remember { mutableStateOf(m.text) }
        var effect by remember { mutableStateOf(m.effect) }
        AlertDialog(
            onDismissRequest = { editing = null },
            title = { Text(if (exists) "Editar mensaje" else "Mensaje nuevo") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    androidx.compose.material3.OutlinedTextField(text, { text = it.take(140) }, Modifier.fillMaxWidth(), label = { Text("Texto") }, supportingText = { Text("${text.length}/140") })
                    for ((id, label) in EFFECTS) FilterChip(effect == id, { effect = id }, { Text(label) })
                    if (exists) TextButton({ run { save(h.quickMessages.filter { it.id != m.id }); editing = null } }) { Text("Eliminar", color = MaterialTheme.colorScheme.error) }
                }
            },
            confirmButton = {
                TextButton({
                    run {
                        val next = QuickMessage(m.id, text.trim(), effect)
                        save(if (exists) h.quickMessages.map { if (it.id == m.id) next else it } else h.quickMessages + next)
                        editing = null
                    }
                }, enabled = text.isNotBlank() && !run.busy) { Text("Guardar") }
            },
            dismissButton = { TextButton({ editing = null }) { Text("Cancelar") } },
        )
    }
}

// ───────────────────────── Franjas horarias ─────────────────────────

private val DAYS = listOf("L", "M", "X", "J", "V", "S", "D")
private val DAY_NAMES = listOf("lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo")

private fun Range.describe(): String {
    val which = when (days.sorted()) {
        (1..7).toList() -> "Todos los días"
        (1..5).toList() -> "Lunes a viernes"
        listOf(6, 7) -> "Fines de semana"
        else -> days.sorted().joinToString { DAY_NAMES[it - 1] }.replaceFirstChar(Char::uppercase)
    }
    return "$which, de $start a $end"
}

fun Schedule?.describe(): String = if (this == null || !enabled || ranges.isEmpty()) "Desactivado" else ranges.joinToString("\n") { it.describe() }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ScheduleScreen(title: String, help: String, value: Schedule?, back: () -> Unit, onSave: suspend (Schedule?) -> Unit) {
    val run = rememberRunner()
    val current = value ?: Schedule(false, ZoneId.systemDefault().id, listOf(Range((1..7).toList(), "22:00", "08:00")))
    var editing by remember { mutableStateOf<Int?>(null) }
    val save: (Schedule) -> Unit = { next -> run { onSave(next) } }
    Page(title, back) {
        Note(help)
        SwitchLine("Activado", null, current.enabled, !run.busy) { save(current.copy(enabled = it)) }
        current.ranges.forEachIndexed { i, r ->
            Line(r.describe(), if (r.start >= r.end) "Termina al día siguiente" else null, onClick = { editing = i }) {
                IconButton({ save(current.copy(ranges = current.ranges - r, enabled = current.enabled && current.ranges.size > 1)) }, enabled = !run.busy) { Symbol(R.drawable.ic_delete, "Eliminar la franja") }
            }
        }
        WideButton("Agregar una franja") { editing = current.ranges.size }
    }
    editing?.let { i ->
        val r = current.ranges.getOrNull(i) ?: Range((1..7).toList(), "22:00", "08:00")
        var days by remember { mutableStateOf(r.days.toSet()) }
        val start = rememberTimePickerState(r.start.take(2).toInt(), r.start.takeLast(2).toInt(), true)
        val end = rememberTimePickerState(r.end.take(2).toInt(), r.end.takeLast(2).toInt(), true)
        AlertDialog(
            onDismissRequest = { editing = null },
            title = { Text("Franja horaria") },
            text = {
                Column {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        DAYS.forEachIndexed { d, label -> FilterChip(d + 1 in days, { days = if (d + 1 in days) days - (d + 1) else days + (d + 1) }, { Text(label) }) }
                    }
                    Text("Desde", Modifier.padding(top = 12.dp))
                    TimeInput(start)
                    Text("Hasta")
                    TimeInput(end)
                }
            },
            confirmButton = {
                TextButton({
                    val next = Range(days.sorted(), "%02d:%02d".format(start.hour, start.minute), "%02d:%02d".format(end.hour, end.minute))
                    save(current.copy(enabled = true, ranges = if (i < current.ranges.size) current.ranges.toMutableList().also { it[i] = next } else current.ranges + next))
                    editing = null
                }, enabled = days.isNotEmpty()) { Text("Guardar") }
            },
            dismissButton = { TextButton({ editing = null }) { Text("Cancelar") } },
        )
    }
}
