package uy.timbre.push

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import uy.timbre.App
import uy.timbre.app
import uy.timbre.attempt

/** Pushes de FCM, solo con datos (backend/docs/EVENTOS.md). */
class PushService : FirebaseMessagingService() {
    /** FCM mantiene despierto al teléfono hasta que esto vuelve: hay que esperar la decisión y el ack. */
    override fun onMessageReceived(message: RemoteMessage) {
        val work = app.scope.async { app.handlePush(message.data) }
        runBlocking { withTimeoutOrNull(BUDGET_MS) { work.await() } }
    }

    @Deprecated("Ver App.pushToken")
    override fun onNewToken(token: String) {
        app.scope.launch { attempt { app.sync() } }
    }

    private companion object {
        const val BUDGET_MS = 9500L
    }
}

suspend fun App.handlePush(data: Map<String, String>) {
    if (store.session.value == null) return
    val kind = data["kind"] ?: return
    store.lastPushAt = System.currentTimeMillis()
    store.lastPushKind = kind
    when (kind) {
        "visitor_message" -> notices.visitorMessage(
            data["visit_id"] ?: return, data["body"] ?: "Timbre perdido", data["count"]?.toIntOrNull() ?: 1, data["silent"] == "true")
        "admin_alert" -> notices.abuse()
        else -> {
            visits.onPush(data)
            // Las redes WiFi o la ubicación de la casa pueden haber cambiado: quedan al día para el próximo timbre.
            if (kind == "ring") attempt { store.save(household = api.household()) }
        }
    }
}

/** Tras reiniciar el teléfono o actualizar la app, Play Services olvida las transiciones de actividad. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val app = context.app
        if (app.store.session.value == null) return
        app.sensors.watchMovement()
        app.updater.schedule()
    }
}
