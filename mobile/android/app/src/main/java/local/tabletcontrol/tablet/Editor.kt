package local.tabletcontrol.tablet

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.IOException

internal class Editor(
    private val view: WebView,
    private val connection: Connection,
    private val files: EditorFiles,
    private val onReady: () -> Unit,
    private val onUpdate: () -> Unit,
    private val onExit: (Int) -> Unit,
) : WebViewClient() {
    private var loading = true
    private val userAgent = view.context.run {
        val app = packageManager.getPackageInfo(packageName, 0)
        view.settings.userAgentString + " TabletControlTablet/1.0 TabletControlAndroid/${app.code}/${app.versionName}"
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun open() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return onExit(R.string.update_webview)
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return onExit(R.string.update_webview)
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)) return onExit(R.string.update_webview)
        WebView.setWebContentsDebuggingEnabled(false)
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false)
        view.isSaveEnabled = false
        // Leave pen contact, hover and pressure to the editor's pointer handlers.
        if (Build.VERSION.SDK_INT >= 33) view.isAutoHandwritingEnabled = false
        view.setBackgroundColor(view.context.getColor(R.color.background))
        view.settings.apply {
            userAgentString = userAgent
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            setGeolocationEnabled(false)
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(true) // No onCreateWindow implementation: reject popups.
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_NO_CACHE
        }
        view.webViewClient = this
        view.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(message: ConsoleMessage) = true
            override fun onPermissionRequest(request: PermissionRequest) = request.deny()
            override fun onShowFileChooser(
                webView: WebView,
                callback: ValueCallback<Array<Uri>>,
                params: FileChooserParams,
            ) = files.choose(callback, params)
        }

        val origins = setOf(connection.origin)
        WebViewCompat.addWebMessageListener(view, "TabletControlPng", origins) { _, message, _, main, _ ->
            if (main && !loading && message.type == WebMessageCompat.TYPE_ARRAY_BUFFER) {
                files.export(message.arrayBuffer)
            }
        }
        WebViewCompat.addWebMessageListener(view, "TabletControlUpdate", origins) { _, message, origin, main, _ ->
            if (message.type == WebMessageCompat.TYPE_STRING) updateMessage(origin, main, message.data)
        }
        val script = view.resources.openRawResource(R.raw.editor).bufferedReader().use { it.readText() }
        WebViewCompat.addDocumentStartJavaScript(view, script, origins)
        view.loadUrl(connection.editorUrl)
    }

    // The only permitted message asks to show the native confirmation. Never accept an APK URL.
    internal fun updateMessage(origin: Uri, main: Boolean, data: String?) {
        if (!loading && main && origin.toString().removeSuffix("/") == connection.origin && data == "check") {
            onUpdate()
        }
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        // App-initiated loadUrl() skips this hook. Only the initial document is allowed.
        if (request.isForMainFrame) {
            if (request.isRedirect) exit(R.string.load_failed)
            else if (request.url.toString() == "tabletcontrol://connect") exit(0)
        }
        return true
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        val url = request.url.toString()
        if (!request.isForMainFrame) {
            if (connection.allowsResource(url) || request.url.scheme == "data") return null
        } else if (request.method == "GET" && url.substringBefore('#') == connection.origin + "/") {
            val page = try {
                connection.document(userAgent)
            } catch (_: IOException) {
                null
            }
            if (page != null) {
                val headers = mapOf(
                    "Cache-Control" to "no-store",
                    "Referrer-Policy" to "no-referrer",
                    "Content-Security-Policy" to page.policy,
                )
                return WebResourceResponse("text/html", "utf-8", 200, "OK", headers, page.html.inputStream())
            }
        }
        if (request.isForMainFrame) exit(R.string.load_failed)
        return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), null)
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (requiredForStartup(request)) exit(R.string.load_failed)
    }

    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
        if (requiredForStartup(request)) exit(R.string.load_failed)
    }

    private fun requiredForStartup(request: WebResourceRequest): Boolean {
        val path = request.url.path.orEmpty()
        return request.isForMainFrame || (loading && path.startsWith("/assets/") &&
            (path.endsWith(".js") || path.endsWith(".css")))
    }

    override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
        loading = true
    }

    override fun onPageFinished(view: WebView, url: String) {
        if (!loading) return
        if (url.substringBefore('#') != connection.origin + "/") return exit(R.string.load_failed)
        loading = false
        view.clearHistory()
        onReady()
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        onExit(R.string.load_failed)
        return true
    }

    private fun exit(message: Int) {
        view.post { onExit(message) }
    }
}
