package uy.timbre.ui

import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Badge
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.IntentCompat
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import kotlinx.coroutines.delay
import kotlinx.serialization.json.put
import uy.timbre.BuildConfig
import uy.timbre.R
import uy.timbre.app
import uy.timbre.attempt
import uy.timbre.data.HistoryVisit
import uy.timbre.data.Session
import uy.timbre.data.VisitorMessage
import uy.timbre.data.userMessage
import uy.timbre.ring.Place
import uy.timbre.ring.Presence
import uy.timbre.ring.Source
import uy.timbre.ring.Tone

fun Place.describe() = when (presence) {
    Presence.HOME -> "Estás en casa (${if (source == Source.WIFI) "WiFi" else "ubicación"})"
    Presence.AWAY -> "Estás fuera de casa"
    Presence.UNKNOWN -> "No se pudo saber si estás en casa"
}

// ───────────────────────── Inicio ─────────────────────────

@Composable
fun HomeTab(session: Session, bar: @Composable () -> Unit) {
    val context = LocalContext.current
    val app = context.app
    val resumes = rememberResumes()
    val live by app.visits.live.collectAsStateWithLifecycle()
    val release by app.updater.release.collectAsStateWithLifecycle()
    val connected by app.realtime.connected.collectAsStateWithLifecycle()
    var place by remember { mutableStateOf<Place?>(null) }
    var last by remember { mutableStateOf<HistoryVisit?>(null) }
    val active = live.values.firstOrNull { !it.visit.isFinal }
    // Se evalúa al abrir la pantalla y no se envía a ningún lado.
    LaunchedEffect(resumes, session.household) { place = app.sensors.place(session.household) }
    LaunchedEffect(resumes, active == null) { attempt { last = app.api.history().visits.firstOrNull { it.result != "active" } } }

    Page(session.household.displayName ?: "Timbre", bottom = bar) {
        if (active != null) Card(
            onClick = { context.startActivity(RingActivity.intent(context, active.visit.id, null)) },
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
            colors = CardDefaults.cardColors(MaterialTheme.colorScheme.secondaryContainer),
        ) { Line("Hay alguien en la puerta", "Tocá para ver la visita") { Symbol(R.drawable.ic_next, null) } }
        release?.let { UpdateCard(it) }
        if (session.household.paused) Line("El timbre está pausado", "Quien escanea el QR ve que está desactivado") { Symbol(R.drawable.ic_warning, null) }

        Line(place?.describe() ?: "Viendo si estás en casa…", session.household.address)
        if (!connected) Line("Sin conexión con el timbre", "Reintentando…") { CircularProgressIndicator() }
        if (!remember(resumes) { ACCESSES.filterNot { it.optional }.all { it.ok(context) } }) {
            Line("Faltan permisos", "Puede que no te enteres de un timbre. Revisalos en Mi perfil → Diagnóstico.") {
                Symbol(R.drawable.ic_warning, null, tint = MaterialTheme.colorScheme.error)
            }
        }

        Section("No molestar")
        DoNotDisturb(session)

        Section("Última visita")
        last?.let { VisitSummary(it) } ?: Note("Todavía no hubo visitas.")
    }
}

/** "Indefinido" se guarda como una fecha muy lejana: el servidor solo conoce una fecha de fin. */
private val FOREVER: Instant = Instant.parse("2099-01-01T00:00:00Z")

