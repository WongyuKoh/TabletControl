package local.tabletcontrol.tablet

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.Signature
import android.content.pm.SigningInfo
import android.net.Uri
import android.os.Build
import android.os.Looper
import android.provider.Settings
import android.webkit.WebResourceRequest
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.core.content.FileProvider
import java.io.File
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowAlertDialog
import org.robolectric.shadows.ShadowToast

@Suppress("DEPRECATION")
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [26, 36])
class TabletUpdatesTest {
    private val controller = Robolectric.buildActivity(ComponentActivity::class.java)
    private val updates = TabletUpdates(controller.get())
    private val files = EditorFiles(controller.get())
    private val activity = controller.setup().get()
    private val shadow = shadowOf(activity)
    private val manager = shadowOf(activity.packageManager)
    private val directory = File(activity.cacheDir, "updates")

    private fun PackageInfo.setBuild(code: Int, name: String, vararg keys: Int) {
        versionCode = code
        versionName = name
        val certificates = keys.map { Signature(byteArrayOf(it.toByte())) }.toTypedArray()
        if (Build.VERSION.SDK_INT >= 28) {
            signingInfo = SigningInfo().apply { shadowOf(this).setSignatures(certificates) }
        } else signatures = certificates
    }

    private fun archive(vararg keys: Int) = PackageInfo().apply {
        packageName = APP
        setBuild(4, "1.3", *keys)
    }

    @Before fun installedTablet() {
        // Each Robolectric test has a different cache root. Reattach the manifest provider to it.
        Robolectric.setupContentProvider(FileProvider::class.java)
        manager.getInternalMutablePackageInfo(APP).setBuild(3, "1.2", 1)
        manager.setCanRequestPackageInstalls(false)
    }

    @Test fun requiresActualNewVersionPackageAndExactNonemptySignerSet() = UpdateMac().use { mac ->
        val update = requireNotNull(runBlocking { mac.connection.androidUpdate(APP) })
        val installed = manager.getInternalMutablePackageInfo(APP)
        assertTrue(update.matches(installed, archive(1)))
        assertFalse(update.matches(installed, archive(1).apply { packageName = "other.app" }))
        assertFalse(update.matches(installed, archive(1).apply { versionName = "1.4" }))
        assertFalse(update.matches(installed, archive(1).apply { versionCode = 5 }))
        assertFalse(update.matches(installed, archive(2)))
        assertFalse(update.matches(installed, archive(1, 2)))
        assertFalse(update.matches(installed, archive()))
        installed.setBuild(3, "1.2")
        assertFalse(update.matches(installed, archive()))
        installed.setBuild(3, "1.2", 2, 1)
        assertTrue(update.matches(installed, archive(1, 2)))
        installed.setBuild(4, "1.3", 1)
        assertFalse(update.matches(installed, archive(1)))
    }

    private fun request(
        target: String,
        main: Boolean = true,
        gesture: Boolean = true,
        redirect: Boolean = false,
        method: String = "GET",
    ) = object : WebResourceRequest {
        override fun getUrl() = Uri.parse(target)
        override fun isForMainFrame() = main
        override fun hasGesture() = gesture
        override fun isRedirect() = redirect
        override fun getMethod() = method
        override fun getRequestHeaders() = emptyMap<String, String>()
    }

    @Test fun reportsTheInstalledBuildAlongsideTheLegacyToken() = UpdateMac().use { mac ->
        manager.getInternalMutablePackageInfo(APP).setBuild(19, "3.7.1", 1)
        val view = WebView(activity)
        val editor = Editor(view, mac.connection, files, {}, {}, {})
        val page = editor.shouldInterceptRequest(view, request(mac.connection.editorUrl))
        assertEquals(200, page?.statusCode)
        assertTrue(mac.editorAgent.orEmpty().endsWith(" TabletControlTablet/1.0 TabletControlAndroid/19/3.7.1"))
    }

