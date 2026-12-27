package uy.timbre.data

import java.io.IOException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

/** El servidor rechazó el pedido. `message` está en español y se puede mostrar. */
class ApiException(val status: Int, val code: String, message: String, val owner: MemberRef? = null) : Exception(message)

fun Throwable.userMessage(): String = when (this) {
    is ApiException -> message.orEmpty()
    is IOException -> "No hay conexión con el servidor. Probá de nuevo."
    else -> "Algo falló. Probá de nuevo."
}

class Api(private val base: String, val http: OkHttpClient, private val store: Store) {
    private val json = "application/json".toMediaType()

    fun url(path: String): String = base + path

    suspend fun accept(code: String, name: String?, device: DeviceInfo): Linked =
        call("POST", "/api/v1/invites/${segment(code)}/accept", buildJsonObject {
            name?.let { put("display_name", it) }
            put("device", AppJson.encodeToJsonElement(device))
        }, auth = false)

    suspend fun me(): Profile = call("GET", "/api/v1/me")
    suspend fun patchMe(change: JsonObjectBuilder.() -> Unit): Profile = call("PATCH", "/api/v1/me", buildJsonObject(change))
    suspend fun putDevice(device: DeviceInfo): DeviceResponse = call("PUT", "/api/v1/me/device", AppJson.encodeToJsonElement(device))
    suspend fun testRing() = send("POST", "/api/v1/me/device/test-ring")

    suspend fun household(): Household = call("GET", "/api/v1/household")
    suspend fun patchHousehold(change: JsonObjectBuilder.() -> Unit): Household = call("PATCH", "/api/v1/household", buildJsonObject(change))
    suspend fun rotateQr() = send("POST", "/api/v1/household/rotate-qr")
    suspend fun addWifi(ssid: String, bssid: String?, label: String?) = send("POST", "/api/v1/household/wifi", buildJsonObject {
        put("ssid", ssid); put("bssid", bssid); put("label", label)
    })
    suspend fun renameWifi(id: String, label: String?) = send("PATCH", "/api/v1/household/wifi/$id", buildJsonObject { put("label", label) })
    suspend fun deleteWifi(id: String) = send("DELETE", "/api/v1/household/wifi/$id")

    suspend fun members(): Members = call("GET", "/api/v1/household/members")
    suspend fun invite(role: String, memberId: String? = null): Invite =
        call("POST", "/api/v1/household/members", buildJsonObject { put("role", role); memberId?.let { put("member_id", it) } })
    suspend fun deleteInvite(id: String) = send("DELETE", "/api/v1/household/invites/$id")
    suspend fun patchMember(id: String, change: JsonObjectBuilder.() -> Unit) = send("PATCH", "/api/v1/household/members/$id", buildJsonObject(change))
    suspend fun revokeDevice(id: String) = send("DELETE", "/api/v1/household/members/$id/device")
    suspend fun removeMember(id: String) = send("DELETE", "/api/v1/household/members/$id")

    suspend fun visit(id: String): VisitResponse = call("GET", "/api/v1/member/visits/${segment(id)}")
    suspend fun ack(id: String, phase: Int, presence: String, source: String, willRing: Boolean, reason: String): VisitResponse =
        call("POST", "/api/v1/member/visits/${segment(id)}/ack", buildJsonObject {
            put("phase", phase); put("presence", presence); put("source", source); put("will_ring", willRing); put("reason", reason)
        })
    suspend fun action(id: String, type: String, extra: JsonObjectBuilder.() -> Unit = {}): VisitResponse =
        call("POST", "/api/v1/member/visits/${segment(id)}/actions", buildJsonObject { put("type", type); extra() })

    suspend fun history(cursor: String? = null): History =
        call("GET", "/api/v1/history?limit=30" + (cursor?.let { "&cursor=${segment(it)}" } ?: ""))
    suspend fun heard(messageId: String) = send("POST", "/api/v1/history/messages/$messageId/heard")
    suspend fun deleteMessage(messageId: String) = send("DELETE", "/api/v1/history/messages/$messageId")

    /** null si todavía no se publicó ninguna versión. */
    suspend fun latestRelease(): AppRelease? = try {
        call("GET", "/api/v1/app/latest")
    } catch (e: ApiException) {
        if (e.status == 404) null else throw e
    }

    private suspend inline fun <reified T> call(method: String, path: String, body: JsonElement? = null, auth: Boolean = true): T =
        AppJson.decodeFromString(send(method, path, body, auth))

    private suspend fun send(method: String, path: String, body: JsonElement? = null, auth: Boolean = true): String {
        val used = store.token
        val payload = body?.let { AppJson.encodeToString(it).toRequestBody(json) }
            ?: if (method == "GET" || method == "DELETE") null else ByteArray(0).toRequestBody(null)
        val request = Request.Builder().url(base + path).method(method, payload).apply {
            if (auth) header("Authorization", "Bearer ${used ?: throw ApiException(401, "unlinked", "Este teléfono no está vinculado")}")
        }.build()
        val (code, text) = http.newCall(request).await()
        if (code in 200..299) return text
        val error = runCatching { AppJson.decodeFromString<ApiErrorBody>(text).error }.getOrNull()
        // Solo un 401 del propio backend desvincula, y solo si el token no cambió mientras tanto.
        if (auth && code == 401 && error?.code == "unauthorized" && store.token == used) store.unlink()
        throw ApiException(code, error?.code ?: "http_$code", error?.message ?: "El servidor respondió con un error ($code)", error?.owner)
    }

    /** Lee el cuerpo en el hilo de OkHttp: la lectura también bloquea. */
    private suspend fun Call.await(): Pair<Int, String> = suspendCancellableCoroutine { cont ->
        cont.invokeOnCancellation { cancel() }
        enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = cont.resumeWithException(e)
            override fun onResponse(call: Call, response: Response) {
                val result = runCatching { response.use { it.code to it.body.string() } }
                result.fold(cont::resume, cont::resumeWithException)
            }
        })
    }

    /** Escapa un valor que va en la URL: los códigos y los id pueden venir de un QR o de un push. */
    private fun segment(value: String) = "http://x".toHttpUrl().newBuilder().addPathSegment(value).build().encodedPathSegments[0]
}

fun JsonObject.text(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content
