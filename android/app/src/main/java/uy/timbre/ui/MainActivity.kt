package uy.timbre.ui

import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.MutableStateFlow
import uy.timbre.R
import uy.timbre.app
import uy.timbre.attempt
import uy.timbre.data.Session

class MainActivity : ComponentActivity() {
    private val requested = MutableStateFlow<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) requested.value = intent.getStringExtra(TAB)
        setContent { TimbreTheme { Surface { Root(requested) } } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        requested.value = intent.getStringExtra(TAB)
    }

    override fun onResume() {
        super.onResume()
        app.scope.launch { if (app.store.session.value != null) attempt { app.updater.check() } }
    }

    companion object {
        private const val TAB = "tab"
        const val HOME = "home"
        const val HISTORY = "history"

        fun intent(context: Context, tab: String): Intent =
            Intent(context, MainActivity::class.java).setData(android.net.Uri.fromParts("tab", tab, null)).putExtra(TAB, tab)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
}

@Composable
private fun Root(requested: MutableStateFlow<String?>) {
    val app = LocalContext.current.app
    val session by app.store.session.collectAsStateWithLifecycle()
    val release by app.updater.release.collectAsStateWithLifecycle()
    var onboarded by remember { mutableStateOf(app.store.onboarded) }
    val current = session
    val update = release
    when {
        current == null -> {
            onboarded = false
            LinkScreen()
        }
        update != null && app.updater.isRequired(update) -> UpdateRequiredScreen(update)
        !onboarded -> Onboarding(current) {
            app.store.onboarded = true
            onboarded = true
        }
        else -> Main(current, requested)
    }
}

/** Pantallas que se abren desde las pestañas. */
enum class Screen { WIFI, MEMBERS, LOCATION, QR, QUIET_HOURS, QUICK_MESSAGES, MY_SCHEDULE, DIAGNOSTICS }

@Composable
private fun Main(session: Session, requested: MutableStateFlow<String?>) {
    val app = LocalContext.current.app
    var tab by rememberSaveable { mutableStateOf(MainActivity.HOME) }
    var stack by rememberSaveable { mutableStateOf(listOf<Screen>()) }
    var unheard by rememberSaveable { mutableIntStateOf(0) }
    val go: (Screen) -> Unit = { stack = stack + it }
    val back: () -> Unit = { stack = stack.dropLast(1) }

    val asked by requested.collectAsStateWithLifecycle()
    LaunchedEffect(asked) {
        asked?.let {
            tab = it
            stack = emptyList()
            requested.value = null
        }
    }
    LifecycleResumeEffect(Unit) {
        val job = app.scope.launch { attempt { unheard = app.api.history().unheard } }
        onPauseOrDispose { job.cancel() }
    }
    BackHandler(stack.isNotEmpty() || tab != MainActivity.HOME) { if (stack.isNotEmpty()) back() else tab = MainActivity.HOME }

    // Si le sacan el rol de administrador, las pantallas del hogar dejan de estar.
    val top = stack.lastOrNull()?.takeIf { session.me.isAdmin || it == Screen.MY_SCHEDULE || it == Screen.DIAGNOSTICS }
    val household = session.household
    when (top) {
        Screen.WIFI -> return WifiScreen(household, back)
        Screen.MEMBERS -> return MembersScreen(session.me, back)
        Screen.LOCATION -> return LocationScreen(household, back)
        Screen.QR -> return QrScreen(household, back)
        Screen.QUICK_MESSAGES -> return QuickMessagesScreen(household, back)
        Screen.QUIET_HOURS -> return ScheduleScreen("Horario silencioso", QUIET_HELP, household.quietHours, back) { schedule ->
            app.store.save(household = app.api.patchHousehold { put("quiet_hours", schedule) })
        }
        Screen.MY_SCHEDULE -> return ScheduleScreen("No molestar programado", "En estas franjas no te suena el timbre. Te llega una notificación silenciosa.", session.me.dndSchedule, back) { schedule ->
            app.store.save(app.api.patchMe { put("dnd_schedule", schedule) })
        }
        Screen.DIAGNOSTICS -> return DiagnosticsScreen(session, back)
        null -> Unit
    }

    val bar: @Composable () -> Unit = {
        NavigationBar {
            @Composable
            fun item(id: String, label: String, icon: Int, badge: Int = 0) = with(this) {
                NavigationBarItem(
                    selected = tab == id || (id == MainActivity.HOME && tab == "house" && !session.me.isAdmin), onClick = { tab = id }, label = { Text(label) },
                    icon = {
                        BadgedBox({ if (badge > 0) Badge(unheardLabel(badge)) { Text("$badge") } }) { Symbol(icon, null) }
                    },
                )
            }
            item(MainActivity.HOME, "Inicio", R.drawable.ic_home)
            item(MainActivity.HISTORY, "Historial", R.drawable.ic_history, unheard)
            if (session.me.isAdmin) item("house", "Hogar", R.drawable.ic_house_settings)
            item("me", "Mi perfil", R.drawable.ic_person)
        }
    }
    when (tab) {
        MainActivity.HISTORY -> HistoryTab(session, bar) { unheard = it }
        "house" -> if (session.me.isAdmin) HouseholdTab(household, go, bar) else HomeTab(session, bar)
        "me" -> ProfileTab(session, go, bar)
        else -> HomeTab(session, bar)
    }
}

private fun unheardLabel(count: Int) = androidx.compose.ui.Modifier.semantics { contentDescription = "$count mensajes sin escuchar" }

private const val QUIET_HELP = "En esta franja solo le suena a quien usó o movió el celular hace poco. Si no hay nadie activo, el visitante puede dejar un mensaje."
