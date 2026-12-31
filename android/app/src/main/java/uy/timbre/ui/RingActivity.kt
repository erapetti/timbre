package uy.timbre.ui

import android.Manifest.permission
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.view.KeyEvent
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.getSystemService
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.time.Instant
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import org.webrtc.EglBase
import org.webrtc.RendererCommon
import org.webrtc.SurfaceViewRenderer
import org.webrtc.VideoTrack
import uy.timbre.R
import uy.timbre.app
import uy.timbre.attempt
import uy.timbre.call.CallSession
import uy.timbre.call.Link
import uy.timbre.ring.Live
import uy.timbre.ring.Notices
import uy.timbre.ring.canGo
import uy.timbre.ring.granted

/** Timbre entrante, visita en curso y llamada. Se muestra sobre la pantalla de bloqueo. */
class RingActivity : ComponentActivity() {
    class Request(val visitId: String, val action: String?)

    private val request = MutableStateFlow(Request("", null))
    private var proximity: PowerManager.WakeLock? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT < 27) {
            @Suppress("DEPRECATION")
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        // Al recrearse (por ejemplo al girar) no se repite "Atender".
        request.value = read(intent).let { if (savedInstanceState == null) it else Request(it.visitId, null) }
        proximity = getSystemService<PowerManager>()!!.takeIf { it.isWakeLockLevelSupported(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK) }
            ?.newWakeLock(PowerManager.PROXIMITY_SCREEN_OFF_WAKE_LOCK, "timbre:llamada")
        setContent { TimbreTheme { Surface { Content() } } }
        watchProximity()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        request.value = read(intent)
        showing = request.value.visitId
    }

    override fun onStart() {
        super.onStart()
        showing = request.value.visitId
    }

    override fun onStop() {
        showing = null
        super.onStop()
    }

    private fun read(intent: Intent) = Request(intent.data?.schemeSpecificPart.orEmpty(), intent.data?.fragment)

    /** Subir o bajar el volumen calla el timbre, como en una llamada telefónica. */
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        val ringing = app.visits.live.value.values.any { it.sounding } && app.calls.activeVisit == null
        if (ringing && (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN || keyCode == KeyEvent.KEYCODE_VOLUME_UP)) {
            app.visits.mute()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    /** En una llamada de voz por el auricular, la pantalla se apaga al acercar el teléfono a la cara. */
    private fun watchProximity() = app.scope.launch {
        val lifecycleGone = kotlinx.coroutines.CompletableDeferred<Unit>()
        lifecycle.addObserver(androidx.lifecycle.LifecycleEventObserver { _, e -> if (e == androidx.lifecycle.Lifecycle.Event.ON_DESTROY) lifecycleGone.complete(Unit) })
        @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
        val job = launch {
            app.calls.session.flatMapLatest { it?.state ?: flowOf(null) }.collect { s ->
                val near = s != null && !s.video && s.output?.speaker == false && s.link != Link.ENDED
                proximity?.let { if (near && !it.isHeld) it.acquire(10 * 60_000L) else if (!near && it.isHeld) it.release() }
            }
        }
        lifecycleGone.await()
        job.cancel()
        proximity?.let { if (it.isHeld) it.release() }
    }

    @Composable
    private fun Content() {
        val asked by request.collectAsStateWithLifecycle()
        val live by app.visits.live.collectAsStateWithLifecycle()
        val session by app.calls.session.collectAsStateWithLifecycle()
        val id = session?.state?.value?.visitId ?: asked.visitId
        val visit = live[id]
        var writing by rememberSaveable(asked) { mutableStateOf(asked.action == MESSAGE) }

        // Una visita que este proceso ya no sigue (la notificación sobrevivió a la app): se consulta.
        LaunchedEffect(id) {
            if (id !in app.visits.live.value) app.visits.look(id)
            // Cuando la visita se olvida (terminó hace rato o se desvinculó el teléfono) no queda nada que mostrar.
            app.visits.live.first { id !in it }
            finish()
        }
        val answer = rememberAnswer(id)
        LaunchedEffect(asked, visit != null) {
            if (asked.action == ANSWER && visit != null) {
                request.value = Request(asked.visitId, null)
                answer(false)
            }
        }
        BackHandler(writing) { writing = false }

        val call = session
        when {
            call != null -> key(call) { CallScreen(call) }
            visit == null -> Box(Modifier.fillMaxSize())
            else -> VisitScreen(visit, writing, { writing = it }, answer, ::finish)
        }
    }

    /** Atiende, pidiendo antes los permisos que falten. */
    @Composable
    private fun rememberAnswer(id: String): (Boolean) -> Unit {
        var camera by remember { mutableStateOf(false) }
        val accept: () -> Unit = {
            app.scope.launch { app.visits.accept(id, camera && granted(permission.CAMERA)) }
        }
        val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
            if (result.isEmpty()) return@rememberLauncherForActivityResult // se cerró el diálogo sin responder
            if (granted(permission.RECORD_AUDIO)) accept() else app.visits.note(id, "Sin el permiso del micrófono no se puede atender")
        }
        return { withCamera ->
            camera = withCamera
            val missing = listOfNotNull(permission.RECORD_AUDIO, permission.CAMERA.takeIf { withCamera }).filterNot(::granted)
            if (missing.isEmpty()) accept()
            else {
                app.visits.mute()
                // El diálogo de permisos no se ve sobre el bloqueo.
                val keyguard = getSystemService<KeyguardManager>()!!
                if (keyguard.isKeyguardLocked) keyguard.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
                    override fun onDismissSucceeded() = ask.launch(missing.toTypedArray())
                }) else ask.launch(missing.toTypedArray())
            }
        }
    }

    companion object {
        const val ANSWER = "answer"
        const val MESSAGE = "message"

        /** Visita que está en pantalla. Volver a abrirla cerraría el diálogo de permisos. */
        var showing: String? = null
            private set

        fun intent(context: Context, visitId: String, action: String?): Intent =
            Intent(context, RingActivity::class.java).setData(Uri.fromParts("timbre", visitId, action)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
}

// ───────────────────────── Visita ─────────────────────────

@Composable
private fun VisitScreen(l: Live, writing: Boolean, setWriting: (Boolean) -> Unit, answer: (Boolean) -> Unit, close: () -> Unit) {
    val app = LocalContext.current.app
    val v = l.visit
    val session by app.store.session.collectAsStateWithLifecycle()
    val mine = v.owner?.id == session?.me?.id
    var busy by remember { mutableStateOf(false) }
    val act: (suspend () -> Unit) -> Unit = { block ->
        if (!busy) {
            busy = true
            app.scope.launch { try { block() } finally { busy = false } }
        }
    }
    var now by remember { mutableStateOf(Instant.now()) }
    LaunchedEffect(Unit) { while (true) { delay(1000); now = Instant.now() } }
    val waiting = v.isWaiting && (v.exclusive == null || v.exclusive.id == session?.me?.id)
    val over = v.isFinal || (!waiting && !mine)
    LaunchedEffect(over, l.passed) {
        if (over) delay(4000)
        if (over || l.passed) close()
    }

    Column(
        Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Spacer(Modifier.size(32.dp))
        Box(Modifier.size(120.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primaryContainer), Alignment.Center) {
            Symbol(if (v.isCallRequest) (if (v.isVideo) R.drawable.ic_videocam else R.drawable.ic_phone) else R.drawable.ic_bell, null, Modifier.size(64.dp), MaterialTheme.colorScheme.onPrimaryContainer)
        }
        val title = when {
            over -> outcome(l, mine)
            mine -> if (l.ringAgain) "El visitante sigue esperando" else "Vas a la puerta"
            else -> Notices.title(v).substringAfter(' ').replaceFirstChar(Char::uppercase).takeIf { !v.test } ?: "Prueba del timbre"
        }
        Text(title, Modifier.semantics { heading(); liveRegion = LiveRegionMode.Assertive }, style = MaterialTheme.typography.headlineMedium, textAlign = TextAlign.Center)
        if (!over) {
            v.createdAt?.let { runCatching { Instant.parse(it) }.getOrNull() }?.let { Text(agoText(it, now), color = MaterialTheme.colorScheme.onSurfaceVariant) }
            if (waiting) Notices.subtitle(l)?.let { Text(it, textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        l.notice?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error, textAlign = TextAlign.Center) }
        for (text in l.sent) Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh, shape = RoundedCornerShape(16.dp)) { Text("Le dijeron: «$text»", Modifier.padding(12.dp)) }
        Spacer(Modifier.size(12.dp))

        when {
            over -> TextButton(close) { Text("Cerrar") }
            writing -> Composer(l, busy, { setWriting(false) }, act)
            mine -> {
                Big("Listo, ya atendí", enabled = !busy) { act { app.visits.done(v.id) } }
                FilledTonalButton({ setWriting(true) }, Modifier.fillMaxWidth().heightIn(min = 52.dp)) { Text("Mensaje") }
                TextButton(close) { Text("Ocultar") }
            }
            v.isCallRequest -> {
                Big("Atender", R.drawable.ic_phone, !busy) { answer(v.isVideo) }
                if (v.isVideo) FilledTonalButton({ answer(false) }, Modifier.fillMaxWidth().heightIn(min = 56.dp), enabled = !busy) { Text("Atender sin mi cámara") }
                if (v.exclusive != null) OutlinedButton({ act { app.visits.arriving(v.id) } }, Modifier.fillMaxWidth().heightIn(min = 52.dp), enabled = !busy) { Text("Ya llego") }
                else {
                    if (l.canGo) OutlinedButton({ act { app.visits.going(v.id) } }, Modifier.fillMaxWidth().heightIn(min = 52.dp), enabled = !busy) { Text("Voy") }
                    MessageAndPass(l, busy, setWriting, act)
                }
            }
            else -> {
                if (l.canGo) Big("Voy", enabled = !busy) { act { app.visits.going(v.id) } }
                else Big("Enviar mensaje", enabled = !busy) { setWriting(true) }
                MessageAndPass(l, busy, setWriting, act, message = l.canGo)
            }
        }
    }
}

@Composable
private fun MessageAndPass(l: Live, busy: Boolean, setWriting: (Boolean) -> Unit, act: (suspend () -> Unit) -> Unit, message: Boolean = true) {
    val app = LocalContext.current.app
    if (message) FilledTonalButton({ setWriting(true) }, Modifier.fillMaxWidth().heightIn(min = 52.dp), enabled = !busy) { Text("Mensaje") }
    TextButton({ act { app.visits.pass(l.visit.id) } }, Modifier.fillMaxWidth().heightIn(min = 52.dp), enabled = !busy) { Text("Que atienda otro") }
}

private fun outcome(l: Live, mine: Boolean): String {
    val v = l.visit
    val who = v.owner?.name.orEmpty()
    return when {
        v.test -> "Terminó la prueba"
        v.state == "CANCELLED" -> "El visitante se fue"
        v.state == "EXPIRED" && v.endReason == "declined_by_member" -> "Le pedimos que deje un mensaje"
        v.state == "EXPIRED" -> "Nadie atendió"
        v.isFinal && mine -> if (v.endReason == "connection_lost") "Se cortó la conexión" else "Listo, gracias"
        v.isFinal -> if (who.isEmpty()) "La visita terminó" else "$who atendió"
        v.inCall -> "$who atendió la llamada"
        v.state == "GOING" -> "$who va a la puerta"
        else -> "Le están pidiendo una llamada a ${v.exclusive?.name}"
    }
}

@Composable
private fun Big(text: String, icon: Int? = null, enabled: Boolean = true, onClick: () -> Unit) = Button(onClick, Modifier.fillMaxWidth().heightIn(min = 72.dp), enabled) {
    if (icon != null) Symbol(icon, null, Modifier.padding(end = 12.dp))
    Text(text, style = MaterialTheme.typography.titleLarge)
}

/** Mensajes rápidos y texto libre (8.4). */
@Composable
private fun ColumnScope.Composer(l: Live, busy: Boolean, close: () -> Unit, act: (suspend () -> Unit) -> Unit) {
    val app = LocalContext.current.app
    val id = l.visit.id
    val session by app.store.session.collectAsStateWithLifecycle()
    var text by rememberSaveable { mutableStateOf("") }
    for (m in session?.household?.quickMessages.orEmpty()) {
        if (m.effect == "going" && !l.canGo) continue // no se ofrece a quien está fuera de casa
        FilledTonalButton({ act { if (app.visits.preset(id, m.id)) close() } }, Modifier.fillMaxWidth().heightIn(min = 52.dp), enabled = !busy) { Text(m.text, textAlign = TextAlign.Center) }
    }
    OutlinedTextField(text, { text = it.take(140) }, Modifier.fillMaxWidth(), label = { Text("Escribí un mensaje") }, supportingText = { Text("${text.length}/140") })
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        val ready = text.isNotBlank() && !busy
        Button({ act { if (app.visits.message(id, text.trim(), false)) { text = ""; close() } } }, enabled = ready) { Text("Enviar") }
        OutlinedButton({ act { if (app.visits.message(id, text.trim(), true)) close() } }, enabled = ready) { Text("Enviar y finalizar") }
    }
    TextButton(close) { Text("Volver") }
}