@Composable
private fun DoNotDisturb(session: Session) {
    val app = LocalContext.current.app
    val run = rememberRunner()
    val until = session.me.dndUntil?.let { runCatching { Instant.parse(it) }.getOrNull() }?.takeIf { it.isAfter(Instant.now()) }
    val set: (Instant?) -> Unit = { end ->
        run { app.store.save(app.api.patchMe { put("dnd_until", end?.truncatedTo(ChronoUnit.SECONDS)?.toString()) }) }
    }
    SwitchLine(
        "No me suene el timbre",
        when {
            until == null -> "Te avisa con sonido"
            until >= FOREVER -> "Hasta que lo desactives. Te llegan avisos silenciosos."
            else -> "Hasta: ${whenText(until.toString())}. Te llegan avisos silenciosos."
        },
        until != null, enabled = !run.busy,
    ) { on -> set(if (on) FOREVER else null) }
    FlowRow(Modifier.padding(horizontal = 20.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        val zone = ZoneId.systemDefault()
        val options = listOf<Pair<String, () -> Instant>>(
            "1 hora" to { Instant.now().plus(1, ChronoUnit.HOURS) },
            "Hasta mañana" to { LocalDate.now().plusDays(1).atTime(LocalTime.of(8, 0)).atZone(zone).toInstant() },
            "Una semana" to { Instant.now().plus(7, ChronoUnit.DAYS) },
        )
        for ((label, end) in options) FilterChip(false, { set(end()) }, { Text(label) }, enabled = !run.busy)
    }
}

// ───────────────────────── Historial ─────────────────────────

fun HistoryVisit.describe(): String = when (result) {
    "attended" -> {
        val who = owner?.name
        when (action) {
            "going" -> if (who != null) "$who fue a la puerta" else "Atendida"
            "voice" -> "$who atendió por voz"
            "video" -> "$who atendió por video"
            "message" -> "$who respondió con un mensaje"
            else -> if (who != null) "Atendió $who" else "Atendida"
        }
    }
    "message" -> "Dejó un mensaje"
    "missed" -> if (endReason == "declined_by_member") "Se le pidió que deje un mensaje" else "Timbre perdido"
    "cancelled" -> "El visitante se fue"
    else -> "En curso"
}

@Composable
private fun VisitSummary(v: HistoryVisit) = Line(
    v.describe(),
    listOfNotNull(whenText(v.createdAt), v.callDurationS?.let { "Duró ${clock(it.toLong())}" }, "Horario silencioso".takeIf { v.quiet }).joinToString(" · "),
)

@Composable
fun HistoryTab(session: Session, bar: @Composable () -> Unit, onUnheard: (Int) -> Unit) {
    val app = LocalContext.current.app
    val run = rememberRunner()
    val resumes = rememberResumes()
    var visits by remember { mutableStateOf<List<HistoryVisit>?>(null) }
    var cursor by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    val player = remember { AudioPlayer() }
    DisposableEffect(Unit) { onDispose(player::stop) }

    LaunchedEffect(resumes, attempt) {
        error = null
        try {
            val page = app.api.history()
            visits = page.visits
            cursor = page.nextCursor
            onUnheard(page.unheard)
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            error = e.userMessage()
        }
    }
    fun update(id: String, change: (VisitorMessage) -> VisitorMessage?) {
        visits = visits?.map { v -> v.copy(messages = v.messages.mapNotNull { if (it.id == id) change(it) else it }) }
    }
    val heard: (VisitorMessage) -> Unit = { m ->
        if (!m.heard) run {
            app.api.heard(m.id)
            update(m.id) { it.copy(heard = true) }
            onUnheard(app.api.history().unheard)
        }
    }

    Page("Historial", scroll = false, bottom = bar) {
        val list = visits
        when {
            list == null && error != null -> {
                Note(error!!)
                WideButton("Reintentar") { attempt++ }
            }
            list == null -> CircularProgressIndicator(Modifier.padding(24.dp).align(Alignment.CenterHorizontally))
            list.isEmpty() -> Note("Todavía no hubo visitas. Acá quedan las de los últimos 90 días.")
            else -> LazyColumn(Modifier.weight(1f)) {
                items(list, key = { it.id }) { v ->
                    VisitSummary(v)
                    for (m in v.messages) Message(m, session.me.isAdmin, player, { heard(m) }) {
                        app.api.deleteMessage(m.id)
                        update(m.id) { null }
                    }
                    HorizontalDivider(Modifier.padding(horizontal = 20.dp))
                }
                if (cursor != null) item {
                    TextButton({
                        run {
                            val page = app.api.history(cursor)
                            visits = visits.orEmpty() + page.visits
                            cursor = page.nextCursor
                        }
                    }, Modifier.fillMaxWidth(), enabled = !run.busy) { Text("Ver más") }
                }
            }
        }
    }
}

@Composable
private fun Message(m: VisitorMessage, admin: Boolean, player: AudioPlayer, onHeard: () -> Unit, onDelete: suspend () -> Unit) {
    val app = LocalContext.current.app
    var deleting by remember { mutableStateOf(false) }
    Card(Modifier.padding(start = 20.dp, end = 20.dp, bottom = 12.dp).fillMaxWidth()) {
        Row(Modifier.padding(start = 16.dp, top = 8.dp, bottom = 8.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(whenText(m.createdAt), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (!m.heard) Badge { Text("Nuevo") }
                }
                m.text?.let { Text(it) }
                m.audio?.let { audio ->
                    val playing = player.current == m.id
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        FilledIconButton({
                            if (playing && player.playing) player.pause()
                            else {
                                player.play(m.id, app.api.url(audio.url), app.store.token.orEmpty())
                                onHeard()
                            }
                        }) {
                            if (playing && player.playing) Symbol(R.drawable.ic_pause, "Pausar") else Symbol(R.drawable.ic_play, "Escuchar el mensaje")
                        }
                        ValueSlider(
                            if (playing) player.position else 0f, { if (playing) player.seek(it) }, Modifier.weight(1f).padding(horizontal = 8.dp),
                            enabled = playing, range = 0f..maxOf(0.1f, audio.durationS.toFloat()),
                        )
                        Text(clock(if (playing) player.position.toLong() else Math.round(audio.durationS)))
                    }
                    if (playing) player.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                }
                if (m.audio == null && !m.heard) TextButton(onHeard) { Text("Marcar como leído") }
            }
            if (admin) IconButton({ deleting = true }) { Symbol(R.drawable.ic_delete, "Borrar el mensaje") }
        }
    }
    if (deleting) Confirm("Borrar el mensaje", "Se borra para toda la casa y no se puede recuperar.", "Borrar", { deleting = false }, onDelete)
}

