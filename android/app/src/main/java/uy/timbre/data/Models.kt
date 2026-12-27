package uy.timbre.data

import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** Contrato: backend/docs/openapi.json. Los campos que la app no usa se ignoran. */
val AppJson = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    coerceInputValues = true
}

@Serializable
data class Range(val days: List<Int>, val start: String, val end: String)

/** Franja horaria semanal. Un rango puede cruzar la medianoche; `days` es el día en que empieza. */
@Serializable
data class Schedule(val enabled: Boolean, val tz: String, val ranges: List<Range>) {
    fun covers(at: Instant): Boolean {
        if (!enabled) return false
        val zone = runCatching { ZoneId.of(tz) }.getOrDefault(ZoneId.systemDefault())
        val local = at.atZone(zone)
        val today = local.dayOfWeek.value
        val yesterday = if (today == 1) 7 else today - 1
        val now = local.toLocalTime()
        return ranges.any { r ->
            val start = LocalTime.parse(r.start)
            val end = LocalTime.parse(r.end)
            if (start < end) today in r.days && now >= start && now < end
            else (today in r.days && now >= start) || (yesterday in r.days && now < end)
        }
    }
}

@Serializable
data class Wifi(val id: String = "", val ssid: String, val bssid: String? = null, val label: String? = null)

@Serializable
data class QuickMessage(val id: String, val text: String, val effect: String = "none")

@Serializable
data class Household(
    val id: String = "",
    @SerialName("address_line") val address: String = "",
    @SerialName("display_name") val displayName: String? = null,
    @SerialName("visitor_note") val visitorNote: String? = null,
    @SerialName("geo_lat") val lat: Double? = null,
    @SerialName("geo_lng") val lng: Double? = null,
    @SerialName("geo_radius_m") val radiusM: Int = 80,
    @SerialName("phase1_timeout_s") val phase1TimeoutS: Int = 25,
    @SerialName("ack_window_s") val ackWindowS: Int = 8,
    @SerialName("visit_timeout_s") val visitTimeoutS: Int = 120,
    @SerialName("allow_calls") val allowCalls: Boolean = true,
    @SerialName("allow_video") val allowVideo: Boolean = true,
    @SerialName("allow_voice_messages") val allowVoiceMessages: Boolean = true,
    @SerialName("voice_message_max_s") val voiceMessageMaxS: Int = 60,
    @SerialName("call_max_s") val callMaxS: Int = 300,
    val paused: Boolean = false,
    @SerialName("quiet_hours") val quietHours: Schedule? = null,
    @SerialName("quick_messages") val quickMessages: List<QuickMessage> = emptyList(),
    val wifi: List<Wifi> = emptyList(),
    @SerialName("qr_url") val qrUrl: String? = null,
    @SerialName("qr_short_url") val qrShortUrl: String? = null,
)

@Serializable
data class Profile(
    val id: String,
    @SerialName("display_name") val name: String,
    val role: String = "member",
    @SerialName("dnd_until") val dndUntil: String? = null,
    @SerialName("dnd_schedule") val dndSchedule: Schedule? = null,
    @SerialName("notify_when_away") val notifyWhenAway: Boolean = true,
    @SerialName("recent_activity_min") val recentActivityMin: Int = 15,
) {
    val isAdmin get() = role == "admin"
    fun dndAt(now: Instant) =
        (dndUntil?.let { runCatching { Instant.parse(it) }.getOrNull()?.isAfter(now) } ?: false) || (dndSchedule?.covers(now) ?: false)
}

@Serializable
data class MemberRef(val id: String, @SerialName("display_name") val name: String = "")

@Serializable
data class MemberVisit(
    @SerialName("visit_id") val id: String,
    val state: String,
    val phase: Int = 1,
    val quiet: Boolean = false,
    val test: Boolean = false,
    @SerialName("created_at") val createdAt: String? = null,
    @SerialName("owner_member") val owner: MemberRef? = null,
    @SerialName("exclusive_member") val exclusive: MemberRef? = null,
    @SerialName("call_media") val media: String? = null,
    @SerialName("end_reason") val endReason: String? = null,
    val ringing: List<MemberRef> = emptyList(),
) {
    val isFinal get() = state in FINAL
    val isCallRequest get() = state == "CALL_REQUESTED"
    /** Estados en los que la casa todavía tiene que responder. */
    val isWaiting get() = isCallRequest || state == "RINGING_P1" || state == "RINGING_P2"
    val inCall get() = state == "CALL_CONNECTING" || state == "IN_CALL"
    val isVideo get() = media == "video"

    companion object {
        val FINAL = setOf("ENDED", "EXPIRED", "CANCELLED")
    }
}

@Serializable
data class IceServer(val urls: List<String>, val username: String? = null, val credential: String? = null)

@Serializable
data class VisitResponse(
    val visit: MemberVisit,
    @SerialName("last_seq") val lastSeq: Int? = null,
    @SerialName("ice_servers") val iceServers: List<IceServer> = emptyList(),
)

@Serializable
data class Linked(@SerialName("device_token") val deviceToken: String, val member: Profile, val household: Household)

@Serializable
data class DeviceInfo(
    @SerialName("fcm_token") val fcmToken: String? = null,
    @SerialName("app_version") val appVersion: String,
    @SerialName("android_version") val androidVersion: String,
    val model: String,
)

@Serializable
data class DeviceResponse(@SerialName("device_token") val deviceToken: String? = null)

@Serializable
data class Audio(val mime: String, @SerialName("duration_s") val durationS: Double = 0.0, val url: String)

@Serializable
data class VisitorMessage(
    val id: String,
    @SerialName("created_at") val createdAt: String,
    val text: String? = null,
    val heard: Boolean = false,
    val audio: Audio? = null,
)

@Serializable
data class HistoryVisit(
    @SerialName("visit_id") val id: String,
    @SerialName("created_at") val createdAt: String,
    val result: String,
    @SerialName("end_reason") val endReason: String? = null,
    val quiet: Boolean = false,
    @SerialName("handled_action") val action: String? = null,
    @SerialName("owner_member") val owner: MemberRef? = null,
    @SerialName("call_duration_s") val callDurationS: Int? = null,
    val messages: List<VisitorMessage> = emptyList(),
)

@Serializable
data class History(
    val visits: List<HistoryVisit>,
    @SerialName("unheard_count") val unheard: Int = 0,
    @SerialName("next_cursor") val nextCursor: String? = null,
)

@Serializable
data class MemberDevice(
    val model: String? = null,
    @SerialName("app_version") val appVersion: String? = null,
    val status: String? = null,
    @SerialName("last_seen_at") val lastSeenAt: String? = null,
)

@Serializable
data class Member(
    val id: String,
    @SerialName("display_name") val name: String,
    val role: String,
    val status: String,
    val device: MemberDevice? = null,
)

@Serializable
data class Invite(
    val id: String,
    val code: String,
    val role: String,
    @SerialName("member_id") val memberId: String? = null,
    @SerialName("expires_at") val expiresAt: String,
    val url: String? = null,
)

@Serializable
data class Members(val members: List<Member>, val invites: List<Invite> = emptyList())

@Serializable
data class AppRelease(
    @SerialName("version_code") val versionCode: Int,
    @SerialName("version_name") val versionName: String,
    val url: String,
    val sha256: String,
    @SerialName("min_supported_version_code") val minSupported: Int,
    val changelog: String = "",
)

@Serializable
data class ApiErrorBody(val error: Detail) {
    @Serializable
    data class Detail(val code: String, val message: String, @SerialName("owner_member") val owner: MemberRef? = null)
}
