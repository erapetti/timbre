package uy.timbre

import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import uy.timbre.data.Api
import uy.timbre.data.AppJson
import uy.timbre.data.IceServer
import uy.timbre.data.MemberVisit
import uy.timbre.data.text
import uy.timbre.ring.Calls
import uy.timbre.ring.Channel
import uy.timbre.ring.Live
import uy.timbre.ring.Phone
import uy.timbre.ring.Place
import uy.timbre.ring.Presence
import uy.timbre.ring.Source
import uy.timbre.ring.Tone
import uy.timbre.ring.Visits

private const val V = "visita"

/** El motor de visitas con un servidor, un teléfono y una llamada de mentira. */
@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
class VisitsTest {
    private class FakePhone : Phone {
        var here = Place(Presence.HOME, Source.WIFI)
        var silenced = false
        var tone: Tone? = null
        var rings = 0
        var again = 0
        var opened = 0
        override suspend fun place() = here
        override fun systemSilenced() = silenced
        override suspend fun recentActivity(minutes: Int) = false
        override fun ring(tone: Tone) { this.tone = tone; rings++ }
        override fun ringOnce(tone: Tone) { again++ }
        override fun quiet() { tone = null }
        override fun show(live: Collection<Live>) = Unit
        override fun openScreen(visitId: String) { opened++ }
    }

    private class FakeCalls : Calls {
        override var activeVisit: String? = null
        val signals = mutableListOf<String>()
        override fun start(visit: MemberVisit, ice: List<IceServer>, camera: Boolean) { activeVisit = visit.id }
        override fun signal(visitId: String, kind: String, data: JsonObject?) { signals += kind }
        override fun close(visitId: String) { if (activeVisit == visitId) activeVisit = null }
    }

    private class FakeChannel : Channel {
        val held = mutableSetOf<String>()
        override fun hold(who: String) { held += who }
        override fun release(who: String) { held -= who }
        override fun follow(visitId: String, seq: Int?) = Unit
        override fun unfollow(visitId: String) = Unit
        override fun knows(visitId: String) = true
    }

    /** Corre los pedidos en el mismo hilo, para que el orden sea siempre el mismo. */
    private object Here : AbstractExecutorService() {
        override fun execute(command: Runnable) = command.run()
        override fun shutdown() = Unit
        override fun shutdownNow(): List<Runnable> = emptyList()
        override fun isShutdown() = false
        override fun isTerminated() = false
        override fun awaitTermination(timeout: Long, unit: TimeUnit) = true
    }

    private val phone = FakePhone()
    private val calls = FakeCalls()
    private val channel = FakeChannel()
    private val store = linkedStore()
    private val acks = mutableListOf<JsonObject>()
    private val actions = mutableListOf<String>()
    /** Estado de la visita en el servidor. */
    private var server = visit("RINGING_P1")
    private var reply: (String) -> Pair<Int, String> = { 200 to """{"visit":$server,"last_seq":1}""" }

    private fun visit(state: String, phase: Int = 1, extra: String = "") = """{"visit_id":"$V","state":"$state","phase":$phase$extra}"""
    private fun owner(id: String) = ""","owner_member":{"id":"$id","display_name":"${if (id == ME) "Ana" else "Pedro"}"}"""

