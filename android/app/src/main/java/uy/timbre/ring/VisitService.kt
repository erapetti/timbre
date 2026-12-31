package uy.timbre.ring

import android.Manifest.permission
import android.app.Notification
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import uy.timbre.R
import uy.timbre.app
import uy.timbre.attempt

/** Mantiene vivo el proceso mientras suena el timbre o hay una llamada. */
class VisitService : Service() {
    class Content(val visitId: String, val notification: Notification, val call: Boolean, val camera: Boolean)

    private var shown: String? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        starting = false
        instance = this
        refresh()
        return START_NOT_STICKY
    }

    private fun refresh() {
        val c = content
        if (c == null) {
            // Quien usa startForegroundService está obligado a mostrarse, aunque ya no haga falta.
            if (shown == null) ServiceCompat.startForeground(this, ID_EMPTY, empty(), if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL else 0)
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            shown = null
            instance = null
            stopSelf()
            return
        }
        shown = c.visitId
        var type = 0
        if (Build.VERSION.SDK_INT >= 29) type = ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL
        if (Build.VERSION.SDK_INT >= 30 && c.call) {
            if (granted(permission.RECORD_AUDIO)) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            if (c.camera && granted(permission.CAMERA)) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
        }
        try {
            ServiceCompat.startForeground(this, Notices.idOf(c.visitId), c.notification, type)
        } catch (e: RuntimeException) {
            // Sin permiso para usar el micrófono en este momento (la app no está a la vista): queda solo como llamada.
            Log.w("Timbre", "El servicio no pudo usar todos los tipos", e)
            attempt { ServiceCompat.startForeground(this, Notices.idOf(c.visitId), c.notification, type and ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL) }
        }
    }

    private fun empty() = NotificationCompat.Builder(this, Notices.INFO).setSmallIcon(R.drawable.ic_bell).build()

    override fun onDestroy() {
        if (instance === this) instance = null
        super.onDestroy()
    }

    companion object {
        private const val ID_EMPTY = 4
        private var content: Content? = null
        private var instance: VisitService? = null
        private var starting = false

        /** Desde el hilo principal. null detiene el servicio. */
        fun show(context: Context, next: Content?) {
            content = next
            val running = instance
            when {
                running != null -> running.refresh()
                starting -> Unit // onStartCommand va a leer `content`
                next != null -> try {
                    ContextCompat.startForegroundService(context, Intent(context, VisitService::class.java))
                    starting = true
                } catch (e: IllegalStateException) {
                    // FCM bajó la prioridad del push y Android no deja iniciar el servicio: alcanza con la notificación.
                    Log.w("Timbre", "No se pudo iniciar el servicio", e)
                    context.app.notices.post(next.visitId, next.notification)
                }
            }
        }
    }
}