/** Reproduce los mensajes desde el servidor, de a uno. */
private class AudioPlayer {
    var current by mutableStateOf<String?>(null)
        private set
    var playing by mutableStateOf(false)
        private set
    var position by mutableFloatStateOf(0f)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    private var media: MediaPlayer? = null
    private var ready = false
    private val ticker = android.os.Handler(android.os.Looper.getMainLooper())
    private val tick = object : Runnable {
        override fun run() {
            if (playing && ready) media?.let { position = it.currentPosition / 1000f }
            if (playing) ticker.postDelayed(this, 100)
        }
    }

    fun play(id: String, url: String, token: String) {
        if (current == id && ready) {
            media?.start()
            playing = true
            ticker.post(tick)
            return
        }
        stop()
        current = id
        playing = true
        media = MediaPlayer().apply {
            setOnPreparedListener {
                ready = true
                if (playing) it.start()
            }
            setOnCompletionListener {
                this@AudioPlayer.playing = false
                position = 0f
            }
            setOnErrorListener { _, _, _ ->
                error = "No se pudo reproducir el mensaje"
                this@AudioPlayer.playing = false
                ready = false
                true
            }
            runCatching {
                // El token va en un encabezado, nunca en la URL.
                setDataSource(uy.timbre.App.instance, url.toUri(), mapOf("Authorization" to "Bearer $token"))
                prepareAsync()
            }.onFailure { this@AudioPlayer.error = "No se pudo reproducir el mensaje" }
        }
        ticker.post(tick)
    }

    fun pause() {
        if (ready) media?.pause()
        playing = false
    }

    fun seek(seconds: Float) {
        if (!ready) return
        media?.seekTo((seconds * 1000).toInt())
        position = seconds
    }

    fun stop() {
        ticker.removeCallbacks(tick)
        media?.release()
        media = null
        ready = false
        playing = false
        current = null
        position = 0f
        error = null
    }
}

// ───────────────────────── Mi perfil ─────────────────────────

@Composable
fun ProfileTab(session: Session, go: (Screen) -> Unit, bar: @Composable () -> Unit) {
    val app = LocalContext.current.app
    val run = rememberRunner()
    val me = session.me
    Page("Mi perfil", bottom = bar) {
        TextLine("Nombre", me.name, max = 60, check = required, hint = "Solo lo ven las otras personas de la casa") { v ->
            app.store.save(app.api.patchMe { put("display_name", v) })
        }
        SwitchLine("Avisarme cuando no estoy en casa", "Te suena si nadie en casa responde", me.notifyWhenAway, !run.busy) { on ->
            run { app.store.save(app.api.patchMe { put("notify_when_away", on) }) }
        }
        Line("No molestar programado", me.dndSchedule.describe(), onClick = { go(Screen.MY_SCHEDULE) }) { Symbol(R.drawable.ic_next, null) }
        TextLine("Actividad reciente", "${me.recentActivityMin}", number = true, max = 3, suffix = " minutos", check = between(1, 120),
            hint = "En horario silencioso te suena solo si usaste o moviste el teléfono dentro de estos minutos") { v ->
            app.store.save(app.api.patchMe { put("recent_activity_min", v.toInt()) })
        }

        Section("Sonido")
        RingVolumeKeys()
        ToneLine("Timbre", Tone.BELL)
        ToneLine("Llamada", Tone.CALL)
        var volume by remember { mutableIntStateOf(app.store.volume) }
        Line("Volumen", "Sobre el volumen de timbre del teléfono: $volume %") {
            ValueSlider(volume / 100f, { volume = (it * 100).toInt() }, Modifier.widthIn(max = 160.dp), range = 0.1f..1f, onFinished = {
                app.store.volume = volume
                app.ringer.once(Tone.BELL)
            })
        }

        Section("Este teléfono")
        Line("Diagnóstico", "Permisos, conexión y prueba del timbre", onClick = { go(Screen.DIAGNOSTICS) }) { Symbol(R.drawable.ic_next, null) }
        Line("${Build.MANUFACTURER.replaceFirstChar(Char::uppercase)} ${Build.MODEL}", "Android ${Build.VERSION.RELEASE} · Timbre ${BuildConfig.VERSION_NAME}")
    }
}