// ───────────────────────── Llamada ─────────────────────────

@Composable
private fun CallScreen(session: CallSession) {
    val context = LocalContext.current
    val app = context.app
    val s by session.state.collectAsStateWithLifecycle()
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(500); now = System.currentTimeMillis() } }
    val max = app.store.session.value?.household?.callMaxS ?: 300
    val elapsed = s.connectedAt?.let { (now - it) / 1000 }
    val left = elapsed?.let { max - it }
    val status = when {
        s.held -> "En espera por otra llamada"
        s.link == Link.CONNECTING -> "Conectando…"
        s.link == Link.UNSTABLE -> "Conexión inestable, reintentando…"
        left != null && left in 0..30 -> "La llamada termina en $left s"
        elapsed != null -> clock(elapsed)
        else -> ""
    }
    BackHandler { (context as? android.app.Activity)?.moveTaskToBack(true) }
    val askCamera = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { if (it) session.camera(true) }

    Box(Modifier.fillMaxSize().background(Color(0xFF101412))) {
        val remote = s.remoteVideo
        if (remote != null) Video(remote, session.egl, Modifier.align(Alignment.Center), fit = true) // sin tamaño fijo: la vista toma el del video, entero
        else Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
            Symbol(R.drawable.ic_person, null, Modifier.size(140.dp), Color(0xFF8AD6C0))
        }
        Column(Modifier.align(Alignment.TopCenter).safeDrawingPadding().padding(16.dp).clip(RoundedCornerShape(16.dp)).background(Color(0x99000000)).padding(horizontal = 20.dp, vertical = 10.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Text("Visitante en la puerta", color = Color.White, style = MaterialTheme.typography.titleMedium)
            Text(status, color = Color.White)
        }
        s.localVideo?.let {
            Video(it, session.egl, Modifier.align(Alignment.TopEnd).safeDrawingPadding().padding(16.dp).padding(top = 72.dp).size(108.dp, 144.dp), fit = false, mirror = s.frontCamera, overlay = true)
        }
        FlowRow(
            Modifier.align(Alignment.BottomCenter).safeDrawingPadding().padding(24.dp),
            horizontalArrangement = Arrangement.spacedBy(14.dp, Alignment.CenterHorizontally), verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Control(if (s.muted) R.drawable.ic_mic_off else R.drawable.ic_mic, if (s.muted) "Activar el micrófono" else "Silenciar el micrófono", s.muted) { session.mute(!s.muted) }
            Outputs(s.outputs, s.output) { app.calls.use(it) }
            Control(if (s.camera) R.drawable.ic_videocam else R.drawable.ic_videocam_off, if (s.camera) "Apagar mi cámara" else "Prender mi cámara", s.camera) {
                if (s.camera) session.camera(false) else if (context.granted(permission.CAMERA)) session.camera(true) else askCamera.launch(permission.CAMERA)
            }
            if (s.camera) Control(R.drawable.ic_flip, "Cambiar de cámara", false, session::flipCamera)
            FilledIconButton(app.calls::hangup, Modifier.size(64.dp), colors = IconButtonDefaults.filledIconButtonColors(Color(0xFFC5281C), Color.White)) { Symbol(R.drawable.ic_call_end, "Colgar", Modifier.size(32.dp)) }
        }
    }
}

