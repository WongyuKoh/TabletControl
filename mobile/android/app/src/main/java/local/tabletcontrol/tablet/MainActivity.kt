package local.tabletcontrol.tablet

import android.Manifest
import android.content.ClipboardManager
import android.content.pm.PackageManager
import android.os.Bundle
import android.view.inputmethod.EditorInfo
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.addCallback
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isVisible
import androidx.core.widget.doAfterTextChanged
import androidx.lifecycle.lifecycleScope
import java.io.IOException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import local.tabletcontrol.tablet.databinding.MainBinding

class MainActivity : ComponentActivity() {
    private lateinit var ui: MainBinding
    private lateinit var scanner: QrScanner
    private val files = EditorFiles(this)
    private var verification: Job? = null
    private var web: WebView? = null
    private val timeout = Runnable { showStart(R.string.load_failed) }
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
        ui.start.addOnLayoutChangeListener { view, left, _, right, _, _, _, _, _ ->
            val density = resources.displayMetrics.density
            val side = maxOf((16 * density).toInt(), (right - left - (460 * density).toInt()) / 2)
            view.setPadding(side, view.paddingTop, side, view.paddingBottom)
        }
        ui.scan.setOnClickListener {
            if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) scan()
            else camera.launch(Manifest.permission.CAMERA)
        }
        ui.cancel.setOnClickListener { showStart() }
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
    }

    private fun hideStart() {
        WindowCompat.getInsetsController(window, ui.root).hide(WindowInsetsCompat.Type.ime())
        ui.address.text.clear()
        ui.address.clearFocus()
        ui.start.isVisible = false
    }

    private fun scan() {
        hideStart()
        ui.scanner.isVisible = true
        scanner.start(this) { text ->
            if (text == null) showStart(R.string.camera_failed) else connect(text)
        }
    }

    private fun connect(text: String) {
        val connection = Connection.parse(text) ?: return showStart(R.string.invalid_address)
        hideStart()
        scanner.stop()
        ui.scanner.isVisible = false
        ui.loading.isVisible = true
        verification = lifecycleScope.launch {
            val verified = try {
                connection.verify()
            } catch (_: IOException) {
                return@launch showStart(R.string.unreachable)
            }
            if (!verified) return@launch showStart(R.string.unauthorized)
            val view = WebView(this@MainActivity)
            web = view
            ui.editor.addView(view)
            ui.editor.isVisible = true
            ui.root.postDelayed(timeout, 12_000)
            Editor(view, connection, files, onReady = {
                if (web === view) {
                    ui.root.removeCallbacks(timeout)
                    ui.loading.isVisible = false
                }
            }, onExit = { message ->
                if (web === view) showStart(message)
            }).open()
        }
    }

    private fun showStart(message: Int = 0) {
        closeEditor()
        scanner.stop()
        ui.scanner.isVisible = false
        ui.loading.isVisible = false
        ui.start.isVisible = true
        ui.error.isVisible = message != 0
        if (message != 0) ui.error.setText(message)
    }

    private fun closeEditor() {
        verification?.cancel()
        verification = null
        ui.root.removeCallbacks(timeout)
        files.clear()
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
