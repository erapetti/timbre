package uy.timbre.call

import android.content.Context
import android.util.Log
import java.util.concurrent.Executors
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.webrtc.AudioTrack
import org.webrtc.Camera2Enumerator
import org.webrtc.CameraVideoCapturer
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnection.IceConnectionState
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.RtpSender
import org.webrtc.RtpTransceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoSource
import org.webrtc.VideoTrack
import uy.timbre.attempt
import uy.timbre.data.IceServer
import uy.timbre.data.text

enum class Link { CONNECTING, CONNECTED, UNSTABLE, ENDED }

data class CallState(
    val visitId: String,
    /** Hay video en la llamada: el del visitante o el propio. */
    val video: Boolean,
    val link: Link = Link.CONNECTING,
    val connectedAt: Long? = null,
    val muted: Boolean = false,
    /** Una llamada telefónica tomó el audio (8.5). */
    val held: Boolean = false,
    val camera: Boolean = false,
    val frontCamera: Boolean = true,
    val remoteVideo: VideoTrack? = null,
    val localVideo: VideoTrack? = null,
    val outputs: List<AudioOutput> = emptyList(),
    val output: AudioOutput? = null,
)

/**
 * Conexión WebRTC con el visitante. Él crea la primera oferta; después cualquiera puede renegociar
 * y, si las dos puntas ofrecen a la vez, cede el visitante (backend/docs/EVENTOS.md).
 */
