package uy.timbre.ring

import android.content.Intent
import uy.timbre.App
import uy.timbre.ui.RingActivity

/** Lo que el motor de visitas le pide a Android. */
class AndroidPhone(private val app: App) : Phone {
    override suspend fun place(): Place =
        app.store.session.value?.household?.let { app.sensors.place(it) } ?: Place(Presence.UNKNOWN, Source.NONE)

    override fun systemSilenced() = app.sensors.systemSilenced()
    override suspend fun recentActivity(minutes: Int) = app.sensors.recentActivity(minutes) != null
    override fun ring(tone: Tone) = app.ringer.start(tone)
    override fun ringOnce(tone: Tone) = app.ringer.once(tone)
    override fun quiet() = app.ringer.stop()

    /** Con la app a la vista se abre directo; si no, la abre la notificación de pantalla completa. */
    override fun openScreen(visitId: String) {
        if (app.visible && RingActivity.showing != visitId) app.startActivity(RingActivity.intent(app, visitId, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    override fun show(live: Collection<Live>) {
        val me = app.store.session.value?.me?.id
        val inCall = app.calls.activeVisit
        val first = live.firstOrNull { it.visit.id == inCall } ?: live.firstOrNull { it.sounding }
        VisitService.show(app, first?.let {
            val call = it.visit.id == inCall
            VisitService.Content(it.visit.id, if (call) app.notices.inCall(it) else app.notices.incoming(it), call, app.calls.session.value?.state?.value?.camera == true)
        })
        for (l in live) {
            val v = l.visit
            val mine = v.owner?.id == me
            when {
                l === first -> app.notices.forget(v.id)
                l.sounding -> app.notices.post(v.id, app.notices.incoming(l))
                mine && v.state == "GOING" -> app.notices.post(v.id, app.notices.going(l))
                v.isWaiting && (v.exclusive == null || v.exclusive.id == me) -> when {
                    l.passed -> app.notices.cancel(v.id)
                    l.reason != null && l.reason != Reason.RINGING -> app.notices.post(v.id, app.notices.silent(l))
                }
                else -> app.notices.announceResult(v, mine)
            }
        }
    }
}
