package uy.timbre.ring

import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.content.getSystemService
import androidx.core.net.toUri
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import uy.timbre.R
import uy.timbre.data.Store

/** Patrón A: timbre de puerta. Patrón B: llamada. */
enum class Tone { BELL, CALL }

class Ringer(private val context: Context, private val scope: CoroutineScope, private val store: Store) {
    private var player: MediaPlayer? = null
    private var limit: Job? = null
    private val vibrator: Vibrator? =
        if (Build.VERSION.SDK_INT >= 31) context.getSystemService<VibratorManager>()?.defaultVibrator else context.getSystemService()

    /** Suena en loop hasta stop() o hasta MAX_MS. */
    fun start(tone: Tone) {
        stop()
        play(tone, loop = true)
        vibrate(if (tone == Tone.BELL) BELL_WAVE else CALL_WAVE, repeat = 0)
        limit = scope.launch {
            delay(MAX_MS)
            stop()
        }
    }

    /** Aviso breve ("El visitante sigue esperando") o prueba del tono. */
    fun once(tone: Tone) {
        stop()
        play(tone, loop = false)
        vibrate(BELL_WAVE, repeat = -1)
        limit = scope.launch {
            delay(4000)
            stop()
        }
    }

    fun stop() {
        limit?.cancel()
        limit = null
        player?.release()
        player = null
        vibrator?.cancel()
    }

    private fun play(tone: Tone, loop: Boolean) {
        val chosen = (if (tone == Tone.BELL) store.toneBell else store.toneCall)?.toUri()
        // Un tono elegido puede haberse borrado del teléfono: queda el que trae la app.
        for (uri in listOfNotNull(chosen, default(tone), bundled(tone))) {
            val next = MediaPlayer()
            val started = runCatching {
                next.setAudioAttributes(attributes())
                next.setDataSource(context, uri)
                next.isLooping = loop
                val volume = store.volume / 100f
                next.setVolume(volume, volume)
                next.prepare()
                next.start()
            }.isSuccess
            if (started) {
                player = next
                return
            }
            next.release()
        }
    }

    private fun default(tone: Tone): Uri? =
        if (tone == Tone.CALL) RingtoneManager.getActualDefaultRingtoneUri(context, RingtoneManager.TYPE_RINGTONE) else null

    private fun bundled(tone: Tone): Uri =
        "android.resource://${context.packageName}/${if (tone == Tone.BELL) R.raw.ding_dong else R.raw.llamada}".toUri()

    /**
     * Con No molestar, el sistema calla el volumen de timbre aunque el usuario haya dejado pasar el
     * canal de esta app. Como la app solo suena en ese caso si el canal está permitido, usa el de alarma.
     */
    private fun attributes(): AudioAttributes {
        val dnd = context.getSystemService<NotificationManager>()!!.currentInterruptionFilter > NotificationManager.INTERRUPTION_FILTER_ALL
        return AudioAttributes.Builder()
            .setUsage(if (dnd) AudioAttributes.USAGE_ALARM else AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()
    }

    @Suppress("DEPRECATION")
    private fun vibrate(wave: LongArray, repeat: Int) {
        if (context.getSystemService<AudioManager>()!!.ringerMode == AudioManager.RINGER_MODE_SILENT) return
        val effect = VibrationEffect.createWaveform(wave, repeat)
        if (Build.VERSION.SDK_INT >= 33) vibrator?.vibrate(effect, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_RINGTONE))
        else vibrator?.vibrate(effect, attributes())
    }

    private companion object {
        const val MAX_MS = 60_000L
        val BELL_WAVE = longArrayOf(0, 250, 150, 400, 1700)
        val CALL_WAVE = longArrayOf(0, 1000, 1000)
    }
}