    private fun engine(scope: TestScope): Visits {
        val http = OkHttpClient.Builder().dispatcher(Dispatcher(Here)).addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val body = Buffer().also { request.body?.writeTo(it) }.readUtf8()
            if (path.endsWith("/ack")) acks += AppJson.parseToJsonElement(body).jsonObject
            if (path.endsWith("/actions")) actions += AppJson.parseToJsonElement(body).jsonObject.text("type")!!
            val (code, text) = reply(path)
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("").body(text.toResponseBody()).build()
        }.build()
        return Visits(scope.backgroundScope, Api("http://timbre.test", http, store), store, phone, channel).also { it.calls = calls }
    }

    private fun push(kind: String, vararg data: Pair<String, String>) = mapOf("kind" to kind, "visit_id" to V, "phase" to "1", *data)

    private fun event(seq: Int, visit: String) = AppJson.parseToJsonElement("""{"type":"visit_state","seq":$seq,${visit.drop(1)}""").jsonObject
    private val Visits.now get() = live.value[V]

    private fun engineTest(body: suspend TestScope.(Visits) -> Unit) = runTest { body(engine(this)) }

    @Test fun `el mismo timbre por push y por WebSocket suena una sola vez`() = engineTest { visits ->
        visits.onPush(push("ring"))
        visits.onEvent(event(1, server))
        visits.onPush(push("ring"))
        runCurrent()
        assertEquals(1, phone.rings)
        assertEquals(Tone.BELL, phone.tone)
        assertEquals(1, acks.size)
        assertEquals("ringing", acks[0].text("reason"))
        assertEquals("true", acks[0].text("will_ring"))
        assertTrue(V in channel.held)
    }

    @Test fun `afuera no suena en la fase 1 y sí en la 2`() = engineTest { visits ->
        phone.here = Place(Presence.AWAY, Source.GPS)
        visits.onPush(push("ring"))
        assertEquals(0, phone.rings)
        assertEquals("away", acks.single().text("reason"))
        server = visit("RINGING_P2", 2)
        visits.onPush(push("ring", "phase" to "2", "state" to "RINGING_P2"))
        assertEquals(1, phone.rings)
        assertEquals("2", acks.last().text("phase"))
    }

    @Test fun `el push atrasado de una fase anterior no hace nada`() = engineTest { visits ->
        server = visit("RINGING_P2", 2)
        visits.onEvent(event(3, server))
        runCurrent()
        visits.onPush(push("ring"))
        assertEquals(1, acks.size)
        assertEquals(1, phone.rings)
    }

    @Test fun `un push que llega cuando la visita ya terminó no suena`() = engineTest { visits ->
        server = visit("ENDED")
        visits.onPush(push("ring"))
        runCurrent()
        assertEquals(0, phone.rings)
        assertNull(phone.tone)
        assertTrue(visits.now!!.visit.isFinal)
    }

    @Test fun `deja de sonar cuando atiende otro`() = engineTest { visits ->
        visits.onEvent(event(1, server))
        runCurrent()
        assertEquals(Tone.BELL, phone.tone)
        visits.onEvent(event(2, visit("GOING", 1, owner(PEDRO))))
        assertNull(phone.tone)
        assertFalse(visits.now!!.sounding)
        assertEquals("Pedro", visits.now!!.visit.owner?.name)
    }

    @Test fun `un estado viejo no pisa a uno nuevo`() = engineTest { visits ->
        visits.onEvent(event(5, visit("GOING", 1, owner(PEDRO))))
        visits.onEvent(event(4, server))
        runCurrent()
        assertEquals("GOING", visits.now!!.visit.state)
        assertEquals(0, phone.rings)
    }

    @Test fun `el push para callar corta el sonido y toma el estado del servidor`() = engineTest { visits ->
        visits.onPush(push("ring"))
        server = visit("GOING", 1, owner(PEDRO))
        visits.onPush(push("stop_ringing", "state" to "GOING", "owner_name" to "Pedro"))
        assertNull(phone.tone)
        assertEquals(PEDRO, visits.now!!.visit.owner?.id)
    }

    @Test fun `si otro se adelantó se dice quién`() = engineTest { visits ->
        visits.onPush(push("ring"))
        server = visit("GOING", 1, owner(PEDRO))
        reply = { path ->
            if (path.endsWith("/actions")) 409 to """{"error":{"code":"already_taken","message":"x","owner_member":{"id":"$PEDRO","display_name":"Pedro"}}}"""
            else 200 to """{"visit":$server}"""
        }
        assertFalse(visits.going(V))
        assertEquals("Ya se hizo cargo Pedro", visits.now!!.notice)
        assertEquals("GOING", visits.now!!.visit.state)
    }

    @Test fun `pedir la llamada cambia el tono y contestar la inicia`() = engineTest { visits ->
        visits.onPush(push("ring"))
        server = visit("CALL_REQUESTED", 1, ""","call_media":"video"""")
        visits.onEvent(event(2, server))
        runCurrent()
        assertEquals(Tone.CALL, phone.tone)
        server = visit("CALL_CONNECTING", 1, ""","call_media":"video"${owner(ME)}""")
        assertTrue(visits.accept(V, camera = true))
        assertEquals(V, calls.activeVisit)
        assertNull(phone.tone)
        visits.onEvent(event(9, visit("ENDED", 1, owner(ME))))
        assertNull(calls.activeVisit)
    }

    @Test fun `las señales que llegan antes que la respuesta de Atender no se pierden`() = engineTest { visits ->
        server = visit("CALL_REQUESTED", 1, ""","call_media":"audio"""")
        visits.onEvent(event(1, server))
        runCurrent()
        server = visit("CALL_CONNECTING", 1, owner(ME))
        reply = { path ->
            if (path.endsWith("/actions")) visits.onEvent(AppJson.parseToJsonElement("""{"type":"signal","visit_id":"$V","seq":3,"kind":"offer","data":{"sdp":"x"}}""").jsonObject)
            200 to """{"visit":$server}"""
        }
        visits.accept(V, camera = false)
        assertEquals(listOf("offer"), calls.signals)
    }

    @Test fun `la llamada exclusiva solo le suena a quien iba a la puerta`() = engineTest { visits ->
        fun request(id: String) = visit("CALL_REQUESTED", 1, ""","call_media":"audio","exclusive_member":{"id":"$id","display_name":"x"}""")
        server = request(PEDRO)
        visits.onEvent(event(1, server))
        runCurrent()
        assertEquals(0, phone.rings)
        assertEquals(0, acks.size)
        server = request(ME)
        visits.onEvent(event(2, server))
        runCurrent()
        assertEquals(1, phone.rings)
    }

    @Test fun `quien pasó no vuelve a sonar en la fase 2`() = engineTest { visits ->
        visits.onPush(push("ring"))
        assertTrue(visits.pass(V))
        assertNull(phone.tone)
        assertEquals(listOf("pass"), actions)
        server = visit("RINGING_P2", 2)
        visits.onEvent(event(4, server))
        runCurrent()
        assertEquals(1, phone.rings)
        assertEquals("passed", acks.last().text("reason"))
    }

    @Test fun `volver a timbrar mientras alguien va suena una vez`() = engineTest { visits ->
        visits.onEvent(event(1, visit("GOING", 1, owner(ME))))
        val again = AppJson.parseToJsonElement("""{"type":"ring_again","visit_id":"$V","seq":2}""").jsonObject
        visits.onEvent(again)
        visits.onPush(push("ring_again"))
        runCurrent()
        assertEquals(1, phone.again)
        advanceTimeBy(30_001)
        assertFalse(visits.now!!.ringAgain)
    }

    @Test fun `sin conexión suena igual`() = engineTest { visits ->
        reply = { throw java.io.IOException("sin red") }
        val job = backgroundScope.launch { visits.onPush(push("ring")) }
        advanceTimeBy(1_600)
        assertEquals(1, phone.rings)
        advanceTimeBy(5_000)
        assertTrue(job.isCompleted)
        assertEquals(3, acks.size)
    }

    @Test fun `si se pierde el aviso del final la visita se corrige sola`() = engineTest { visits ->
        visits.onPush(push("ring"))
        server = visit("EXPIRED")
        advanceTimeBy(45_001)
        assertNull(phone.tone)
        assertTrue(visits.now!!.visit.isFinal)
    }

    @Test fun `una visita terminada se olvida al rato y suelta la conexión`() = engineTest { visits ->
        visits.onPush(push("ring"))
        visits.onEvent(event(2, visit("CANCELLED")))
        assertFalse(V in channel.held)
        advanceTimeBy(35_001)
        assertNull(visits.now)
    }
}