@Composable
private fun Control(icon: Int, label: String, active: Boolean, onClick: () -> Unit) = FilledIconButton(
    onClick, Modifier.size(64.dp),
    colors = if (active) IconButtonDefaults.filledIconButtonColors(Color.White, Color.Black) else IconButtonDefaults.filledIconButtonColors(Color(0xFF39423E), Color.White),
) { Symbol(icon, label, Modifier.size(28.dp)) }

/** Con dos salidas alterna; con auriculares o Bluetooth, deja elegir. */
@Composable
private fun Outputs(all: List<uy.timbre.call.AudioOutput>, current: uy.timbre.call.AudioOutput?, use: (uy.timbre.call.AudioOutput) -> Unit) {
    if (all.size < 2) return
    var open by remember { mutableStateOf(false) }
    Box {
        Control(R.drawable.ic_speaker, "Audio: ${current?.name.orEmpty()}. Cambiar", current?.speaker == true) {
            if (all.size == 2) all.firstOrNull { it != current }?.let(use) else open = true
        }
        DropdownMenu(open, { open = false }) {
            for (o in all) DropdownMenuItem({ Text(o.name) }, { open = false; use(o) })
        }
    }
}

@Composable
private fun Video(track: VideoTrack, egl: EglBase, modifier: Modifier, fit: Boolean, mirror: Boolean = false, overlay: Boolean = false) = key(track) {
    val context = LocalContext.current
    val view = remember {
        SurfaceViewRenderer(context).apply {
            init(egl.eglBaseContext, null)
            setScalingType(if (fit) RendererCommon.ScalingType.SCALE_ASPECT_FIT else RendererCommon.ScalingType.SCALE_ASPECT_FILL)
            setEnableHardwareScaler(true)
            if (overlay) setZOrderMediaOverlay(true)
        }
    }
    DisposableEffect(Unit) {
        attempt { track.addSink(view) }
        onDispose {
            attempt { track.removeSink(view) } // la llamada pudo haber liberado la pista
            view.release()
        }
    }
    AndroidView({ view }, modifier) { it.setMirror(mirror) }
}
