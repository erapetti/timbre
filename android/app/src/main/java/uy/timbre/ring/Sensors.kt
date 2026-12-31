package uy.timbre.ring

import android.Manifest.permission
import android.annotation.SuppressLint
import android.app.AppOpsManager
import android.app.KeyguardManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.media.AudioManager
import android.net.wifi.WifiManager
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import androidx.core.content.ContextCompat
import androidx.core.content.getSystemService
import com.google.android.gms.location.ActivityRecognition
import com.google.android.gms.location.ActivityTransition
import com.google.android.gms.location.ActivityTransitionRequest
import com.google.android.gms.location.ActivityTransitionResult
import com.google.android.gms.location.DetectedActivity
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.google.android.gms.tasks.CancellationTokenSource
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import uy.timbre.app
import uy.timbre.attempt
import uy.timbre.data.Household
import uy.timbre.data.Store

fun Context.granted(name: String) = ContextCompat.checkSelfPermission(this, name) == PackageManager.PERMISSION_GRANTED

/** Lecturas puntuales del teléfono, hechas al recibir el timbre. No hay nada corriendo en segundo plano. */
class Sensors(private val context: Context, private val store: Store) {

    // ───────── Presencia (8.2) ─────────

    suspend fun place(home: Household): Place {
        if (onHomeWifi(home)) return Place(Presence.HOME, Source.WIFI)
        val lat = home.lat
        val lng = home.lng
        if (lat == null || lng == null) return Place(Presence.UNKNOWN, Source.NONE)
        val here = location() ?: return Place(Presence.UNKNOWN, Source.NONE)
        val distance = FloatArray(1).also { Location.distanceBetween(here.latitude, here.longitude, lat, lng, it) }[0]
        return Place(if (distance <= home.radiusM) Presence.HOME else Presence.AWAY, Source.GPS)
    }

    /** SSID y BSSID de la red actual. Android los entrega solo con permiso de ubicación. */
    @Suppress("DEPRECATION")
    fun currentWifi(): Pair<String, String>? {
        val info = context.applicationContext.getSystemService<WifiManager>()?.connectionInfo ?: return null
        val ssid = info.ssid?.removeSurrounding("\"")?.takeIf { it.isNotEmpty() && it != WifiManager.UNKNOWN_SSID } ?: return null
        val bssid = info.bssid?.lowercase()?.takeIf { it != "02:00:00:00:00:00" } ?: return null
        return ssid to bssid
    }

    private fun onHomeWifi(home: Household): Boolean {
        val (ssid, bssid) = currentWifi() ?: return false
        return home.wifi.any { it.ssid == ssid && (it.bssid == null || it.bssid.equals(bssid, ignoreCase = true)) }
    }

    @SuppressLint("MissingPermission")
    suspend fun location(): Location? {
        if (!context.granted(permission.ACCESS_FINE_LOCATION) && !context.granted(permission.ACCESS_COARSE_LOCATION)) return null
        val client = LocationServices.getFusedLocationProviderClient(context)
        val cancel = CancellationTokenSource()
        return runCatching {
            withTimeoutOrNull(LOCATION_TIMEOUT_MS) {
                client.lastLocation.await()?.takeIf { it.ageMs() <= TimeUnit.MINUTES.toMillis(10) }
                    ?: client.getCurrentLocation(Priority.PRIORITY_BALANCED_POWER_ACCURACY, cancel.token).await()
            }
        }.also { cancel.cancel() }.getOrNull()
    }

    // ───────── No molestar del sistema (7.3-h) ─────────

    /** El teléfono no haría ruido ni vibraría aunque la app lo intente. */
    fun systemSilenced(): Boolean {
        val notifications = context.getSystemService<NotificationManager>()!!
        if (!notifications.areNotificationsEnabled()) return true
        val channel = notifications.getNotificationChannel(Notices.RING)
        if (channel != null && channel.importance == NotificationManager.IMPORTANCE_NONE) return true
        val bypass = channel?.canBypassDnd() == true
        if (notifications.currentInterruptionFilter > NotificationManager.INTERRUPTION_FILTER_ALL) return !bypass
        return context.getSystemService<AudioManager>()!!.ringerMode == AudioManager.RINGER_MODE_SILENT
    }

    // ───────── Actividad reciente (7.3-k) ─────────

    /** Primera señal de uso o movimiento dentro de la ventana, o null si no hubo ninguna. */
    suspend fun recentActivity(minutes: Int): String? = withContext(Dispatchers.Default) {
        val now = System.currentTimeMillis()
        val since = now - TimeUnit.MINUTES.toMillis(minutes.toLong())
        when {
            // La pantalla puede haberla encendido el propio aviso, pero un teléfono desbloqueado lo está usando alguien.
            context.getSystemService<PowerManager>()!!.isInteractive && !context.getSystemService<KeyguardManager>()!!.isDeviceLocked -> "El teléfono está en uso"
            usedSince(since, now) -> "Usaste el teléfono hace poco"
            store.moving || store.movedAt >= since -> "Te moviste hace poco"
            movedByLocation(since) -> "Cambiaste de lugar hace poco"
            else -> null
        }
    }

