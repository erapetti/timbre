package uy.timbre.call

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.telecom.DisconnectCause
import android.util.Log
import androidx.core.content.getSystemService
import androidx.core.telecom.CallAttributesCompat
import androidx.core.telecom.CallControlResult
import androidx.core.telecom.CallEndpointCompat
import androidx.core.telecom.CallsManager
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** Por dónde sale el audio: altavoz, auricular del teléfono, Bluetooth o con cable. */
data class AudioOutput(val name: String, val speaker: Boolean, internal val endpoint: CallEndpointCompat? = null)

/**
 * Registra la llamada en Telecom (self-managed): se integra con Bluetooth y auriculares y le da
 * prioridad a las llamadas telefónicas. Si Telecom la rechaza, maneja el audio directamente.
 */
class CallAudio(private val context: Context, private val scope: CoroutineScope, private val session: CallSession, private val hangup: () -> Unit) {
    private val audio = context.getSystemService<AudioManager>()!!
    private val finished = CompletableDeferred<Unit>()
    private var select: ((AudioOutput) -> Unit)? = null
    private var job: Job? = null
    private var focus: AudioFocusRequest? = null

    fun start(video: Boolean) {
        job = scope.launch {
            try {
                telecom(video)
            } catch (e: Exception) {
                if (e is kotlinx.coroutines.CancellationException) throw e
                Log.w("Timbre", "Telecom no aceptó la llamada", e)
                if (!finished.isCompleted) direct(video)
            }
        }
    }

    fun use(output: AudioOutput) {
        select?.invoke(output)
    }

    fun stop() {
        finished.complete(Unit)
        focus?.let { audio.abandonAudioFocusRequest(it) }
        focus = null
    }

    private suspend fun telecom(video: Boolean) {
        val manager = CallsManager(context)
        manager.registerAppWithTelecom(CallsManager.CAPABILITY_BASELINE or CallsManager.CAPABILITY_SUPPORTS_VIDEO_CALLING)
        val type = if (video) CallAttributesCompat.CALL_TYPE_VIDEO_CALL else CallAttributesCompat.CALL_TYPE_AUDIO_CALL
        manager.addCall(
            CallAttributesCompat("Timbre de casa", Uri.parse("timbre:puerta"), CallAttributesCompat.DIRECTION_INCOMING, type),
            onAnswer = {},
            onDisconnect = { if (!finished.isCompleted) hangup() },
            onSetActive = { session.hold(false) },
            onSetInactive = { session.hold(true) },
        ) {
            launch {
                // Antes de Android 14, core-telecom 1.1.0 pierde el paso a "activa" si se contesta antes de que el
                // sistema termine de registrar la llamada. La primera salida de audio llega después de eso.
                withTimeoutOrNull(2000) { currentCallEndpoint.first() }
                val result = answer(type)
                if (result is CallControlResult.Error) Log.w("Timbre", "Telecom no pasó la llamada a activa (${result.errorCode})")
            }
            launch {
                finished.await()
                disconnect(DisconnectCause(DisconnectCause.LOCAL))
            }
            select = { output -> output.endpoint?.let { launch { requestEndpointChange(it) } } }
            launch {
                combine(availableEndpoints, currentCallEndpoint) { all, now -> all.map(::output) to output(now) }
                    .collect { (all, now) -> session.outputs(all, now) }
            }
            // En voz el audio sale por el auricular; en video, por el altavoz, salvo que haya auriculares conectados.
            if (video) launch {
                val all = availableEndpoints.first { list -> list.any { it.type == CallEndpointCompat.TYPE_SPEAKER } }
                if (all.none { it.type == CallEndpointCompat.TYPE_BLUETOOTH || it.type == CallEndpointCompat.TYPE_WIRED_HEADSET }) {
                    requestEndpointChange(all.first { it.type == CallEndpointCompat.TYPE_SPEAKER })
                }
            }
        }
    }

    private fun output(e: CallEndpointCompat) = AudioOutput(
        when (e.type) {
            CallEndpointCompat.TYPE_SPEAKER -> "Altavoz"
            CallEndpointCompat.TYPE_EARPIECE -> "Teléfono"
            CallEndpointCompat.TYPE_WIRED_HEADSET -> "Auriculares"
            else -> e.name.toString()
        },
        e.type == CallEndpointCompat.TYPE_SPEAKER, e,
    )

    private suspend fun direct(video: Boolean) {
        val previous = audio.mode
        audio.mode = AudioManager.MODE_IN_COMMUNICATION
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setOnAudioFocusChangeListener { session.hold(it < 0) }
            .build()
        focus = request
        audio.requestAudioFocus(request)
        val speaker = AudioOutput("Altavoz", true)
        val phone = AudioOutput("Teléfono", false)
        select = { output ->
            route(output.speaker)
            session.outputs(listOf(phone, speaker), output)
        }
        use(if (video) speaker else phone)
        try {
            finished.await()
        } finally {
            route(false)
            audio.mode = previous
        }
    }

    @Suppress("DEPRECATION")
    private fun route(speaker: Boolean) {
        if (Build.VERSION.SDK_INT >= 31) {
            val device = audio.availableCommunicationDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
            if (speaker && device != null) audio.setCommunicationDevice(device) else audio.clearCommunicationDevice()
        } else audio.isSpeakerphoneOn = speaker
    }
}
