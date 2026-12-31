package uy.timbre.call

import android.content.Context
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import uy.timbre.attempt
import uy.timbre.data.Api
import uy.timbre.data.IceServer
import uy.timbre.data.MemberVisit
import uy.timbre.data.Realtime
import uy.timbre.ring.Calls

/** La única llamada posible a la vez. Se usa desde el hilo principal. */
class CallController(
    private val context: Context,
    private val scope: CoroutineScope,
    private val api: Api,
    private val realtime: () -> Realtime,
    private val changed: () -> Unit,
) : Calls {
    private val current = MutableStateFlow<CallSession?>(null)
    val session: StateFlow<CallSession?> = current
    private var audio: CallAudio? = null

    override val activeVisit get() = current.value?.state?.value?.visitId

    override fun start(visit: MemberVisit, ice: List<IceServer>, camera: Boolean) {
        activeVisit?.let(::close)
        val id = visit.id
        val next = CallSession(
            context, scope, id, visit.isVideo, ice, camera,
            sendSignal = { kind, data -> scope.launch { if (activeVisit == id) signalOut(id, kind, data) } },
            onConnected = { realtime().send(message("call_connected", id)) },
            onLost = { end("connection_lost") },
        )
        current.value = next
        audio = CallAudio(context, scope, next, ::hangup).also { it.start(visit.isVideo) }
        scope.launch {
            var camera = next.state.value.camera
            next.state.collect { s ->
                // El servicio en primer plano tiene que declarar la cámara antes de usarla en segundo plano.
                if (s.camera != camera) changed()
                camera = s.camera
                if (s.link == Link.ENDED) throw kotlinx.coroutines.CancellationException()
            }
        }
        changed()
    }

    override fun signal(visitId: String, kind: String, data: JsonObject?) {
        if (activeVisit != visitId) return
        // "bye": el servidor manda además el estado ENDED, que es el que cierra la visita.
        if (kind == "bye") close(visitId) else current.value?.onSignal(kind, data)
    }

    override fun close(visitId: String) {
        if (activeVisit != visitId) return
        audio?.stop()
        audio = null
        current.value?.close()
        current.value = null
        changed()
    }

    fun hangup() = end("hangup")

    private fun end(reason: String) {
        val id = activeVisit ?: return
        if (realtime().connected.value) signalOut(id, "bye", buildJsonObject { put("reason", reason) })
        else scope.launch { attempt { api.action(id, "done") } } // sin WebSocket, "done" también cuelga
        close(id)
    }

    fun use(output: AudioOutput) {
        audio?.use(output)
    }

    private fun signalOut(id: String, kind: String, data: JsonObject) = realtime().send(buildJsonObject {
        put("type", "signal")
        put("visit_id", id)
        put("kind", kind)
        put("data", data)
    })

    private fun message(type: String, id: String) = buildJsonObject {
        put("type", type)
        put("visit_id", id)
    }
}
