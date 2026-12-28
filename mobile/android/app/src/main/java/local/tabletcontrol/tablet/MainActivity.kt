package local.tabletcontrol.tablet

import android.Manifest
import local.tabletcontrol.tablet.databinding.SavedConnectionBinding
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Bundle
import android.util.AttributeSet
import android.view.inputmethod.EditorInfo
import android.webkit.WebView
import android.widget.ScrollView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isVisible
import androidx.core.widget.doAfterTextChanged
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.withStarted
import java.io.IOException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import local.tabletcontrol.tablet.databinding.MainBinding

// Constrain the panel before its children are measured. Changing padding after layout
// clips both ends of the address field on a tablet's first landscape frame.
class ConnectionPanel(context: Context, attrs: AttributeSet) : ScrollView(context, attrs) {
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val available = MeasureSpec.getSize(widthMeasureSpec)
        val max = (460 * resources.displayMetrics.density).toInt() + paddingLeft + paddingRight
        val width = minOf(available, max)
        super.onMeasure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY), heightMeasureSpec)
    }
}

class MainActivity : ComponentActivity() {
    private lateinit var ui: MainBinding
    private lateinit var scanner: QrScanner
    private val files = EditorFiles(this)
    private val updates = TabletUpdates(this)
    private var verification: Job? = null
    private var web: WebView? = null
    private val store by lazy { PairingStore(noBackupFilesDir) }
    private var timeout: Runnable? = null
    private val camera = registerForActivityResult(RequestPermission()) { granted ->
        if (granted) scan() else showStart(R.string.camera_denied)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        ui = MainBinding.inflate(layoutInflater)
        setContentView(ui.root)
        scanner = QrScanner(ui.preview)
        ViewCompat.setOnApplyWindowInsetsListener(ui.root) { view, insets ->
            val safe = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            WindowInsetsCompat.CONSUMED
        }
        ui.scan.setOnClickListener {
            if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) scan()
            else camera.launch(Manifest.permission.CAMERA)
        }
        ui.cancel.setOnClickListener { showStart() }
        ui.cancelConnection.setOnClickListener { showStart() }
        ui.paste.setOnClickListener {
            val clip = getSystemService(ClipboardManager::class.java).primaryClip
            val text = clip?.getItemAt(0)?.text?.toString().orEmpty().trim()
            ui.address.setText(text)
            ui.address.setSelection(ui.address.length())
            if (text.isEmpty()) showStart(R.string.invalid_address)
        }
        ui.address.doAfterTextChanged { ui.error.isVisible = false }
        ui.address.setOnEditorActionListener { _, action, _ ->
            if (action != EditorInfo.IME_ACTION_GO) false else ui.connect.performClick()
        }
        ui.connect.setOnClickListener { connect(ui.address.text.toString().trim()) }
        onBackPressedDispatcher.addCallback {
            if (ui.start.isVisible) finish() else showStart()
        }
        showStart(automatic = true)
    }

    private fun hideStart() {
        WindowCompat.getInsetsController(window, ui.root).hide(WindowInsetsCompat.Type.ime())
        ui.address.text.clear()
        ui.address.clearFocus()
        ui.start.isVisible = false
    }

    private fun scan() {
        closeEditor()
        hideStart()
        ui.loading.isVisible = false
        ui.scanner.isVisible = true
        scanner.start(this) { text ->
            if (text == null) showStart(R.string.camera_failed) else connect(text)
        }
    }

    private fun showLoading(message: Int) {
        closeEditor()
        hideStart()
        scanner.stop()
        ui.scanner.isVisible = false
        ui.progress.setText(message)
        ui.loading.isVisible = true
    }

    private fun connect(text: String) {
        val link = Connection.parse(text) ?: return showStart(R.string.invalid_address)
        showLoading(R.string.connecting)
        verification = lifecycleScope.launch {
            val connection = try {
                link.verify()
            } catch (_: IOException) {
                return@launch showStart(R.string.unreachable)
            } ?: return@launch showStart(R.string.unauthorized)
            if (connection.paired && !store.save(connection)) {
                Toast.makeText(this@MainActivity, R.string.not_saved, Toast.LENGTH_LONG).show()
            }
            openEditor(connection)
        }
    }

    private suspend fun waitForRetry(seconds: Int) {
        ui.progress.text = getString(R.string.retrying, seconds)
        delay(seconds * 1000L)
        lifecycle.withStarted { ui.progress.setText(R.string.reconnecting) }
    }

    private fun reconnect(saved: Connection, afterLoadFailure: Boolean = false, selected: Boolean = false) {
        showLoading(R.string.reconnecting)
        verification = lifecycleScope.launch {
            if (selected && !store.save(saved)) {
                Toast.makeText(this@MainActivity, R.string.selection_failed, Toast.LENGTH_LONG).show()
            }
            if (afterLoadFailure) waitForRetry(5)
            when (saved.reconnect(::waitForRetry)) {
                Connection.Reconnect.CONNECTED -> openEditor(saved)
                Connection.Reconnect.REVOKED -> showStart(R.string.expired, forget = saved)
                Connection.Reconnect.UNAVAILABLE -> showStart(R.string.unknown_server)
            }
        }
    }

    private fun openEditor(connection: Connection) {
        val view = PenWebView(this)
        web = view
        ui.editor.addView(view)
        ui.editor.isVisible = true

        fun exit(message: Int) {
            if (web !== view) return
            when {
                message == R.string.load_failed && connection.paired && ui.loading.isVisible ->
                    reconnect(connection, afterLoadFailure = true)
                else -> showStart(message)
            }
        }

        timeout = Runnable { exit(R.string.load_failed) }.also { ui.root.postDelayed(it, 12_000) }
        Editor(view, connection, files, onReady = {
            if (web === view) {
                clearTimeout()
                ui.loading.isVisible = false
            }
        }, onUpdate = {
            if (web === view) updates.fromEditor(connection)
        }, onExit = ::exit).open()
    }

    private fun showStart(message: Int = 0, forget: Connection? = null, automatic: Boolean = false) {
        closeEditor()
        scanner.stop()
        ui.scanner.isVisible = false
        ui.start.isVisible = !automatic
        ui.loading.isVisible = automatic
        ui.saved.removeAllViews()
        ui.saved.isVisible = false
        ui.error.isVisible = message != 0
        if (message != 0) ui.error.setText(message)
        verification = lifecycleScope.launch {
            if (forget != null && !store.forget(forget)) {
                Toast.makeText(this@MainActivity, R.string.delete_failed, Toast.LENGTH_LONG).show()
            }
            val connections = store.all()
            val saved = connections.firstOrNull()
            if (automatic && saved != null) return@launch reconnect(saved)
            ui.loading.isVisible = false
            ui.start.isVisible = true
            ui.saved.isVisible = saved != null
            for (connection in connections) {
                val row = SavedConnectionBinding.inflate(layoutInflater, ui.saved, true)
                row.origin.text = connection.origin
                row.reconnect.setOnClickListener { reconnect(connection, selected = true) }
                row.forget.setOnClickListener {
                    showStart(forget = connection)
                    lifecycleScope.launch { connection.revoke() }
                }
            }
        }
    }

    private fun clearTimeout() {
        timeout?.let { ui.root.removeCallbacks(it) }
        timeout = null
    }

    private fun closeEditor() {
        verification?.cancel()
        verification = null
        clearTimeout()
        files.clear()
        updates.clear()
        web?.let {
            web = null
            ui.editor.isVisible = false
            ui.editor.removeView(it)
            it.stopLoading()
            it.destroy()
        }
    }

    override fun onPause() {
        web?.onPause()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        web?.onResume()
    }

    override fun onDestroy() {
        closeEditor()
        scanner.destroy()
        super.onDestroy()
    }
}
