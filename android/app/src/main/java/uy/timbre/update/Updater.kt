package uy.timbre.update

import android.app.DownloadManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log
import androidx.core.content.IntentCompat
import androidx.core.content.getSystemService
import androidx.core.net.toUri
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import uy.timbre.BuildConfig
import uy.timbre.app
import uy.timbre.data.Api
import uy.timbre.data.AppJson
import uy.timbre.data.AppRelease
import uy.timbre.data.Store

fun sha256(input: InputStream): String {
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(64 * 1024)
    while (true) {
        val n = input.read(buffer)
        if (n < 0) break
        digest.update(buffer, 0, n)
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
}

sealed interface UpdateState {
    data object Idle : UpdateState
    data class Downloading(val percent: Int) : UpdateState
    data object Installing : UpdateState
    data class Failed(val message: String) : UpdateState
}

/** Actualización del APK fuera de Google Play (SPECS 11). */
class Updater(private val context: Context, private val api: Api, private val store: Store) {
    private val available = MutableStateFlow(store.release?.let { runCatching { AppJson.decodeFromString<AppRelease>(it) }.getOrNull() }?.takeIf(::isNewer))
    val release: StateFlow<AppRelease?> = available
    private val progress = MutableStateFlow<UpdateState>(UpdateState.Idle)
    val state: StateFlow<UpdateState> = progress

    private fun isNewer(r: AppRelease) = r.versionCode > BuildConfig.VERSION_CODE

    /** La versión instalada ya no sirve: la app solo deja actualizar, pero el timbre sigue sonando. */
    fun isRequired(r: AppRelease) = BuildConfig.VERSION_CODE < r.minSupported

    suspend fun check(): AppRelease? {
        val latest = api.latestRelease()
        store.release = latest?.let { AppJson.encodeToString(it) }
        available.value = latest?.takeIf(::isNewer)
        return available.value
    }

    fun schedule() {
        val work = PeriodicWorkRequestBuilder<DailyWorker>(24, TimeUnit.HOURS).setInitialDelay(24, TimeUnit.HOURS).build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork("diario", ExistingPeriodicWorkPolicy.KEEP, work)
    }

    suspend fun install(r: AppRelease) {
        if (progress.value is UpdateState.Downloading || progress.value is UpdateState.Installing) return
        val file = File(context.getExternalFilesDir(null) ?: context.filesDir, "timbre-${r.versionCode}.apk")
        try {
            progress.value = UpdateState.Downloading(0)
            withContext(Dispatchers.IO) { file.delete() }
            download(r.url, file)
            val hash = withContext(Dispatchers.IO) { file.inputStream().use(::sha256) }
            if (!hash.equals(r.sha256, ignoreCase = true)) throw UpdateException("El archivo descargado no coincide con el publicado. No se instaló.")
            progress.value = UpdateState.Installing
            withContext(Dispatchers.IO) { commit(file) }
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) {
                progress.value = UpdateState.Idle
                throw e
            }
            Log.w("Timbre", "Falló la actualización", e)
            failed((e as? UpdateException)?.message ?: "No se pudo descargar la actualización")
        } finally {
            withContext(kotlinx.coroutines.NonCancellable + Dispatchers.IO) { file.delete() }
        }
    }

    fun failed(message: String) {
        progress.value = UpdateState.Failed(message)
    }

    private class UpdateException(message: String) : Exception(message)

    private suspend fun download(url: String, file: File) {
        val manager = context.getSystemService<DownloadManager>()!!
        val id = manager.enqueue(
            DownloadManager.Request(url.toUri()).setTitle("Actualización del timbre").setDestinationUri(android.net.Uri.fromFile(file))
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE))
        var done = false
        try {
            while (!done) {
                delay(300)
                manager.query(DownloadManager.Query().setFilterById(id)).use { c ->
                    if (!c.moveToFirst()) throw UpdateException("Se canceló la descarga")
                    fun value(column: String) = c.getLong(c.getColumnIndexOrThrow(column))
                    when (value(DownloadManager.COLUMN_STATUS).toInt()) {
                        DownloadManager.STATUS_SUCCESSFUL -> done = true
                        DownloadManager.STATUS_FAILED -> throw UpdateException("No se pudo descargar la actualización")
                    }
                    val total = value(DownloadManager.COLUMN_TOTAL_SIZE_BYTES)
                    if (total > 0) progress.value = UpdateState.Downloading((value(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR) * 100 / total).toInt())
                }
            }
        } finally {
            if (!done) manager.remove(id)
        }
    }

    /** Android verifica además que la firma sea la misma que la de la versión instalada. */
    private fun commit(file: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            setSize(file.length())
        }
        installer.openSession(installer.createSession(params)).use { session ->
            session.openWrite("timbre.apk", 0, file.length()).use { out ->
                file.inputStream().use { it.copyTo(out) }
                session.fsync(out)
            }
            val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0 // el instalador agrega el resultado
            val target = PendingIntent.getBroadcast(context, 0, Intent(context, InstallReceiver::class.java), PendingIntent.FLAG_UPDATE_CURRENT or mutable)
            session.commit(target.intentSender)
        }
    }

    fun installResult(intent: Intent) {
        when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirm = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java) ?: return
                context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PackageInstaller.STATUS_SUCCESS -> progress.value = UpdateState.Idle
            PackageInstaller.STATUS_FAILURE_ABORTED -> progress.value = UpdateState.Idle
            else -> failed("Android no pudo instalar la actualización (código $status)")
        }
    }
}

class InstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = context.app.updater.installResult(intent)
}

/** Una vez por día: versión nueva, y perfil, hogar y token al día aunque nadie abra la app. */
class DailyWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext.app
        if (app.store.session.value == null) return Result.success()
        return runCatching {
            withContext(Dispatchers.Main) { app.sync() }
            app.updater.check()?.let { app.notices.update(it.versionName) }
        }.fold({ Result.success() }, { if (runAttemptCount < 3) Result.retry() else Result.failure() })
    }
}
