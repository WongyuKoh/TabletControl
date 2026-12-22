package local.tabletcontrol.tablet

import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.core.content.FileProvider
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.withResumed
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal class TabletUpdates(private val activity: ComponentActivity) {
    private var updateJob: Job? = null
    private var pending: File? = null
    private var dialog: AlertDialog? = null
    private val settings = activity.registerForActivityResult(StartActivityForResult()) {
        if (pending == null) return@registerForActivityResult
        if (activity.packageManager.canRequestPackageInstalls()) install()
        else finish(R.string.update_not_allowed)
    }
    private val installer = activity.registerForActivityResult(StartActivityForResult()) {
        if (pending == null) return@registerForActivityResult
        if (it.resultCode == Activity.RESULT_FIRST_USER) finish(R.string.update_failed)
        else finish()
    }

    fun fromEditor(connection: Connection) {
        if (updateJob?.isActive == true || pending != null) return
        updateJob = activity.lifecycleScope.launch {
            try {
                val update = connection.androidUpdate(activity.packageName)
                    ?: return@launch finish(R.string.update_unavailable)
                val installed = activity.packageManager.getPackageInfo(activity.packageName, 0)
                if (installed.code >= update.versionCode) return@launch finish(R.string.update_current)

                // Use exactly the release the user approved, even if the Mac changes its manifest.
                if (!confirm(connection, installed, update)) return@launch finish()
                dialog = null
                notify(R.string.update_downloading)
                prepare(connection, update)
            } catch (_: IOException) {
                finish(R.string.update_failed)
            } catch (_: PackageManager.NameNotFoundException) {
                finish(R.string.update_invalid)
            } catch (_: SecurityException) {
                finish(R.string.update_failed)
            }
        }
    }

    private suspend fun confirm(connection: Connection, installed: PackageInfo, update: ApkUpdate): Boolean {
        val choice = CompletableDeferred<Boolean>()
        activity.lifecycle.withResumed {
            val message = activity.getString(
                R.string.update_details, installed.versionName, installed.code,
                update.versionName, update.versionCode, connection.origin,
            )
            dialog = AlertDialog.Builder(activity)
                .setTitle(R.string.update_confirm)
                .setMessage(message)
                .setNegativeButton(R.string.update_later) { _, _ -> choice.complete(false) }
                .setOnCancelListener { choice.complete(false) }
                .setPositiveButton(R.string.update_install) { _, _ -> choice.complete(true) }
                .show()
        }
        return choice.await()
    }

    private suspend fun prepare(connection: Connection, update: ApkUpdate) {
        val directory = File(activity.cacheDir, "updates")
        val apk = File(directory, "${UUID.randomUUID()}.apk")
        try {
            val valid = withContext(Dispatchers.IO) {
                directory.mkdirs()
                // A successful self-update can kill this process before the result callback.
                directory.listFiles()?.forEach { it.delete() }
                apk.outputStream().use { connection.download(update, it) }
                update.verify(activity.packageManager, apk)
            }
            if (!valid) return finish(R.string.update_invalid)
            activity.lifecycle.withResumed {
                // Settings results may only resume installation of a fully verified file.
                pending = apk
                if (activity.packageManager.canRequestPackageInstalls()) install() else explainPermission()
            }
        } finally {
            if (pending != apk) apk.delete()
        }
    }

    private fun explainPermission() {
        dialog = AlertDialog.Builder(activity)
            .setTitle(R.string.update_source)
            .setMessage(R.string.update_permission)
            .setNegativeButton(R.string.cancel) { _, _ -> finish() }
            .setOnCancelListener { finish() }
            .setPositiveButton(R.string.update_settings) { _, _ ->
                val app = Uri.fromParts("package", activity.packageName, null)
                launch(settings, Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, app))
            }
            .show()
    }

    @Suppress("DEPRECATION")
    private fun install() {
        val apk = pending ?: return
        if (!apk.isFile) return finish(R.string.update_failed)
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.updates", apk)
        // Give the Android installer temporary read access to this verified APK only.
        launch(installer, Intent(Intent.ACTION_INSTALL_PACKAGE).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            putExtra(Intent.EXTRA_RETURN_RESULT, true)
        })
    }

    private fun launch(launcher: ActivityResultLauncher<Intent>, intent: Intent) {
        try {
            launcher.launch(intent)
        } catch (_: ActivityNotFoundException) {
            finish(R.string.update_failed)
        } catch (_: SecurityException) {
            finish(R.string.update_failed)
        }
    }

    fun clear() {
        updateJob?.cancel()
        updateJob = null
        finish()
    }

    private fun finish(message: Int = 0) {
        dialog?.dismiss()
        dialog = null
        pending?.delete()
        pending = null
        if (message != 0) notify(message)
    }

    private fun notify(message: Int) = Toast.makeText(activity, message, Toast.LENGTH_LONG).show()
}
