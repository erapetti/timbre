package uy.timbre.ring

import android.util.Log
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put
import uy.timbre.data.Api
import uy.timbre.data.ApiException
import uy.timbre.data.AppJson
import uy.timbre.data.IceServer
import uy.timbre.data.MemberVisit
import uy.timbre.data.Store
import uy.timbre.data.VisitResponse
import uy.timbre.data.text
import uy.timbre.data.userMessage

/** Una visita tal como la ve este teléfono. */
data class Live(
    val visit: MemberVisit,
    val place: Place = Place(Presence.UNKNOWN, Source.NONE),
    /** Qué decidió este teléfono en la fase vigente; null mientras lo evalúa. */
    val reason: Reason? = null,
    /** Muestra la pantalla de timbre entrante y suena (el sonido se corta solo a los 60 s). */
    val sounding: Boolean = false,
    val passed: Boolean = false,
    /** El visitante volvió a timbrar mientras este miembro iba a la puerta. */
    val ringAgain: Boolean = false,
    /** Resultado de la última acción, si falló o si otro se adelantó. */
    val notice: String? = null,
    /** Mensajes que ya se le mandaron al visitante. */
    val sent: List<String> = emptyList(),
)

/** Lo que el motor de visitas necesita del teléfono. Separado para poder probarlo en la JVM. */
interface Phone {
    suspend fun place(): Place
    fun systemSilenced(): Boolean
    suspend fun recentActivity(minutes: Int): Boolean
    fun ring(tone: Tone)
    fun ringOnce(tone: Tone)
    fun quiet()
    /** Refresca notificaciones y servicio según el estado de las visitas. */
    fun show(live: Collection<Live>)
    fun openScreen(visitId: String)
}

interface Calls {
    val activeVisit: String?
    fun start(visit: MemberVisit, ice: List<IceServer>, camera: Boolean)
    fun signal(visitId: String, kind: String, data: JsonObject?)
    /** La visita dejó de tener una llamada de este miembro: se cierra sin avisar a la otra punta. */
    fun close(visitId: String)
}

interface Channel {
    fun hold(who: String)
    fun release(who: String)
    fun follow(visitId: String, seq: Int?)
    fun unfollow(visitId: String)
    fun knows(visitId: String): Boolean
}

/**
 * Estado de las visitas en este teléfono. Recibe pushes, eventos del WebSocket y respuestas de la
 * API (en cualquier orden) y decide si suena. Todo corre en el hilo de `scope` (el principal).
 */
