package uy.timbre.ring

enum class Presence { HOME, AWAY, UNKNOWN }
enum class Source { WIFI, GPS, NONE }
data class Place(val presence: Presence, val source: Source)

/** Motivos del ack (SPECS 5.1, visit_ack). */
enum class Reason { RINGING, AWAY, APP_DND, SYSTEM_DND, QUIET_INACTIVE, PASSED, IN_CALL }

/** Todo lo que influye en si este teléfono suena. */
data class Conditions(
    val phase: Int,
    val place: Place,
    /** "Probar timbre": solo importa si el teléfono puede sonar. */
    val test: Boolean = false,
    /** La llamada se le ofrece solo a este miembro, que ya había dicho "Voy" (7.3-a). */
    val exclusive: Boolean = false,
    val passed: Boolean = false,
    val inCall: Boolean = false,
    val appDnd: Boolean = false,
    val systemDnd: Boolean = false,
    val quiet: Boolean = false,
    val recentActivity: Boolean = false,
    val notifyWhenAway: Boolean = true,
)

/** Regla de SPECS 8.2 (punto 4) y 7.3 h a k. */
fun decide(c: Conditions): Reason = when {
    c.inCall -> Reason.IN_CALL
    c.systemDnd -> Reason.SYSTEM_DND
    c.test || c.exclusive -> Reason.RINGING
    c.passed -> Reason.PASSED
    // Una presencia desconocida se trata como "fuera".
    c.place.presence != Presence.HOME && (c.phase == 1 || !c.notifyWhenAway) -> Reason.AWAY
    c.appDnd -> Reason.APP_DND
    c.quiet && !c.recentActivity -> Reason.QUIET_INACTIVE
    else -> Reason.RINGING
}
