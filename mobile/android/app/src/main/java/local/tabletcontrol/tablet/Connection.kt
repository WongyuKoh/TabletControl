package local.tabletcontrol.tablet

import com.google.gson.GsonBuilder
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParseException
import com.google.gson.Strictness
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request

// A regular class keeps the credential out of generated toString() output.
internal class Connection private constructor(private val root: HttpUrl, private val key: String) {
    val origin = root.toString().removeSuffix("/")
    val editorUrl get() = "$root#key=$key"

    fun allowsResource(url: String) = url.startsWith("$origin/")

    // Only intercept the initial HTML. WebView follows resource redirects internally, so
    // enforce the editor's origin on subsequent requests with the document policy too.
    class Document(val html: ByteArray, val policy: String)

    fun document(userAgent: String): Document? {
        val request = Request.Builder().url(root).header("User-Agent", userAgent).build()
        client.newCall(request).execute().use { response ->
            val body = response.body
            val type = body.contentType()
            if (response.code != 200 || type?.type != "text" || type.subtype != "html" ||
                body.source().request(512 * 1024L + 1)
            ) return null
            val policy = "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; " +
                "font-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; " +
                "base-uri 'none'; frame-src 'none'; form-action 'none'; worker-src 'none'"
            val policies = response.headers.values("Content-Security-Policy") + policy
            return Document(body.bytes(), policies.joinToString(", "))
        }
    }

    suspend fun verify(): Boolean {
        // The admin port must never receive the key. Cancellation after this read also stops here.
        if (read("api/session")?.string("role") != "guest") return false
        val status = read("api/status", key) ?: return false
        val sharing = status["sharing"] ?: return false
        if (!sharing.isJsonPrimitive || !sharing.asJsonPrimitive.isBoolean || !sharing.asBoolean) return false
        val member = status["participant"] ?: return true // Main tablet
        if (!member.isJsonObject) return false
        val id = member.asJsonObject.string("id")
        return !id.isNullOrBlank() && id != "main" && !member.asJsonObject.string("name").isNullOrBlank()
    }

    private fun JsonObject.string(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private suspend fun read(path: String, token: String? = null): JsonObject? = withContext(Dispatchers.IO) {
        val request = Request.Builder().url("$root$path")
        if (token != null) request.header("Authorization", "Bearer $token")
        client.newCall(request.build()).execute().use { response ->
            val body = response.body
            val mime = body.contentType()
            if (response.code != 200 || mime?.type != "application" || mime.subtype != "json" ||
                body.source().request(4097)
            ) return@withContext null
            try {
                json.fromJson(body.string(), JsonElement::class.java)?.takeIf { it.isJsonObject }?.asJsonObject
            } catch (_: JsonParseException) {
                null
            }
        }
    }

    companion object {
        private val client by lazy {
            OkHttpClient.Builder()
                .followRedirects(false)
                .followSslRedirects(false)
                .retryOnConnectionFailure(false)
                .connectTimeout(4, TimeUnit.SECONDS)
                .callTimeout(6, TimeUnit.SECONDS)
                .build()
        }
        private val json = GsonBuilder().setStrictness(Strictness.STRICT).create()
        private val link = Regex("""(https?)://([a-zA-Z0-9.-]+|\[[0-9a-fA-F:.]+])(?::([1-9][0-9]{0,4}))?/#key=([a-zA-Z0-9_-]{43})""")
        private val label = Regex("[a-zA-Z0-9-]{1,63}")

        fun parse(text: String): Connection? {
            if (text.length > 512) return null
            val (scheme, host, port, key) = link.matchEntire(text)?.destructured ?: return null
            if (port.isNotEmpty() && port.toInt() > 65535) return null
            if (!validHost(host.lowercase(), scheme == "https")) return null
            val root = text.substringBefore('#').toHttpUrlOrNull() ?: return null
            return Connection(root, key)
        }

        private fun validHost(host: String, https: Boolean): Boolean {
            if (host == "localhost" || host == "[::1]" || host == "127.0.0.1") return true
            if (host.length > 253) return false
            if (host.startsWith("[")) return https // HttpUrl validates and canonicalizes IPv6.
            val parts = host.split('.')
            if (parts.size == 4 && parts.all { part ->
                    val n = part.toIntOrNull()
                    n != null && n in 0..255 && n.toString() == part
                }) {
                return https || parts[0] == "10" || (parts[0] == "192" && parts[1] == "168") ||
                    (parts[0] == "172" && parts[1].toInt() in 16..31)
            }
            return https && parts.last().firstOrNull()?.isLetter() == true &&
                parts.all { label.matches(it) && !it.startsWith('-') && !it.endsWith('-') }
        }
    }
}
