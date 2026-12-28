package local.tabletcontrol.tablet

import android.content.ActivityNotFoundException
import android.net.Uri
import android.webkit.MimeTypeMap
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.activity.result.contract.ActivityResultContracts.OpenDocument
import androidx.activity.result.contract.ActivityResultContracts.OpenMultipleDocuments
import androidx.lifecycle.lifecycleScope
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val MAX_FILES = 20
private val editorImages = setOf("image/png", "image/jpeg", "image/webp", "image/avif")
private val mimeType = Regex("""[a-z0-9!#$&^_.+-]+/(?:[a-z0-9!#$&^_.+-]+|\*)""")

private fun pickerTypes(accept: Array<String>?): Set<String> {
    val types = accept.orEmpty().flatMap { it.split(',') }.mapNotNullTo(linkedSetOf()) {
        val type = it.trim().lowercase()
        when {
            type == "*/*" -> return setOf("*/*")
            type.startsWith('.') -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(type.drop(1))
            type.matches(mimeType) -> type
            else -> null
        }
    }
    return types.ifEmpty { setOf("*/*") }
}

/** File access is limited to documents the user picks or creates in the system picker. */
internal class EditorFiles(private val activity: ComponentActivity) {
    private class OpenRequest(val callback: ValueCallback<Array<Uri>>, val editorImage: Boolean)

    private var pendingOpen: OpenRequest? = null
    private var pendingSave: ByteArray? = null
    private val open = activity.registerForActivityResult(OpenDocument()) { finishOpen(listOfNotNull(it)) }
    private val openMultiple = activity.registerForActivityResult(OpenMultipleDocuments(), ::finishOpen)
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
        if (pendingOpen != null || pendingSave != null) return false
        val mode = params.mode
        val picker = when (mode) {
            FileChooserParams.MODE_OPEN -> open
            FileChooserParams.MODE_OPEN_MULTIPLE -> openMultiple
            else -> return false
        }
        val types = pickerTypes(params.acceptTypes)
        // The editor's image import also validates the provider's MIME type after selection.
        pendingOpen = OpenRequest(callback, mode == FileChooserParams.MODE_OPEN && types == editorImages)
        try {
            picker.launch(types.toTypedArray())
        } catch (_: ActivityNotFoundException) {
            clear()
            notify(R.string.open_failed)
        } catch (_: SecurityException) {
            clear()
            notify(R.string.open_failed)
        }
        return true
    }

    private fun finishOpen(uris: List<Uri>) {
        val request = pendingOpen ?: return
        pendingOpen = null
        if (uris.isEmpty()) return request.callback.onReceiveValue(null)
        val error = when {
            uris.size > MAX_FILES -> R.string.too_many_files
            uris.any { it.scheme != "content" || it.authority.isNullOrEmpty() } -> R.string.open_failed
            request.editorImage && (uris.size != 1 || !isEditorImage(uris.first())) -> R.string.open_failed
            else -> null
        }
        request.callback.onReceiveValue(if (error == null) uris.toTypedArray() else null)
        if (error != null) notify(error)
    }

    private fun isEditorImage(uri: Uri) = try {
        activity.contentResolver.getType(uri) in editorImages
    } catch (_: SecurityException) {
        false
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
        val request = pendingOpen
        pendingOpen = null
        pendingSave = null
        request?.callback?.onReceiveValue(null)
    }

    private fun notify(message: Int) = Toast.makeText(activity, message, Toast.LENGTH_SHORT).show()
}
