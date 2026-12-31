package uy.timbre

import android.app.Application
import android.content.Context
import android.os.Build
import android.util.Log
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import org.osmdroid.config.Configuration
import uy.timbre.call.CallController
import uy.timbre.data.Api
import uy.timbre.data.DeviceInfo
import uy.timbre.data.Realtime
import uy.timbre.data.Store
import uy.timbre.ring.AndroidPhone
import uy.timbre.ring.Channel
import uy.timbre.ring.Notices
import uy.timbre.ring.Ringer
import uy.timbre.ring.Sensors
import uy.timbre.ring.Visits
import uy.timbre.update.Updater

val Context.app: App get() = applicationContext as App

/** Para lo que puede fallar sin consecuencias: si falla, se sigue como si nada. */
inline fun attempt(block: () -> Unit) {
    try {
        block()
    } catch (_: Throwable) {
    }
}

/** Arma las piezas de la app. Son pocas y viven tanto como el proceso: no hace falta un framework. */
class App : Application(), DefaultLifecycleObserver {
    /** Todo el estado se toca desde el hilo principal. */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    lateinit var store: Store private set
    lateinit var api: Api private set
    lateinit var sensors: Sensors private set
    lateinit var ringer: Ringer private set
    lateinit var notices: Notices private set
    lateinit var realtime: Realtime private set
    lateinit var calls: CallController private set
    lateinit var visits: Visits private set
    lateinit var updater: Updater private set

    var visible = false
        private set

    override fun onCreate() {
        super<Application>.onCreate()
        instance = this
        val http = OkHttpClient.Builder().connectTimeout(5, TimeUnit.SECONDS).callTimeout(15, TimeUnit.SECONDS).build()
        store = Store(this)
        api = Api(BuildConfig.BASE_URL, http, store)
        sensors = Sensors(this, store)
        ringer = Ringer(this, scope, store)
        notices = Notices(this)
        updater = Updater(this, api, store)
        val phone = AndroidPhone(this)
        realtime = Realtime(scope, http.newBuilder().callTimeout(0, TimeUnit.SECONDS).build(), BuildConfig.BASE_URL, store) { visits.onEvent(it) }
        calls = CallController(this, scope, api, { realtime }) { phone.show(visits.live.value.values) }
        visits = Visits(scope, api, store, phone, object : Channel {
            override fun hold(who: String) = realtime.hold(who)
            override fun release(who: String) = realtime.release(who)
            override fun follow(visitId: String, seq: Int?) = realtime.follow(visitId, seq)
            override fun unfollow(visitId: String) = realtime.unfollow(visitId)
            override fun knows(visitId: String) = realtime.knows(visitId)
        })
        visits.calls = calls

        startFirebase()
        Configuration.getInstance().userAgentValue = packageName
        ProcessLifecycleOwner.get().lifecycle.addObserver(this)
        scope.launch {
            store.session.map { it != null }.distinctUntilChanged().drop(1).collect { linked ->
                if (linked) return@collect
                realtime.release(VISIBLE)
                visits.clear()
                notices.unlinked()
            }
        }
        if (store.session.value != null) {
            updater.schedule()
            sensors.watchMovement()
        }
    }

    // Con la app a la vista el canal queda abierto: los timbres llegan aunque FCM se demore.
    override fun onStart(owner: LifecycleOwner) {
        visible = true
        if (store.session.value == null) return
        realtime.hold(VISIBLE)
        scope.launch { attempt { sync() } }
    }

    override fun onStop(owner: LifecycleOwner) {
        visible = false
        realtime.release(VISIBLE)
    }

    /** Trae el perfil y el hogar, e informa el token FCM y la versión. */
    suspend fun sync() {
        if (store.session.value == null) return
        store.save(api.me(), api.household())
        val answer = api.putDevice(device())
        answer.deviceToken?.let(store::saveToken)
    }

    /** Después de vincular el teléfono. */
    fun linked() {
        if (visible) realtime.hold(VISIBLE)
        updater.schedule()
        sensors.watchMovement()
    }

    suspend fun device() = DeviceInfo(pushToken(), BuildConfig.VERSION_NAME, Build.VERSION.RELEASE, "${Build.MANUFACTURER} ${Build.MODEL}".take(80))

    val pushConfigured get() = BuildConfig.FIREBASE_APP_ID.isNotEmpty()

    /** El backend manda los pushes a `message.token`. Firebase recomienda pasar a los FID, pero los dos conviven. */
    @Suppress("DEPRECATION")
    private suspend fun pushToken(): String? = when {
        pushConfigured -> runCatching { withTimeoutOrNull(10_000) { FirebaseMessaging.getInstance().token.await() } }
            .onFailure { Log.w("Timbre", "FCM no entregó un token", it) }.getOrNull()
        BuildConfig.DEBUG -> store.debugPushId ?: "debug-${UUID.randomUUID()}".also { store.debugPushId = it }
        else -> null
    }

    /** Los datos del proyecto Firebase vienen de la configuración del build, sin google-services.json. */
    private fun startFirebase() {
        if (!pushConfigured) {
            Log.w("Timbre", "La app se compiló sin Firebase: no va a recibir timbres con la pantalla apagada")
            return
        }
        FirebaseApp.initializeApp(
            this,
            FirebaseOptions.Builder().setProjectId(BuildConfig.FIREBASE_PROJECT_ID).setApplicationId(BuildConfig.FIREBASE_APP_ID)
                .setApiKey(BuildConfig.FIREBASE_API_KEY).setGcmSenderId(BuildConfig.FIREBASE_SENDER_ID).build(),
        )
    }

    companion object {
        lateinit var instance: App private set
        private const val VISIBLE = "app"
    }
}

/** Fuera de la pantalla: girar el teléfono no debe cortar la descarga. */
fun App.launchUpdate(release: uy.timbre.data.AppRelease) {
    scope.launch { updater.install(release) }
}
