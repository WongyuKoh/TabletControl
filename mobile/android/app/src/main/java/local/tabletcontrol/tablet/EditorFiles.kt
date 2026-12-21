package local.tabletcontrol.tablet

import android.content.ActivityNotFoundException
import android.net.Uri
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.activity.result.contract.ActivityResultContracts.OpenDocument
import androidx.lifecycle.lifecycleScope
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Only the system picker grants access to a single image or a new destination. */
internal class EditorFiles(private val activity: ComponentActivity) {
    private val images = arrayOf("image/png", "image/jpeg", "image/webp", "image/avif")
    private var pendingOpen: ValueCallback<Array<Uri>>? = null
    private var pendingSave: ByteArray? = null
    private val open = activity.registerForActivityResult(OpenDocument()) { uri ->
        val callback = pendingOpen ?: return@registerForActivityResult
        pendingOpen = null
        val selected = try {
            uri?.takeIf { it.scheme == "content" && activity.contentResolver.getType(it) in images }
        } catch (_: SecurityException) {
            null
        }
        callback.onReceiveValue(selected?.let { arrayOf(it) })
        if (uri != null && selected == null) notify(R.string.open_failed)
    }
    private val save = activity.registerForActivityResult(CreateDocument("image/png")) { uri ->
        val png = pendingSave ?: return@registerForActivityResult
        pendingSave = null
        if (uri?.scheme != "content") return@registerForActivityResult
        activity.lifecycleScope.launch {
            val result = try {
                withContext(Dispatchers.IO) {
                    val out = activity.contentResolver.openOutputStream(uri) ?: throw IOException()
                    out.use { it.write(png) }
                }
                R.string.saved
            } catch (_: IOException) {
                R.string.save_failed
            } catch (_: SecurityException) {
                R.string.save_failed
            }
            notify(result)
        }
    }

    fun choose(callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
        if (pendingOpen != null || pendingSave != null || params.mode != FileChooserParams.MODE_OPEN) return false
        pendingOpen = callback
        try {
            open.launch(images)
        } catch (_: ActivityNotFoundException) {
            clear()
            notify(R.string.open_failed)
        }
        return true
    }

    fun export(png: ByteArray) {
        if (pendingOpen != null || pendingSave != null) return
        if (png.size !in 8..20 * 1024 * 1024 ||
            !png.copyOf(8).contentEquals(byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10))
        ) return notify(R.string.save_failed)
        pendingSave = png
        try {
            save.launch(activity.getString(R.string.filename))
        } catch (_: ActivityNotFoundException) {
            clear()
            notify(R.string.save_failed)
        }
    }

    fun clear() {
        pendingOpen?.onReceiveValue(null)
        pendingOpen = null
        pendingSave = null
    }

    private fun notify(message: Int) = Toast.makeText(activity, message, Toast.LENGTH_SHORT).show()
}