    @Test fun onlyTrustedMainFrameMessagesInTheLoadedEditorCanShowThePrompt() {
        val connection = requireNotNull(Connection.parse("http://localhost/#key=${"a".repeat(43)}"))
        val view = WebView(activity)
        var prompts = 0
        val editor = Editor(view, connection, files, {}, { prompts++ }, { error("Editor closed") })
        val origin = Uri.parse(connection.origin)
        editor.updateMessage(origin, true, "check")
        editor.onPageFinished(view, connection.editorUrl)
        editor.updateMessage(origin, false, "check")
        editor.updateMessage(Uri.parse("http://localhost.example.org"), true, "check")
        editor.updateMessage(Uri.parse("http://localhost:4175"), true, "check")
        editor.updateMessage(origin, true, "https://other.example/app.apk")
        editor.updateMessage(origin, true, null)
        assertTrue(editor.shouldOverrideUrlLoading(view, request("tabletcontrol://update")))
        assertEquals(0, prompts)
        editor.updateMessage(origin, true, "check")
        editor.onPageStarted(view, connection.editorUrl, null)
        editor.updateMessage(origin, true, "check")
        assertEquals(1, prompts)
    }

    private fun await(condition: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (!condition()) {
            shadowOf(Looper.getMainLooper()).idle()
            if (System.nanoTime() > deadline) error("Timed out: ${ShadowToast.getTextOfLatestToast()}")
            Thread.sleep(5)
        }
    }

    private fun prompt(mac: UpdateMac): AlertDialog {
        updates.fromEditor(mac.connection)
        await { ShadowAlertDialog.getLatestAlertDialog()?.isShowing == true }
        return ShadowAlertDialog.getLatestAlertDialog()
    }