class Visits(
    private val scope: CoroutineScope,
    private val api: Api,
    private val store: Store,
    private val phone: Phone,
    private val channel: Channel,
    private val now: () -> Instant = Instant::now,
) {
    lateinit var calls: Calls

    private val state = MutableStateFlow<Map<String, Live>>(emptyMap())
    val live: StateFlow<Map<String, Live>> = state

    /** Aviso ya evaluado por visita: el mismo timbre llega por push y por WebSocket. */
    private val alerts = mutableMapOf<String, String>()
    /** seq del último estado que llegó por WebSocket. */
    private val stateSeq = mutableMapOf<String, Int>()
    /** Señales que llegaron antes que la respuesta de "Atender". */
    private val early = mutableMapOf<String, MutableList<Pair<String, JsonObject?>>>()

    private val myId get() = store.session.value?.me?.id

    // ───────── Entradas ─────────

    suspend fun onPush(data: Map<String, String>) {
        val id = data["visit_id"] ?: return
        val visit = fromPush(id, data)
        when (data["kind"]) {
            "ring", "call_request" -> {
                val sentAt = data["sent_at"]?.let { runCatching { Instant.parse(it) }.getOrNull() }
                alert(visit, sentAt)
            }
            "stop_ringing", "call_cancelled", "missed" -> {
                if (!visit.isWaiting) silence(id)
                val before = stateSeq[id]
                val current = runCatching { api.visit(id).visit }.getOrDefault(visit)
                if (stateSeq[id] == before) apply(current, announce = true)
            }
            "ring_again" -> again(id)
        }
    }

    private fun fromPush(id: String, d: Map<String, String>) = MemberVisit(
        id = id, state = d["state"] ?: "RINGING_P1", phase = d["phase"]?.toIntOrNull() ?: 1, quiet = d["quiet"] == "true",
        test = d["test"] == "true", createdAt = d["sent_at"], media = d["media"],
        // El push no trae el id de quien atendió: alcanza con el nombre para el aviso.
        owner = d["owner_name"]?.let { uy.timbre.data.MemberRef("", it) },
        exclusive = if (d["exclusive"] == "true") store.session.value?.me?.let { uy.timbre.data.MemberRef(it.id, it.name) } else null,
    )

    fun onEvent(event: JsonObject) {
        val id = event.text("visit_id") ?: return
        when (event.text("type")) {
            "visit_state" -> {
                val seq = event.text("seq")?.toIntOrNull() ?: 0
                if (seq < (stateSeq[id] ?: 0)) return
                stateSeq[id] = seq
                runCatching { AppJson.decodeFromJsonElement<MemberVisit>(event) }.onSuccess { apply(it) }
            }
            "signal" -> {
                val kind = event.text("kind") ?: return
                val data = event["data"] as? JsonObject
                if (calls.activeVisit == id) calls.signal(id, kind, data) else early.getOrPut(id) { mutableListOf() } += kind to data
            }
            "message" -> if (event.text("from") == "member") {
                event.text("text")?.let { text -> change(id) { it.copy(sent = it.sent + text) } }
            }
            "ring_again" -> again(id)
            "error" -> Log.w("Timbre", "El servidor rechazó un mensaje: ${event.text("code")}")
        }
    }

    private fun again(id: String) {
        val current = state.value[id]
        if (current?.visit?.isFinal == true || current?.ringAgain == true) return
        change(id) { it.copy(ringAgain = true) }
        if (!phone.systemSilenced()) phone.ringOnce(Tone.BELL)
        phone.show(state.value.values)
        scope.launch {
            delay(30_000)
            change(id) { it.copy(ringAgain = false) }
        }
        if (current == null) scope.launch { refresh(id) }
    }

    // ───────── Estado ─────────

    private fun change(id: String, f: (Live) -> Live) = state.update { all -> all[id]?.let { all + (id to f(it)) } ?: all }

    private fun track(visit: MemberVisit) {
        if (visit.id !in state.value) {
            channel.hold(visit.id)
            watch(visit.id)
        }
        state.update { all -> all + (visit.id to (all[visit.id] ?: Live(visit)).copy(visit = visit)) }
    }

    /** Si se pierden el push y el evento del final, la visita no puede quedar sonando para siempre. */
    private fun watch(id: String) = scope.launch {
        while (true) {
            delay(CHECK_MS)
            if (state.value[id]?.visit?.isFinal != false) return@launch
            refresh(id)
        }
    }

    /** `announce`: avisar el resultado aunque este teléfono no estuviera siguiendo la visita. */
    private fun apply(v: MemberVisit, announce: Boolean = false) {
        val me = myId ?: return
        val old = state.value[v.id]
        if (old?.visit?.isFinal == true) return
        if (old == null && v.isFinal && !announce) return
        track(v)
        val mine = v.owner?.id == me
        if (calls.activeVisit == v.id && !(mine && v.inCall)) {
            channel.unfollow(v.id)
            calls.close(v.id)
        }
        if (!v.isWaiting) alerts.remove(v.id)
        when {
            v.isFinal -> finish(v.id)
            v.isWaiting && (v.exclusive == null || v.exclusive.id == me) -> {
                if (alerts[v.id] != key(v)) scope.launch { alert(v, null) }
            }
            else -> {
                alerts.remove(v.id)
                silence(v.id)
            }
        }
        phone.show(state.value.values)
    }

    private fun finish(id: String) {
        silence(id)
        early.remove(id)
        channel.unfollow(id)
        channel.release(id)
        // Queda un rato para que la pantalla pueda mostrar cómo terminó.
        scope.launch {
            delay(35_000)
            state.update { it - id }
            stateSeq.remove(id)
        }
    }

    private fun key(v: MemberVisit) = "${v.isCallRequest}:${v.media}:${v.phase}:${v.exclusive?.id}"

    /** SPECS 8.2: evalúa la presencia y los impedimentos, manda el ack y suena si corresponde. */
    private suspend fun alert(v: MemberVisit, pushedAt: Instant?) {
        val session = store.session.value ?: return
        val known = state.value[v.id]
        if (known != null && (known.visit.isFinal || v.phase < known.visit.phase)) return
        val key = key(v)
        if (alerts.put(v.id, key) == key) return
        track(v)
        val exclusive = v.exclusive?.id == session.me.id
        val quiet = v.quiet && !v.test
        val conditions = Conditions(
            phase = v.phase,
            place = phone.place(),
            test = v.test,
            exclusive = exclusive,
            passed = state.value[v.id]?.passed == true,
            inCall = calls.activeVisit != null,
            appDnd = session.me.dndAt(now()),
            systemDnd = phone.systemSilenced(),
            quiet = quiet,
            recentActivity = quiet && phone.recentActivity(session.me.recentActivityMin),
            notifyWhenAway = session.me.notifyWhenAway,
        )
        val reason = decide(conditions)
        if (alerts[v.id] != key) return // cambió mientras se buscaba la ubicación
        change(v.id) { it.copy(place = conditions.place, reason = reason, ringAgain = false) }

        val seq = stateSeq[v.id]
        val ack = scope.async { ack(v, conditions.place, reason) }
        if (reason == Reason.RINGING) {
            // Un push puede llegar tarde: se espera un momento la respuesta para no sonar por una visita ya resuelta.
            val answer = withTimeoutOrNull(ACK_WAIT_MS) { ack.await() }
            if (alerts[v.id] == key && (answer == null || answer.isWaiting)) {
                pushedAt?.let { store.lastRingLatencyMs = maxOf(0, now().toEpochMilli() - it.toEpochMilli()) }
                change(v.id) { it.copy(sounding = true, notice = null) }
                phone.ring(if (v.isCallRequest) Tone.CALL else Tone.BELL)
                phone.openScreen(v.id)
            }
        } else silence(v.id)
        phone.show(state.value.values)
        val answer = ack.await() ?: return
        if (stateSeq[v.id] == seq) apply(answer)
    }

    private suspend fun ack(v: MemberVisit, place: Place, reason: Reason): MemberVisit? {
        repeat(3) { attempt ->
            try {
                return api.ack(v.id, v.phase, place.presence.wire, place.source.wire, reason == Reason.RINGING, reason.wire).visit
            } catch (e: ApiException) {
                if (e.status < 500) return null
            } catch (e: java.io.IOException) {
                Log.w("Timbre", "No se pudo mandar el ack (intento ${attempt + 1})", e)
            }
            delay(500L * (attempt + 1))
        }
        return null
    }

    private val Enum<*>.wire get() = name.lowercase()

    private fun silence(id: String) {
        val was = state.value[id]?.sounding == true
        change(id) { it.copy(sounding = false) }
        if (!was) return
        val other = state.value.values.firstOrNull { it.sounding }
        if (other == null) phone.quiet() else phone.ring(if (other.visit.isCallRequest) Tone.CALL else Tone.BELL)
    }

    /** Calla el timbre sin responder (tecla de volumen). A los demás les sigue sonando. */
    fun mute() = phone.quiet()

    // ───────── Acciones del miembro ─────────

    suspend fun going(id: String) = act(id, "going")
    suspend fun done(id: String) = act(id, "done")
    /** "Ya llego": rechaza la llamada y sigue yendo a la puerta. */
    suspend fun arriving(id: String) = act(id, "decline_call")
    suspend fun preset(id: String, presetId: String) = act(id, "message") { put("preset_id", presetId) }
    suspend fun message(id: String, text: String, finish: Boolean) = act(id, "message") { put("text", text); put("finish", finish) }

    suspend fun pass(id: String): Boolean {
        change(id) { it.copy(passed = true) }
        val ok = act(id, "pass")
        if (ok) change(id) { it.copy(reason = Reason.PASSED) } else change(id) { it.copy(passed = false) }
        phone.show(state.value.values)
        return ok
    }

    suspend fun accept(id: String, camera: Boolean): Boolean {
        val visit = state.value[id]?.visit ?: return false
        // Punto de partida para recuperar las señales si el WebSocket todavía no conectó.
        val base = if (channel.knows(id)) null else runCatching { api.visit(id).lastSeq }.getOrNull()
        early.remove(id)
        val answer = request(id) { api.action(id, "accept_call") { put("with_video", camera) } } ?: return false
        channel.follow(id, base)
        calls.start(visit, answer.iceServers, camera)
        apply(answer.visit)
        early.remove(id)?.forEach { (kind, data) -> calls.signal(id, kind, data) }
        return true
    }

    private suspend fun act(id: String, type: String, extra: JsonObjectBuilder.() -> Unit = {}): Boolean {
        val seq = stateSeq[id]
        val answer = request(id) { api.action(id, type, extra) } ?: return false
        if (stateSeq[id] == seq) apply(answer.visit)
        return true
    }

    private suspend fun request(id: String, block: suspend () -> VisitResponse): VisitResponse? {
        phone.quiet()
        change(id) { it.copy(notice = null) }
        return try {
            block()
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            val name = e.let { (it as? ApiException)?.owner?.name }
            change(id) { it.copy(notice = if (name != null) "Ya se hizo cargo $name" else e.userMessage()) }
            if (e is ApiException) refresh(id)
            null
        }
    }

    private suspend fun refresh(id: String) {
        val seq = stateSeq[id]
        runCatching { api.visit(id).visit }.onSuccess { if (stateSeq[id] == seq) apply(it) }
    }

    /** Trae una visita que este proceso no estaba siguiendo. */
    suspend fun look(id: String) {
        val visit = runCatching { api.visit(id).visit }.getOrNull() ?: return
        if (id !in state.value) apply(visit, announce = true)
    }

    fun note(id: String, text: String) = change(id) { it.copy(notice = text) }

    /** Se desvinculó el teléfono: no queda nada que mostrar. */
    fun clear() {
        phone.quiet()
        for (id in state.value.keys) {
            calls.close(id)
            channel.release(id)
        }
        state.value = emptyMap()
        alerts.clear()
        stateSeq.clear()
        phone.show(emptyList())
    }

    private companion object {
        const val ACK_WAIT_MS = 1500L
        const val CHECK_MS = 45_000L
    }
}
