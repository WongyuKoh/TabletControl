package local.tabletcontrol.tablet

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.webkit.WebChromeClient.FileChooserParams
import androidx.activity.ComponentActivity
import androidx.core.content.FileProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowContentResolver
import org.robolectric.shadows.ShadowToast

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [26, 36])
class EditorFilesTest {
    private val controller = Robolectric.buildActivity(ComponentActivity::class.java)
    private val files = EditorFiles(controller.get())
    private val activity = controller.setup().get()
    private val shadow = shadowOf(activity)
    private val replies = mutableListOf<List<Uri>?>()
    private val pdf = Uri.parse("content://docs/report.pdf")

    private fun params(mode: Int, types: Array<out String>) = object : FileChooserParams() {
        override fun getMode() = mode
        override fun getAcceptTypes() = types
        override fun isCaptureEnabled() = false
        override fun getFilenameHint() = null
        override fun getTitle() = null
        override fun createIntent(): Intent = error("Use the system document picker")
    }

    private fun choose(vararg accept: String, multiple: Boolean = false): Intent {
        val mode = if (multiple) FileChooserParams.MODE_OPEN_MULTIPLE else FileChooserParams.MODE_OPEN
        assertTrue(files.choose({ replies.add(it?.toList()) }, params(mode, accept)))
        val intent = shadow.nextStartedActivityForResult.intent
        assertEquals(Intent.ACTION_OPEN_DOCUMENT, intent.action)
        assertEquals(multiple, intent.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false))
        return intent
    }

    private fun select(picker: Intent, uris: List<Uri>) {
        val result = Intent()
        if (uris.size == 1) result.data = uris.first()
        else result.clipData = ClipData.newRawUri("files", uris.first()).apply {
            for (uri in uris.drop(1)) addItem(ClipData.Item(uri))
        }
        shadow.receiveResult(picker, Activity.RESULT_OK, result)
    }

    @Test fun appliesExtensionsAndMimeFiltersToSingleDocuments() {
        val picker = choose(" .PDF, image/* ", "IMAGE/*", "invalid")
        val types = picker.getStringArrayExtra(Intent.EXTRA_MIME_TYPES)
        assertEquals(listOf("application/pdf", "image/*"), types?.toList())
        select(picker, listOf(pdf))
        assertEquals(listOf(pdf), replies.single())
    }

    @Test fun returnsUpToTwentyDocumentsInOrderAndRejectsOverflowWithoutTruncating() {
        val uris = List(21) { Uri.parse("content://docs/$it") }
        val picker = choose(multiple = true)
        assertEquals(listOf("*/*"), picker.getStringArrayExtra(Intent.EXTRA_MIME_TYPES)?.toList())
        select(picker, uris.take(20))
        assertEquals(uris.take(20), replies.single())
        select(choose(multiple = true), uris)
        assertNull(replies[1])
        assertEquals(activity.getString(R.string.too_many_files), ShadowToast.getTextOfLatestToast())
    }

    @Test fun cancellationAndClearResolveOnlyOnceAndAllowAnotherRequest() {
        val picker = choose("application/pdf", multiple = true)
        assertEquals(listOf("application/pdf"), picker.getStringArrayExtra(Intent.EXTRA_MIME_TYPES)?.toList())
        assertFalse(files.choose({}, params(FileChooserParams.MODE_OPEN, emptyArray())))
        shadow.receiveResult(picker, Activity.RESULT_CANCELED, Intent().setData(pdf))
        val next = choose()
        files.clear()
        shadow.receiveResult(next, Activity.RESULT_OK, Intent().setData(pdf))
        assertEquals(listOf(null, null), replies)
        assertNull(ShadowToast.getTextOfLatestToast())
        select(choose(multiple = true), listOf(pdf))
        assertEquals(listOf(pdf), replies[2])
    }

    @Test fun rejectsNonContentUrisAndUnsupportedModes() {
        assertFalse(files.choose({}, params(FileChooserParams.MODE_SAVE, emptyArray())))
        select(choose(), listOf(Uri.parse("file:///private/file")))
        select(choose(multiple = true), listOf(pdf, Uri.parse("https://example.org/file")))
        assertEquals(listOf(null, null), replies)
    }

    @Test fun editorImportStillRequiresASupportedImageFromTheProvider() {
        ShadowContentResolver.registerProviderInternal("docs", object : FileProvider() {
            override fun getType(uri: Uri) = if (uri == pdf) "application/pdf" else "image/webp"
        })
        val images = "image/png,image/jpeg,image/webp,image/avif"
        val picker = choose(images)
        assertEquals(images.split(','), picker.getStringArrayExtra(Intent.EXTRA_MIME_TYPES)?.toList())
        select(picker, listOf(pdf))
        assertNull(replies.single())
        val photo = Uri.parse("content://docs/photo.webp")
        select(choose(images), listOf(photo))
        assertEquals(listOf(photo), replies[1])
    }
}