    private fun approve(mac: UpdateMac): AlertDialog {
        val dialog = prompt(mac)
        assertEquals(listOf("GET /api/updates"), mac.requests)
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).performClick()
        shadowOf(Looper.getMainLooper()).idle()
        return dialog
    }

    @Test fun checkShowsBothVersionsAndOriginOnceAndLaterSkipsTheApk() = UpdateMac().use { mac ->
        val view = WebView(activity)
        val editor = Editor(view, mac.connection, files, {}, { updates.fromEditor(mac.connection) }, {})
        editor.onPageFinished(view, mac.connection.editorUrl)
        fun check() = editor.updateMessage(Uri.parse(mac.connection.origin), true, "check")
        check()
        check()
        await { ShadowAlertDialog.getLatestAlertDialog()?.isShowing == true }
        val dialog = ShadowAlertDialog.getLatestAlertDialog()
        val message = shadowOf(dialog).message.toString()
        assertTrue(message.contains("1.2 (3)"))
        assertTrue(message.contains("1.3 (4)"))
        assertTrue(message.contains(mac.connection.origin))
        assertFalse(message.contains("#key"))
        assertEquals("나중에", dialog.getButton(AlertDialog.BUTTON_NEGATIVE).text)
        assertEquals("업데이트", dialog.getButton(AlertDialog.BUTTON_POSITIVE).text)
        check()
        dialog.getButton(AlertDialog.BUTTON_NEGATIVE).performClick()
        shadowOf(Looper.getMainLooper()).idle()
        assertFalse(dialog.isShowing)
        assertEquals(listOf("GET /api/updates"), mac.requests)
        prompt(mac).cancel()
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(listOf("GET /api/updates", "GET /api/updates"), mac.requests)
        assertNull(shadow.nextStartedActivityForResult)
    }

    @Test fun closingEditorDiscardsQueuedApproval() = UpdateMac().use { mac ->
        val dialog = prompt(mac)
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).performClick()
        updates.clear()
        shadowOf(Looper.getMainLooper()).idle()
        assertFalse(dialog.isShowing)
        assertEquals(listOf("GET /api/updates"), mac.requests)
        assertNull(shadow.nextStartedActivityForResult)
    }

    @Test fun noPromptOrDownloadWithoutANewerBuild() = UpdateMac().use { mac ->
        for (code in listOf(4, 5)) {
            manager.getInternalMutablePackageInfo(APP).setBuild(code, "1.${code - 1}", 1)
            ShadowToast.reset()
            updates.fromEditor(mac.connection)
            await { ShadowToast.getTextOfLatestToast() == activity.getString(R.string.update_current) }
        }
        mac.metadata = """{"ipad":{}}"""
        updates.fromEditor(mac.connection)
        await { ShadowToast.getTextOfLatestToast() == activity.getString(R.string.update_unavailable) }
        assertEquals(List(3) { "GET /api/updates" }, mac.requests)
        assertNull(ShadowAlertDialog.getLatestAlertDialog())
        assertNull(shadow.nextStartedActivityForResult)
    }

    @Test fun rejectsAnApkChangedWhileThePromptWasOpen() = UpdateMac().use { mac ->
        val dialog = prompt(mac)
        mac.bytes = apkBytes.reversedArray()
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).performClick()
        await { ShadowToast.getTextOfLatestToast() == activity.getString(R.string.update_failed) }
        assertEquals(listOf("GET /api/updates", "GET /api/updates/android.apk"), mac.requests)
        assertSame(dialog, ShadowAlertDialog.getLatestAlertDialog())
        assertNull(shadow.nextStartedActivityForResult)
        assertTrue(directory.listFiles()!!.isEmpty())
    }

    @Test fun refusesWrongSignatureBeforeAskingForPermission() = UpdateMac().use { mac ->
        mac.onDownload = { manager.setPackageArchiveInfo(directory.listFiles()!!.single().path, archive(2)) }
        val dialog = approve(mac)
        await { ShadowToast.getTextOfLatestToast() == activity.getString(R.string.update_invalid) }
        assertSame(dialog, ShadowAlertDialog.getLatestAlertDialog())
        assertNull(shadow.nextStartedActivityForResult)
        assertTrue(directory.listFiles()!!.isEmpty())
    }

    private fun askPermission(mac: UpdateMac): Intent {
        mac.onDownload = { manager.setPackageArchiveInfo(directory.listFiles()!!.single().path, archive(1)) }
        approve(mac)
        await { ShadowAlertDialog.getLatestAlertDialog()?.isShowing == true }
        assertEquals(listOf("GET /api/updates", "GET /api/updates/android.apk"), mac.requests)
        assertNull(shadow.nextStartedActivityForResult)
        ShadowAlertDialog.getLatestAlertDialog().getButton(AlertDialog.BUTTON_POSITIVE).performClick()
        shadowOf(Looper.getMainLooper()).idle()
        val settings = shadow.nextStartedActivityForResult.intent
        assertEquals(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, settings.action)
        assertEquals("package:$APP", settings.dataString)
        return settings
    }

    @Test fun deniedSourceDoesNotOpenInstallerOrKeepTheFile() = UpdateMac().use { mac ->
        val settings = askPermission(mac)
        shadow.receiveResult(settings, Activity.RESULT_OK, Intent())
        assertNull(shadow.nextStartedActivityForResult)
        assertTrue(directory.listFiles()!!.isEmpty())
    }

    @Test fun closingTheEditorDiscardsALateGrant() = UpdateMac().use { mac ->
        val settings = askPermission(mac)
        updates.clear()
        manager.setCanRequestPackageInstalls(true)
        shadow.receiveResult(settings, Activity.RESULT_OK, Intent())
        assertNull(shadow.nextStartedActivityForResult)
        assertTrue(directory.listFiles()!!.isEmpty())
    }

    @Test fun oneTapForApprovedSourceOpensInstallerWithoutAnotherPrompt() = UpdateMac().use { mac ->
        directory.mkdirs()
        File(directory, "stale.apk").writeText("old")
        manager.setCanRequestPackageInstalls(true)
        mac.onDownload = { manager.setPackageArchiveInfo(directory.listFiles()!!.single().path, archive(1)) }
        val dialog = approve(mac)
        updates.fromEditor(mac.connection)
        await { shadow.peekNextStartedActivityForResult() != null }
        assertEquals(Intent.ACTION_INSTALL_PACKAGE, shadow.nextStartedActivityForResult.intent.action)
        assertSame(dialog, ShadowAlertDialog.getLatestAlertDialog())
        assertFalse(dialog.isShowing)
        assertEquals(listOf("GET /api/updates", "GET /api/updates/android.apk"), mac.requests)
        updates.clear()
    }

    @Test fun grantsReadAccessOnlyToTheVerifiedFileAndCleansUpOnCancel() = UpdateMac().use { mac ->
        val settings = askPermission(mac)
        manager.setCanRequestPackageInstalls(true)
        shadow.receiveResult(settings, Activity.RESULT_CANCELED, Intent())
        val installer = shadow.nextStartedActivityForResult.intent
        assertEquals(Intent.ACTION_INSTALL_PACKAGE, installer.action)
        assertEquals("application/vnd.android.package-archive", installer.type)
        assertEquals("content", installer.data?.scheme)
        assertEquals("$APP.updates", installer.data?.authority)
        assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION, installer.flags)
        assertArrayEquals(apkBytes, directory.listFiles()!!.single().readBytes())
        shadow.receiveResult(installer, Activity.RESULT_CANCELED, Intent())
        assertTrue(directory.listFiles()!!.isEmpty())
    }
}
