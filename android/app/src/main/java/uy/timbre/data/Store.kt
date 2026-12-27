package uy.timbre.data

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.core.content.edit
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.encodeToString

/** Cifra el device token. En los tests se reemplaza: la JVM no tiene Android Keystore. */
interface SecretBox {
    fun seal(plain: ByteArray): ByteArray
    fun open(sealed: ByteArray): ByteArray
}

/** AES-256-GCM con una clave que no sale del Android Keystore. */
class KeystoreBox : SecretBox {
    private val key: SecretKey by lazy {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        store.getKey(ALIAS, null) as SecretKey? ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build(),
            )
            generateKey()
        }
    }

    override fun seal(plain: ByteArray): ByteArray = Cipher.getInstance(MODE).run {
        init(Cipher.ENCRYPT_MODE, key)
        iv + doFinal(plain)
    }

    override fun open(sealed: ByteArray): ByteArray = Cipher.getInstance(MODE).run {
        init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, sealed, 0, IV))
        doFinal(sealed, IV, sealed.size - IV)
    }

    private companion object {
        const val ALIAS = "timbre-device-token"
        const val MODE = "AES/GCM/NoPadding"
        const val IV = 12
    }
}

/** Lo que la app sabe sin preguntarle al servidor. Alcanza para decidir si suena. */
data class Session(val me: Profile, val household: Household)

class Store(context: Context, private val box: SecretBox = KeystoreBox()) {
    private val prefs: SharedPreferences = context.getSharedPreferences("timbre", Context.MODE_PRIVATE)

    @Volatile
    var token: String? = prefs.getString(TOKEN, null)?.let { saved ->
        // Si el Keystore perdió la clave no hay forma de recuperar el token: hay que volver a vincular.
        runCatching { String(box.open(Base64.decode(saved, Base64.NO_WRAP))) }.getOrNull()
    }
        private set

    private val sessionState = MutableStateFlow(if (token == null) null else readSession())
    val session: StateFlow<Session?> = sessionState

    private fun readSession(): Session? = runCatching {
        Session(
            AppJson.decodeFromString<Profile>(prefs.getString(PROFILE, null)!!),
            AppJson.decodeFromString<Household>(prefs.getString(HOUSEHOLD, null)!!),
        )
    }.getOrNull()

    fun link(linked: Linked) {
        saveToken(linked.deviceToken)
        save(linked.member, linked.household)
    }

    fun saveToken(value: String) {
        token = value
        prefs.edit(commit = true) { putString(TOKEN, Base64.encodeToString(box.seal(value.toByteArray()), Base64.NO_WRAP)) }
    }

    fun save(me: Profile? = null, household: Household? = null) {
        val next = Session(me ?: sessionState.value?.me ?: return, household ?: sessionState.value?.household ?: return)
        prefs.edit {
            putString(PROFILE, AppJson.encodeToString(next.me))
            putString(HOUSEHOLD, AppJson.encodeToString(next.household))
        }
        sessionState.value = next
    }

    /** El servidor revocó este teléfono: se olvidan los datos de la casa. */
    fun unlink() {
        token = null
        prefs.edit(commit = true) { clear() }
        sessionState.value = null
    }

    var onboarded by boolean("onboarded", false)
    var volume by int("volume", 100)
    var toneBell by string("tone_bell")
    var toneCall by string("tone_call")
    /** Identifica al teléfono ante el backend cuando la app se compiló sin Firebase (solo debug). */
    var debugPushId by string("debug_push_id")

    var lastPushAt by long("last_push_at")
    var lastPushKind by string("last_push_kind")
    var lastRingLatencyMs by long("last_ring_latency")

    var moving by boolean("moving", false)
    var movedAt by long("moved_at")
    var lastLocation by string("last_location")
    var release by string("release")

    private fun boolean(key: String, def: Boolean) = Pref({ prefs.getBoolean(key, def) }) { putBoolean(key, it) }
    private fun int(key: String, def: Int) = Pref({ prefs.getInt(key, def) }) { putInt(key, it) }
    private fun long(key: String) = Pref({ prefs.getLong(key, 0) }) { putLong(key, it) }
    private fun string(key: String) = Pref({ prefs.getString(key, null) }) { putString(key, it) }

    private inner class Pref<T>(private val read: () -> T, private val write: SharedPreferences.Editor.(T) -> Unit) {
        operator fun getValue(owner: Any?, property: Any?): T = read()
        operator fun setValue(owner: Any?, property: Any?, value: T) = prefs.edit { write(value) }
    }

    private companion object {
        const val TOKEN = "token"
        const val PROFILE = "profile"
        const val HOUSEHOLD = "household"
    }
}
