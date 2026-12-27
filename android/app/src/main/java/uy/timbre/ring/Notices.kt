package uy.timbre.ring

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.content.getSystemService
import androidx.core.graphics.drawable.IconCompat
import kotlinx.coroutines.launch
import uy.timbre.R
import uy.timbre.app
import uy.timbre.data.MemberVisit
import uy.timbre.ui.MainActivity
import uy.timbre.ui.RingActivity

/** Canales y notificaciones. Cada visita usa una sola notificación, que se actualiza en el lugar. */
class Notices(private val context: Context) {
    private val manager = context.getSystemService<NotificationManager>()!!
    private val doorIcon = IconCompat.createWithResource(context, R.mipmap.ic_launcher)
    /** Resultados ya avisados: no se repiten ni reaparecen si el usuario los descartó. */
    private val resolved = mutableMapOf<String, String>()

    init {
        fun channel(id: String, name: String, importance: Int, description: String, silent: Boolean) =
            manager.createNotificationChannel(NotificationChannel(id, name, importance).apply {
                this.description = description
                if (silent) {
                    setSound(null, null)
                    enableVibration(false)
                }
            })
        // El sonido y la vibración del timbre los maneja la app (Ringer): dependen de los tonos y el volumen elegidos.
        channel(RING, "Timbre y llamadas", NotificationManager.IMPORTANCE_HIGH, "Alguien toca el timbre o pide una llamada", silent = true)
        channel(INFO, "Avisos silenciosos", NotificationManager.IMPORTANCE_LOW, "Quién atendió y visitas que no te suenan", silent = true)
        channel(MESSAGES, "Mensajes de visitantes", NotificationManager.IMPORTANCE_DEFAULT, "Timbres perdidos con mensaje", silent = false)
    }

    fun cancel(visitId: String) = manager.cancel(idOf(visitId))
    fun post(visitId: String, n: Notification) = manager.notify(idOf(visitId), n)

    // ───────── Visita en curso ─────────

    /** Timbre entrante o pedido de llamada: abre la pantalla completa sobre el bloqueo. */
    @SuppressLint("FullScreenIntentPolicy") // La app no se publica en Play; es un timbre.
    fun incoming(l: Live): Notification {
        val v = l.visit
        val open = screen(v.id)
        val b = base(RING, title(v), subtitle(l))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setContentIntent(open)
            .setFullScreenIntent(open, true)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(context.app.visible) // la pantalla se abre sola: el aviso flotante la taparía
        val pass = Triple("Que atienda otro", "pass", null)
        if (v.isCallRequest) {
            val exclusive = v.exclusive != null
            val decline = act(v.id, if (exclusive) "arriving" else "pass")
            val person = Person.Builder().setName(title(v).substringAfter(' ')).setIcon(doorIcon).setImportant(true).build()
            b.setStyle(NotificationCompat.CallStyle.forIncomingCall(person, decline, screen(v.id, RingActivity.ANSWER)).setIsVideo(v.isVideo))
            if (!exclusive && l.canGo) b.addAction(0, "Voy", act(v.id, "going"))
            if (exclusive) b.addAction(0, "Ya llego", act(v.id, "arriving"))
        } else {
            if (l.canGo) b.addAction(0, "Voy", act(v.id, "going"))
            b.addAction(0, "Mensaje", screen(v.id, RingActivity.MESSAGE))
            b.addAction(0, pass.first, act(v.id, pass.second))
        }
        return b.build()
    }

    fun inCall(l: Live): Notification {
        val person = Person.Builder().setName("Visitante en la puerta").setIcon(doorIcon).setImportant(true).build()
        return base(INFO, "Hablando con la puerta", null)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setContentIntent(screen(l.visit.id))
            .setOngoing(true)
            .setStyle(NotificationCompat.CallStyle.forOngoingCall(person, act(l.visit.id, "hangup")).setIsVideo(l.visit.isVideo))
            .build()
    }

    /** Este miembro dijo "Voy". */
    fun going(l: Live): Notification =
        base(if (l.ringAgain) RING else INFO, if (l.ringAgain) "El visitante sigue esperando" else "Vas a la puerta", "Tocá «Listo» cuando hayas atendido")
            .setContentIntent(screen(l.visit.id))
            .setOngoing(true)
            .addAction(0, "Listo", act(l.visit.id, "done"))
            .build()

    /** Hay alguien en la puerta, pero a este teléfono no le suena (8.2-4 y 7.3-i). */
    fun silent(l: Live): Notification {
        val v = l.visit
        val title = when {
            l.reason == Reason.IN_CALL -> "Hay otra persona en la puerta"
            v.phase == 2 && l.reason != Reason.AWAY -> "¿Podés atender? Nadie más puede"
            l.reason == Reason.AWAY -> "Están tocando el timbre en casa…"
            else -> "Hay alguien en la puerta"
        }
        return base(INFO, title, if (v.isCallRequest) title(v) else "Tocá para responder").setContentIntent(screen(v.id)).build()
    }