    fun hasUsageAccess(): Boolean {
        val ops = context.getSystemService<AppOpsManager>()!!
        @Suppress("DEPRECATION")
        val mode = ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName)
        return if (mode == AppOpsManager.MODE_DEFAULT) context.granted(permission.PACKAGE_USAGE_STATS) else mode == AppOpsManager.MODE_ALLOWED
    }

    private fun usedSince(since: Long, now: Long): Boolean {
        if (!hasUsageAccess()) return false
        val events = context.getSystemService<UsageStatsManager>()!!.queryEvents(since, now) ?: return false
        val event = UsageEvents.Event()
        while (events.hasNextEvent()) {
            events.getNextEvent(event)
            // La pantalla de timbre de esta app no cuenta como uso.
            if (event.eventType in USE_EVENTS && !(event.eventType == UsageEvents.Event.ACTIVITY_RESUMED && event.packageName == context.packageName)) return true
        }
        return false
    }

    @SuppressLint("MissingPermission")
    private suspend fun movedByLocation(since: Long): Boolean {
        if (!context.granted(permission.ACCESS_FINE_LOCATION)) return false
        val last = runCatching {
            withTimeoutOrNull(1000) { LocationServices.getFusedLocationProviderClient(context).lastLocation.await() }
        }.getOrNull() ?: return false
        val at = System.currentTimeMillis() - last.ageMs()
        val previous = store.lastLocation?.split(',')?.mapNotNull(String::toDoubleOrNull)?.takeIf { it.size == 2 }
        store.lastLocation = "${last.latitude},${last.longitude}"
        if (at < since) return false
        if (last.hasSpeed() && last.speed > 0.5f) return true
        val moved = previous?.let { FloatArray(1).also { d -> Location.distanceBetween(it[0], it[1], last.latitude, last.longitude, d) }[0] } ?: 0f
        return moved > 50
    }

    private fun Location.ageMs() = (SystemClock.elapsedRealtimeNanos() - elapsedRealtimeNanos) / 1_000_000

    // ───────── Reconocimiento de actividad ─────────

    fun canRecognizeActivity() = Build.VERSION.SDK_INT < 29 || context.granted(permission.ACTIVITY_RECOGNITION)

    /** Play Services avisa cuando la persona empieza o deja de moverse. Hay que repetirlo tras cada reinicio. */
    @SuppressLint("MissingPermission")
    fun watchMovement() {
        if (!canRecognizeActivity()) return
        val transitions = MOVING.flatMap { type ->
            listOf(ActivityTransition.ACTIVITY_TRANSITION_ENTER, ActivityTransition.ACTIVITY_TRANSITION_EXIT).map {
                ActivityTransition.Builder().setActivityType(type).setActivityTransition(it).build()
            }
        }
        val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0 // Play Services completa el intent
        val target = PendingIntent.getBroadcast(context, 0, Intent(context, MovementReceiver::class.java), PendingIntent.FLAG_UPDATE_CURRENT or mutable)
        attempt { ActivityRecognition.getClient(context).requestActivityTransitionUpdates(ActivityTransitionRequest(transitions), target) }
    }

    private companion object {
        const val LOCATION_TIMEOUT_MS = 4000L
        val MOVING = listOf(DetectedActivity.IN_VEHICLE, DetectedActivity.ON_BICYCLE, DetectedActivity.RUNNING, DetectedActivity.WALKING)
        // SCREEN_INTERACTIVE, SCREEN_NON_INTERACTIVE y KEYGUARD_HIDDEN existen desde Android 9; antes no aparecen.
        val USE_EVENTS = setOf(
            UsageEvents.Event.ACTIVITY_RESUMED, UsageEvents.Event.SCREEN_INTERACTIVE,
            UsageEvents.Event.SCREEN_NON_INTERACTIVE, UsageEvents.Event.KEYGUARD_HIDDEN,
        )
    }
}

class MovementReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val result = ActivityTransitionResult.extractResult(intent) ?: return
        val store = context.app.store
        for (event in result.transitionEvents) {
            store.moving = event.transitionType == ActivityTransition.ACTIVITY_TRANSITION_ENTER
            store.movedAt = System.currentTimeMillis() - (SystemClock.elapsedRealtime() - event.elapsedRealTimeNanos / 1_000_000)
        }
    }
}