class CallSession(
    private val context: Context,
    private val scope: CoroutineScope,
    visitId: String,
    video: Boolean,
    ice: List<IceServer>,
    camera: Boolean,
    private val sendSignal: (kind: String, data: JsonObject) -> Unit,
    private val onConnected: () -> Unit,
    private val onLost: () -> Unit,
) {
    private val current = MutableStateFlow(CallState(visitId, video))
    val state: StateFlow<CallState> = current
    val egl: EglBase = EglBase.create()

    /** WebRTC se maneja desde un solo hilo, que no es el principal: crear la conexión y la cámara bloquea. */
    private val executor = Executors.newSingleThreadExecutor { Thread(it, "webrtc") }
    private val dispatcher = executor.asCoroutineDispatcher()
    private val negotiation = Mutex()
    private var lostTimer: Job? = null

    private lateinit var factory: PeerConnectionFactory
    private var pc: PeerConnection? = null
    private var audioTrack: AudioTrack? = null
    private var capture: Capture? = null
    private val earlyCandidates = mutableListOf<IceCandidate>()
    @Volatile private var ended = false

    private class Capture(val capturer: CameraVideoCapturer, val helper: SurfaceTextureHelper, val source: VideoSource, val track: VideoTrack, val sender: RtpSender?)

    init {
        rtc {
            open(ice)
            if (camera) startCamera()
        }
    }

    private fun rtc(block: suspend () -> Unit) = scope.launch(dispatcher) {
        if (ended) return@launch
        try {
            block()
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            // Una señal vieja o inválida no corta la llamada; si no conecta, el servidor reintenta a los 20 s.
            Log.w("Timbre", "Falló una operación de WebRTC", e)
        }
    }

    private fun open(ice: List<IceServer>) {
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context.applicationContext).createInitializationOptions())
        factory = PeerConnectionFactory.builder()
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
            .createPeerConnectionFactory()
        val servers = ice.map { s ->
            PeerConnection.IceServer.builder(s.urls).apply {
                s.username?.let(::setUsername)
                s.credential?.let(::setPassword)
            }.createIceServer()
        }
        val config = PeerConnection.RTCConfiguration(servers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY // cambio de WiFi a datos
        }
        pc = factory.createPeerConnection(config, Observer())
        val track = factory.createAudioTrack("audio", factory.createAudioSource(MediaConstraints()))
        audioTrack = track
        applyAudio()
        pc?.addTrack(track, listOf(STREAM))
    }

    // ───────── Señalización ─────────

    fun onSignal(kind: String, data: JsonObject?) {
        if (data == null) return
        rtc {
            val p = pc ?: return@rtc
            when (kind) {
                "ice" -> {
                    val candidate = IceCandidate(data.text("sdpMid"), data.text("sdpMLineIndex")?.toIntOrNull() ?: 0, data.text("candidate") ?: return@rtc)
                    if (p.remoteDescription == null) earlyCandidates += candidate else p.addIceCandidate(candidate)
                }
                "offer" -> negotiation.withLock {
                    if (p.signalingState() == PeerConnection.SignalingState.HAVE_LOCAL_OFFER) return@withLock // cede el visitante
                    p.setRemote(SessionDescription(SessionDescription.Type.OFFER, data.text("sdp")))
                    flushCandidates(p)
                    val answer = p.create(offer = false)
                    p.setLocal(answer)
                    sendDescription("answer", answer)
                }
                "answer" -> negotiation.withLock {
                    if (p.signalingState() != PeerConnection.SignalingState.HAVE_LOCAL_OFFER) return@withLock
                    p.setRemote(SessionDescription(SessionDescription.Type.ANSWER, data.text("sdp")))
                    flushCandidates(p)
                }
            }
        }
    }

    private fun flushCandidates(p: PeerConnection) {
        earlyCandidates.forEach(p::addIceCandidate)
        earlyCandidates.clear()
    }

    /** Al prender o apagar la cámara. La primera oferta siempre es del visitante. */
    private fun renegotiate() = rtc {
        val p = pc ?: return@rtc
        negotiation.withLock {
            if (p.remoteDescription == null || p.signalingState() != PeerConnection.SignalingState.STABLE) return@withLock
            val offer = p.create(offer = true)
            if (p.signalingState() != PeerConnection.SignalingState.STABLE) return@withLock
            p.setLocal(offer)
            sendDescription("offer", offer)
        }
    }

    private fun sendDescription(type: String, sdp: SessionDescription) = sendSignal(type, buildJsonObject {
        put("type", type)
        put("sdp", sdp.description)
    })

    private inner class Observer : PeerConnection.Observer {
        override fun onIceCandidate(c: IceCandidate) = sendSignal("ice", buildJsonObject {
            put("candidate", c.sdp)
            put("sdpMid", c.sdpMid)
            put("sdpMLineIndex", c.sdpMLineIndex)
        })

        override fun onIceConnectionChange(s: IceConnectionState) {
            scope.launch { if (!ended) onIce(s) }
        }

        override fun onRenegotiationNeeded() {
            renegotiate()
        }

        override fun onTrack(transceiver: RtpTransceiver) {
            val track = transceiver.receiver.track() as? VideoTrack ?: return
            current.update { it.copy(remoteVideo = track, video = true) }
        }

        override fun onRemoveTrack(receiver: RtpReceiver) {
            if (receiver.track() is VideoTrack) current.update { it.copy(remoteVideo = null) }
        }

        override fun onSignalingChange(s: PeerConnection.SignalingState) = Unit
        override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
        override fun onIceGatheringChange(s: PeerConnection.IceGatheringState) = Unit
        override fun onIceCandidatesRemoved(c: Array<out IceCandidate>) = Unit
        override fun onAddStream(s: MediaStream) = Unit
        override fun onRemoveStream(s: MediaStream) = Unit
        override fun onDataChannel(c: DataChannel) = Unit
    }

    /** En el hilo de `scope`. */
    private fun onIce(s: IceConnectionState) {
        when (s) {
            IceConnectionState.CONNECTED, IceConnectionState.COMPLETED -> {
                lostTimer?.cancel()
                lostTimer = null
                if (current.value.connectedAt == null) onConnected()
                current.update { it.copy(link = Link.CONNECTED, connectedAt = it.connectedAt ?: System.currentTimeMillis()) }
            }
            IceConnectionState.DISCONNECTED, IceConnectionState.FAILED -> {
                if (current.value.connectedAt == null) return // el servidor maneja los 20 s de conexión
                current.update { it.copy(link = Link.UNSTABLE) }
                if (lostTimer == null) lostTimer = scope.launch {
                    delay(LOST_MS)
                    onLost()
                }
            }
            else -> Unit
        }
    }

    // ───────── Controles ─────────

    fun mute(on: Boolean) {
        current.update { it.copy(muted = on) }
        rtc { applyAudio() }
    }

    /** Una llamada telefónica tiene prioridad: no se envía ni se reproduce nada mientras dure. */
    fun hold(on: Boolean) {
        current.update { it.copy(held = on) }
        rtc { applyAudio() }
    }

    private fun applyAudio() {
        val s = current.value
        audioTrack?.setEnabled(!s.muted && !s.held)
        pc?.receivers?.forEach { r -> (r.track() as? AudioTrack)?.setEnabled(!s.held) }
    }

    fun outputs(available: List<AudioOutput>, selected: AudioOutput?) = current.update { it.copy(outputs = available, output = selected) }

    fun camera(on: Boolean) = rtc { if (on) startCamera() else stopCamera(renegotiate = true) }

    fun flipCamera() = rtc {
        capture?.capturer?.switchCamera(object : CameraVideoCapturer.CameraSwitchHandler {
            override fun onCameraSwitchDone(front: Boolean) = current.update { it.copy(frontCamera = front) }
            override fun onCameraSwitchError(error: String?) {
                Log.w("Timbre", "No se pudo cambiar de cámara: $error")
            }
        })
    }

    private fun startCamera() {
        if (capture != null) return
        val cameras = Camera2Enumerator(context)
        val name = cameras.deviceNames.firstOrNull(cameras::isFrontFacing) ?: cameras.deviceNames.firstOrNull() ?: return
        val capturer = cameras.createCapturer(name, null)
        val helper = SurfaceTextureHelper.create("camara", egl.eglBaseContext)
        val source = factory.createVideoSource(false)
        capturer.initialize(helper, context, source.capturerObserver)
        capturer.startCapture(1280, 720, 30)
        val track = factory.createVideoTrack("video", source)
        capture = Capture(capturer, helper, source, track, pc?.addTrack(track, listOf(STREAM)))
        current.update { it.copy(camera = true, video = true, frontCamera = cameras.isFrontFacing(name), localVideo = track) }
    }

    /** Quita la pista y renegocia: así el visitante vuelve a ver el avatar y no una imagen negra. */
    private suspend fun stopCamera(renegotiate: Boolean) {
        val c = capture ?: return
        capture = null
        current.update { it.copy(camera = false, localVideo = null) }
        if (renegotiate) c.sender?.let { pc?.removeTrack(it) }
        delay(100) // la pantalla suelta la pista antes de liberarla
        attempt { c.capturer.stopCapture() }
        c.capturer.dispose()
        c.track.dispose()
        c.source.dispose()
        c.helper.dispose()
    }

    fun close() {
        if (ended) return
        ended = true
        lostTimer?.cancel()
        current.update { it.copy(link = Link.ENDED, camera = false, remoteVideo = null, localVideo = null) }
        scope.launch(dispatcher) {
            runCatching {
                stopCamera(renegotiate = false)
                pc?.dispose()
                pc = null
                audioTrack?.dispose()
                if (::factory.isInitialized) factory.dispose()
            }.onFailure { Log.w("Timbre", "Falló el cierre de la llamada", it) }
            delay(500) // las vistas de video liberan su superficie
            egl.release()
        }.invokeOnCompletion { executor.shutdown() }
    }

    private companion object {
        const val STREAM = "casa"
        const val LOST_MS = 30_000L
    }
}

private suspend fun PeerConnection.create(offer: Boolean): SessionDescription = sdp { observer ->
    if (offer) createOffer(observer, MediaConstraints()) else createAnswer(observer, MediaConstraints())
}!!

private suspend fun PeerConnection.setLocal(d: SessionDescription) = sdp { setLocalDescription(it, d) }
private suspend fun PeerConnection.setRemote(d: SessionDescription) = sdp { setRemoteDescription(it, d) }

private suspend fun sdp(block: (SdpObserver) -> Unit): SessionDescription? = suspendCancellableCoroutine { cont ->
    block(object : SdpObserver {
        override fun onCreateSuccess(d: SessionDescription) = cont.resume(d)
        override fun onSetSuccess() = cont.resume(null)
        override fun onCreateFailure(error: String?) = cont.resumeWithException(IllegalStateException(error))
        override fun onSetFailure(error: String?) = cont.resumeWithException(IllegalStateException(error))
    })
}