    /** Otro se hizo cargo o la visita terminó. Se descarta sola a los 30 s, salvo que nadie haya atendido. */
    fun announceResult(v: MemberVisit, mine: Boolean) {
        val who = v.owner?.name.orEmpty()
        val text = when {
            v.test && v.isFinal -> "Terminó la prueba del timbre"
            mine && v.isFinal -> null
            v.inCall -> "$who atendió la llamada"
            v.state == "GOING" -> "$who va a la puerta"
            v.isCallRequest -> v.exclusive?.name?.let { "Le están pidiendo una llamada a $it" }
            v.state == "CANCELLED" -> "El visitante se fue"
            v.state == "EXPIRED" && v.endReason == "declined_by_member" -> "Le pidieron al visitante que deje un mensaje"
            v.state == "EXPIRED" -> "Nadie atendió"
            v.state == "ENDED" && who.isNotEmpty() -> "$who atendió"
            else -> null
        }
        if (text == null) return cancel(v.id)
        if (resolved.put(v.id, text) == text) return
        val b = base(INFO, text, null).setContentIntent(main(MainActivity.HISTORY)).setAutoCancel(true)
        if (text != "Nadie atendió") b.setTimeoutAfter(30_000)
        post(v.id, b.build())
    }

    fun forget(visitId: String) {
        resolved.remove(visitId)
    }

    // ───────── Otros avisos ─────────

    /** "Timbre perdido": reemplaza a la notificación de la visita y se actualiza con cada mensaje. */
    fun visitorMessage(visitId: String, body: String, count: Int, silent: Boolean) {
        resolved[visitId] = body
        post(visitId, base(if (silent) INFO else MESSAGES, body, "Tocá para verlo en el historial")
            .setContentIntent(main(MainActivity.HISTORY)).setAutoCancel(true).setNumber(count).setOnlyAlertOnce(true).build())
    }

    fun abuse() = manager.notify(ID_ABUSE, base(INFO, "Se bloqueó a un visitante", "Tocó el timbre muchas veces sin respuesta. No va a poder timbrar por 24 horas.")
        .setContentIntent(main(MainActivity.HISTORY)).setAutoCancel(true).build())

    fun update(version: String) = manager.notify(ID_UPDATE, base(INFO, "Hay una versión nueva del timbre", "Tocá para instalar la $version")
        .setContentIntent(main(MainActivity.HOME)).setAutoCancel(true).build())

    fun unlinked() = manager.notify(ID_UNLINKED, base(MESSAGES, "Este teléfono ya no está vinculado", "No vas a recibir más timbres. Pedile una invitación a quien administra el hogar.")
        .setContentIntent(main(MainActivity.HOME)).setAutoCancel(true).build())

    private fun base(channel: String, title: String, text: String?) = NotificationCompat.Builder(context, channel)
        .setSmallIcon(R.drawable.ic_bell)
        .setColor(context.getColor(R.color.brand))
        .setContentTitle(title)
        .setContentText(text)
        .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)

    // El uri distingue los PendingIntent entre sí: los extras no cuentan para compararlos.
    private fun screen(visitId: String, action: String? = null): PendingIntent = PendingIntent.getActivity(
        context, 0, RingActivity.intent(context, visitId, action), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    private fun main(tab: String): PendingIntent = PendingIntent.getActivity(
        context, 0, MainActivity.intent(context, tab), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    private fun act(visitId: String, action: String): PendingIntent = PendingIntent.getBroadcast(
        context, 0, Intent(context, ActionReceiver::class.java).setData(Uri.fromParts("timbre", visitId, action)),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    companion object {
        const val RING = "ring"
        const val INFO = "info"
        const val MESSAGES = "messages"
        private const val ID_ABUSE = 1
        private const val ID_UPDATE = 2
        private const val ID_UNLINKED = 3

        fun idOf(visitId: String) = visitId.hashCode().let { if (it in 0..9) it + 10 else it }

        fun title(v: MemberVisit) = when {
            v.test -> "Prueba del timbre"
            v.isCallRequest && v.isVideo -> "📹 Piden videollamada"
            v.isCallRequest -> "📞 Piden llamada de voz"
            else -> "🔔 Están tocando el timbre"
        }

        fun subtitle(l: Live): String? {
            val others = l.visit.ringing.map { it.name }.filter { it != l.myName }
            return if (others.isEmpty()) null else "Sonando también a: ${others.joinToString()}"
        }
    }
}

/** "Voy" solo se le ofrece a quien está en casa (7.3-e). La prueba se puede responder desde cualquier lado. */
val Live.canGo get() = place.presence == Presence.HOME || visit.test
private val Live.myName get() = uy.timbre.App.instance.store.session.value?.me?.name

/** Botones de las notificaciones. */
class ActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val uri = intent.data ?: return
        val id = uri.schemeSpecificPart
        val app = context.app
        val pending = goAsync()
        app.scope.launch {
            try {
                when (uri.fragment) {
                    "going" -> app.visits.going(id)
                    "pass" -> app.visits.pass(id)
                    "arriving" -> app.visits.arriving(id)
                    "done" -> app.visits.done(id)
                    "hangup" -> app.calls.hangup()
                }
            } finally {
                pending.finish()
            }
        }
    }
}
