package uy.timbre

import android.os.Looper
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getAllSemanticsNodes
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.AnnotatedString
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.time.Duration
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import uy.timbre.data.Api
import uy.timbre.ui.LinkScreen
import uy.timbre.ui.TimbreTheme

@RunWith(RobolectricTestRunner::class)
@Config(application = App::class)
class LinkScreenTest {
    private val server = MockWebServer()
    private lateinit var activity: ComponentActivity
    private lateinit var root: View

    @Before fun setUp() {
        server.start()
        activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        val app = activity.app
        // Nunca contra localhost:3000, que puede ser el backend de DEV.
        App::class.java.getDeclaredField("api").apply { isAccessible = true }
            .set(app, Api(server.url("/").toString().trimEnd('/'), OkHttpClient(), app.store))
        activity.enableEdgeToEdge()
        activity.setContent { TimbreTheme { LinkScreen() } }
        idle()
        root = compose(activity.window.decorView)!!
    }

    @After fun tearDown() = server.close()

    private fun compose(v: View): View? =
        if (v is RootForTest) v else (v as? ViewGroup)?.let { g -> (0 until g.childCount).firstNotNullOfOrNull { compose(g.getChildAt(it)) } }

    private fun idle() = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(600))
    private fun nodes(): List<SemanticsNode> = (root as RootForTest).semanticsOwner.getAllSemanticsNodes(mergingEnabled = true)
    private fun text(text: String) = nodes().firstOrNull { n -> n.config.getOrNull(SemanticsProperties.Text)?.any { it.text == text } == true }
    private fun field() = nodes().first { SemanticsActions.SetText in it.config }

    private fun type(value: String) {
        assertTrue(field().config[SemanticsActions.SetText].action!!(AnnotatedString(value)))
        idle()
    }

    private fun tap(label: String) {
        assertTrue(text(label)!!.config[SemanticsActions.OnClick].action!!())
        idle()
    }

    private fun link(status: Int, body: String) {
        server.enqueue(MockResponse.Builder().code(status).body(body).build())
        type("DEVADMM2")
        tap("Continuar")
        type("Ernesto")
        tap("Vincular")
        for (i in 1..50) {
            if (text("Vinculando…") == null) break
            Thread.sleep(50)
            idle()
        }
    }

    @Test fun `un código inválido vuelve al campo del código con el motivo`() {
        val message = "El código no existe, ya se usó o venció"
        link(404, """{"error":{"code":"invalid_invite","message":"$message"}}""")
        assertNotNull(text("Vincular este teléfono"))
        assertTrue(nodes().any { n -> n.config.getOrNull(SemanticsProperties.Text)?.any { it.text == message } == true })
        type("DEVADMN2")
        assertNull(text(message))
    }

    @Test fun `el teclado no tapa los avisos`() {
        val keyboard = 200
        ViewCompat.dispatchApplyWindowInsets(activity.window.decorView, WindowInsetsCompat.Builder()
            .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, keyboard)).setVisible(WindowInsetsCompat.Type.ime(), true).build())
        idle()
        link(500, """{"error":{"code":"internal","message":"Falló el servidor"}}""")
        val notice = text("Falló el servidor")
        assertNotNull(notice)
        assertTrue("${notice!!.boundsInRoot} en ${root.height}", notice.boundsInRoot.bottom <= root.height - keyboard)
    }
}
