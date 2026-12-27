package uy.timbre

import org.junit.Assert.assertEquals
import org.junit.Test
import uy.timbre.ring.Conditions
import uy.timbre.ring.Place
import uy.timbre.ring.Presence
import uy.timbre.ring.Reason
import uy.timbre.ring.Source
import uy.timbre.ring.decide

class DecisionTest {
    private val home = Conditions(phase = 1, place = Place(Presence.HOME, Source.WIFI))
    private val away = home.copy(place = Place(Presence.AWAY, Source.GPS))
    private val unknown = home.copy(place = Place(Presence.UNKNOWN, Source.NONE))

    @Test fun `en casa suena en las dos fases`() {
        assertEquals(Reason.RINGING, decide(home))
        assertEquals(Reason.RINGING, decide(home.copy(phase = 2)))
    }

    @Test fun `afuera o sin ubicación solo suena en la fase 2`() {
        for (c in listOf(away, unknown)) {
            assertEquals(Reason.AWAY, decide(c))
            assertEquals(Reason.RINGING, decide(c.copy(phase = 2)))
        }
    }

    @Test fun `afuera no suena si pidió que no le avisen`() {
        assertEquals(Reason.AWAY, decide(away.copy(phase = 2, notifyWhenAway = false)))
        assertEquals(Reason.RINGING, decide(home.copy(phase = 2, notifyWhenAway = false)))
    }

    @Test fun `no molestar silencia las dos fases`() {
        assertEquals(Reason.APP_DND, decide(home.copy(appDnd = true)))
        assertEquals(Reason.APP_DND, decide(away.copy(phase = 2, appDnd = true)))
        assertEquals(Reason.SYSTEM_DND, decide(home.copy(systemDnd = true)))
    }

    @Test fun `en la franja de silencio solo suena si hubo actividad reciente`() {
        assertEquals(Reason.QUIET_INACTIVE, decide(home.copy(quiet = true)))
        assertEquals(Reason.RINGING, decide(home.copy(quiet = true, recentActivity = true)))
    }

    @Test fun `quien pasó la visita no vuelve a sonar`() =
        assertEquals(Reason.PASSED, decide(home.copy(phase = 2, passed = true)))

    @Test fun `durante una llamada no suena otra visita`() =
        assertEquals(Reason.IN_CALL, decide(home.copy(inCall = true, test = true)))

    @Test fun `la prueba ignora todo salvo el silencio del sistema`() {
        val test = away.copy(test = true, appDnd = true, quiet = true)
        assertEquals(Reason.RINGING, decide(test))
        assertEquals(Reason.SYSTEM_DND, decide(test.copy(systemDnd = true)))
    }

    @Test fun `la llamada exclusiva suena aunque ya no esté en casa`() =
        assertEquals(Reason.RINGING, decide(away.copy(exclusive = true, appDnd = true)))
}
