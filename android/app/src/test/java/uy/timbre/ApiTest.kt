package uy.timbre

import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import uy.timbre.data.Api
import uy.timbre.data.ApiException

@RunWith(RobolectricTestRunner::class)
class ApiTest {
    private val server = MockWebServer()
    private val store = linkedStore()
    private lateinit var api: Api

    @Before fun setUp() {
        server.start()
        api = Api(server.url("/").toString().trimEnd('/'), OkHttpClient(), store)
    }

    @After fun tearDown() = server.close()

    private fun answer(code: Int, body: String) = server.enqueue(MockResponse.Builder().code(code).body(body).build())

    private fun error(block: suspend () -> Unit): ApiException = runBlocking {
        try {
            block()
        } catch (e: ApiException) {
            return@runBlocking e
        }
        fail("tenía que fallar")
        throw AssertionError()
    }

    @Test fun `manda el token y escapa lo que va en la ruta`() = runBlocking {
        answer(200, """{"visit":{"visit_id":"v","state":"GOING"},"last_seq":7}""")
        assertEquals(7, api.visit("../me?x=1").lastSeq)
        val request = server.takeRequest()
        assertEquals("Bearer token-1", request.headers["Authorization"])
        assertEquals("/api/v1/member/visits/..%2Fme%3Fx=1", request.target)
    }

    @Test fun `un 401 del backend desvincula el teléfono`() {
        answer(401, """{"error":{"code":"unauthorized","message":"No autorizado"}}""")
        assertEquals(401, error { api.me() }.status)
        assertNull(store.token)
        assertNull(store.session.value)
    }

    @Test fun `un 401 ajeno al backend no desvincula`() {
        answer(401, "<html>portal del hotel</html>")
        error { api.me() }
        assertNotNull(store.token)
    }

    @Test fun `el error trae el mensaje y quién se adelantó`() {
        answer(409, """{"error":{"code":"already_taken","message":"Ya la tomaron","owner_member":{"id":"pedro","display_name":"Pedro"}}}""")
        val e = error { api.action("v", "going") }
        assertEquals("already_taken", e.code)
        assertEquals("Pedro", e.owner?.name)
    }

    @Test fun `sin versión publicada no hay actualización`() = runBlocking {
        answer(404, """{"error":{"code":"not_found","message":"No hay"}}""")
        assertNull(api.latestRelease())
    }

    @Test fun `el token sobrevive al reinicio y no se guarda a la vista`() {
        assertEquals("token-1", newStore().token)
        assertEquals("Ana", newStore().session.value?.me?.name)
        store.unlink()
        assertNull(newStore().token)
    }
}
