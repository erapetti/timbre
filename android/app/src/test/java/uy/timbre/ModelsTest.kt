package uy.timbre

import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import uy.timbre.data.AppJson
import uy.timbre.data.MemberVisit
import uy.timbre.data.Profile
import uy.timbre.data.Range
import uy.timbre.data.Schedule
import uy.timbre.ui.inviteCode
import uy.timbre.update.sha256

class ModelsTest {
    /** Lunes a viernes de 22 a 7 en Montevideo (UTC-3). */
    private val night = Schedule(true, "America/Montevideo", listOf(Range(listOf(1, 2, 3, 4, 5), "22:00", "07:00")))
    private fun at(local: String) = Instant.parse("${local}:00-03:00".let { java.time.OffsetDateTime.parse(it).toInstant().toString() })

    @Test fun `una franja que cruza la medianoche pertenece al día en que empieza`() {
        assertTrue(night.covers(at("2026-01-05T22:00"))) // lunes
        assertTrue(night.covers(at("2026-01-06T06:59")))
        assertFalse(night.covers(at("2026-01-06T07:00")))
        assertTrue(night.covers(at("2026-01-10T03:00"))) // sábado de madrugada: empezó el viernes
        assertFalse(night.covers(at("2026-01-10T23:00")))
        assertFalse(night.covers(at("2026-01-05T03:00"))) // lunes de madrugada: el domingo no está
    }

    @Test fun `una franja del mismo día incluye el inicio y no el final`() {
        val nap = Schedule(true, "America/Montevideo", listOf(Range(listOf(7), "14:00", "16:00")))
        assertTrue(nap.covers(at("2026-01-11T14:00")))
        assertFalse(nap.covers(at("2026-01-11T16:00")))
        assertFalse(nap.copy(enabled = false).covers(at("2026-01-11T15:00")))
    }

    @Test fun `no molestar por fecha o por franja`() {
        val now = at("2026-01-05T12:00")
        val me = Profile("m", "Ana")
        assertFalse(me.dndAt(now))
        assertTrue(me.copy(dndUntil = "2026-01-05T15:00:01.000Z").dndAt(now))
        assertFalse(me.copy(dndUntil = "2026-01-05T15:00:00.000Z").dndAt(now))
        assertTrue(me.copy(dndSchedule = night).dndAt(at("2026-01-05T23:00")))
    }

    @Test fun `los campos desconocidos y los nulos no rompen la lectura`() {
        val v = AppJson.decodeFromString<MemberVisit>("""{"visit_id":"v","state":"ESTADO_NUEVO","phase":null,"otro":{"a":1}}""")
        assertEquals(1, v.phase)
        assertFalse(v.isFinal || v.isWaiting || v.inCall)
    }

    @Test fun `el código de invitación se lee escrito o desde el QR`() {
        assertEquals("ABCD2345", inviteCode(" abcd-2345 "))
        assertEquals("ABCD2345", inviteCode("https://timbre.example/app#invite=ABCD2345"))
        assertNull(inviteCode("ABCD234"))
        assertNull(inviteCode("ABCD0O1I")) // caracteres que los códigos no usan
        assertNull(inviteCode("https://otra-cosa.example/"))
    }

    @Test fun `sha256 en hexadecimal`() =
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", sha256("abc".byteInputStream()))
}
