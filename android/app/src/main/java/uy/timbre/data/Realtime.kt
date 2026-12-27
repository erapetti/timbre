package uy.timbre.data

import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/**
 * WebSocket /ws/member. Está conectado mientras alguien lo necesite (una visita activa o la app a
 * la vista) y se reconecta solo. Todos los métodos se llaman desde el hilo de `scope` (el principal).
 */
class Realtime(
    private val scope: CoroutineScope,
    http: OkHttpClient,
    private val base: String,
    private val store: Store,
    private val onEvent: (JsonObject) -> Unit,
) {
    private val client = http.newBuilder().pingInterval(20, TimeUnit.SECONDS).build()
    private val holders = mutableSetOf<String>()
    /** Último seq procesado por visita, para pedir lo que falte al reconectar. */
    private val lastSeq = mutableMapOf<String, Int>()
    /** Visitas con una llamada: al reconectar hay que recuperar las señales perdidas. */
    private val subscribed = mutableSetOf<String>()
    private val pending = ArrayDeque<String>()
    private var socket: WebSocket? = null
    private var job: Job? = null

    private val connectedState = MutableStateFlow(false)
    val connected: StateFlow<Boolean> = connectedState

    fun hold(who: String) {
        holders += who
        if (job?.isActive != true) job = scope.launch { run() }
    }

    fun release(who: String) {
        if (!holders.remove(who)) return
        lastSeq.remove(who)
        if (holders.isEmpty()) {
            job?.cancel()
            job = null
            socket?.close(1000, null)
            socket = null
            pending.clear()
            connectedState.value = false
        }
    }

    fun follow(visitId: String, seq: Int?) {
        subscribed += visitId
        if (seq != null) lastSeq[visitId] = maxOf(seq, lastSeq[visitId] ?: 0)
    }

    fun knows(visitId: String) = visitId in lastSeq

    fun unfollow(visitId: String) {
        subscribed -= visitId
    }

    /** Si no hay conexión, el mensaje espera: una señal WebRTC perdida arruina la llamada. */
    fun send(message: JsonObject) {
        val text = message.toString()
        if (connectedState.value && socket?.send(text) == true) return
        if (pending.size < MAX_PENDING) pending += text
    }

    private suspend fun run() {
        var failures = 0
        while (holders.isNotEmpty()) {
            val token = store.token ?: return
            val closed = CompletableDeferred<Int>()
            val request = Request.Builder().url("$base/ws/member").header("Authorization", "Bearer $token").build()
            val ws = client.newWebSocket(request, Listener(closed) { failures = 0 })
            socket = ws
            val code = try {
                closed.await()
            } finally {
                if (socket === ws) connectedState.value = false
                ws.cancel()
            }
            if (code == REVOKED && store.token == token) {
                store.unlink()
                return
            }
            delay(minOf(500L shl minOf(failures++, 5), 15_000L))
        }
    }

    private inner class Listener(private val closed: CompletableDeferred<Int>, private val opened: () -> Unit) : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            scope.launch {
                if (socket !== webSocket) return@launch
                opened()
                connectedState.value = true
                for (id in subscribed) webSocket.send(buildJsonObject {
                    put("type", "subscribe"); put("visit_id", id); put("last_event_id", lastSeq[id] ?: 0)
                }.toString())
                while (pending.isNotEmpty()) webSocket.send(pending.removeFirst())
            }
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            val event = runCatching { AppJson.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
            scope.launch { if (socket === webSocket) deliver(event) }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
            closed.complete(code)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            closed.complete(code)
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            closed.complete(if (response?.code == 401) REVOKED else 1006)
        }
    }

    private fun deliver(event: JsonObject) {
        val id = event.text("visit_id")
        val seq = event.text("seq")?.toIntOrNull()
        if (id != null && seq != null) {
            val last = lastSeq[id] ?: 0
            // El estado inicial de una conexión repite el último seq; el resto de los eventos no se procesa dos veces.
            if (seq < last || (seq == last && event.text("type") != "visit_state")) return
            // Un estado inicial adelantado taparía las señales que faltan: el servidor las manda después del "subscribe".
            if (id !in subscribed || event.text("type") != "visit_state" || seq <= last + 1) lastSeq[id] = seq
        }
        onEvent(event)
    }

    private companion object {
        const val REVOKED = 4401
        const val MAX_PENDING = 200
    }
}