/** Mientras se prueban los tonos, las teclas de volumen cambian el del timbre. Si no, cambian el multimedia. */
@Composable
private fun RingVolumeKeys() {
    val activity = LocalActivity.current ?: return
    DisposableEffect(activity) {
        val previous = activity.volumeControlStream
        activity.volumeControlStream = AudioManager.STREAM_RING
        onDispose { activity.volumeControlStream = previous }
    }
}

@Composable
private fun ToneLine(title: String, tone: Tone) {
    val context = LocalContext.current
    val store = context.app.store
    var uri by remember { mutableStateOf(if (tone == Tone.BELL) store.toneBell else store.toneCall) }
    val save: (String?) -> Unit = {
        uri = it
        if (tone == Tone.BELL) store.toneBell = it else store.toneCall = it
        context.app.ringer.once(tone)
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val data = result.data ?: return@rememberLauncherForActivityResult
        IntentCompat.getParcelableExtra(data, RingtoneManager.EXTRA_RINGTONE_PICKED_URI, Uri::class.java)?.let { save(it.toString()) }
    }
    val name = remember(uri) {
        uri?.let { runCatching { RingtoneManager.getRingtone(context, it.toUri())?.getTitle(context) }.getOrNull() ?: "Elegido" }
            ?: if (tone == Tone.BELL) "Ding-dong" else "El tono de llamada del teléfono"
    }
    Line(title, name, onClick = {
        context.app.ringer.stop()
        picker.launch(
            android.content.Intent(RingtoneManager.ACTION_RINGTONE_PICKER)
                .putExtra(RingtoneManager.EXTRA_RINGTONE_TYPE, RingtoneManager.TYPE_RINGTONE or RingtoneManager.TYPE_NOTIFICATION)
                .putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_SILENT, false)
                .putExtra(RingtoneManager.EXTRA_RINGTONE_SHOW_DEFAULT, false)
                .putExtra(RingtoneManager.EXTRA_RINGTONE_EXISTING_URI, uri?.toUri()))
    }) {
        if (uri != null) TextButton({ save(null) }) { Text("Original") }
        else IconButton({ context.app.ringer.once(tone) }) { Symbol(R.drawable.ic_play, "Escuchar el tono") }
    }
}

// ───────────────────────── Diagnóstico ─────────────────────────

@Composable
fun DiagnosticsScreen(session: Session, back: () -> Unit) {
    val context = LocalContext.current
    val app = context.app
    val run = rememberRunner()
    val resumes = rememberResumes()
    val live by app.visits.live.collectAsStateWithLifecycle()
    val connected by app.realtime.connected.collectAsStateWithLifecycle()
    var place by remember { mutableStateOf<Place?>(null) }
    var activity by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(resumes) {
        place = app.sensors.place(session.household)
        while (true) {
            activity = app.sensors.recentActivity(session.me.recentActivityMin)
            delay(5000)
        }
    }
    Page("Diagnóstico", back) {
        WideButton("Probar timbre", enabled = !run.busy) { run { app.api.testRing() } }
        Section("Estado")
        Line("Conexión con el timbre", if (connected) "Conectado" else "Sin conexión")
        if (!app.pushConfigured) Line("Avisos con la app cerrada", "Esta versión se compiló sin Firebase: solo suena con la app abierta") {
            Symbol(R.drawable.ic_warning, null, tint = MaterialTheme.colorScheme.error)
        }
        // `live` hace que se actualice al recibir un timbre.
        val pushes = remember(live, resumes) { Triple(app.store.lastPushAt, app.store.lastPushKind, app.store.lastRingLatencyMs) }
        Line("Último aviso recibido", if (pushes.first == 0L) "Ninguno todavía" else "${whenText(Instant.ofEpochMilli(pushes.first).toString())} (${pushes.second})")
        Line("Demora del último timbre", if (pushes.third == 0L) "Sin datos" else "%.1f s".format(pushes.third / 1000.0))
        Line("Presencia", place?.describe() ?: "Buscando…")
        val silenced = remember(resumes) { app.sensors.systemSilenced() }
        Line("Sonido del teléfono", if (silenced) "En silencio o No molestar: el timbre no va a sonar" else "El timbre puede sonar")
        Line("En horario silencioso", activity?.let { "Te sonaría ahora: $it" } ?: "No te sonaría ahora: no hay actividad reciente")
        if (!app.sensors.hasUsageAccess()) Note("Sin el acceso «Uso de apps», en horario silencioso puede que no suene aunque estés usando el teléfono.")
        Section("Permisos")
        AccessList()
        VendorHelp()
    }
}
