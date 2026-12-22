package local.tabletcontrol.tablet

import com.google.gson.GsonBuilder
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParseException
import com.google.gson.Strictness
import java.io.IOException
import java.io.OutputStream
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

// A regular class keeps the credential out of generated toString() output.
internal class Connection private constructor(
    private val root: HttpUrl,
    private val key: String,
    private val serverId: String? = null,
) {
    val paired get() = serverId != null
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

    // QR codes and invitations are session-only. Only a new device key can be persisted.
    suspend fun verify(): Connection? {
        if (read("api/session").json?.string("role") != "guest") return null
        val status = read("api/status", authenticated = true).json ?: return null
        if (!status.enabled("sharing")) return null
        val member = status["participant"]
        if (member != null) {
            if (!member.isJsonObject) return null
            val id = member.asJsonObject.string("id")
            return takeIf { !id.isNullOrBlank() && id != "main" && !member.asJsonObject.string("name").isNullOrBlank() }
        }
        if (!status.enabled("pairable")) return this

        val registration = try {
            read("api/pairing", authenticated = true, method = "POST").json
        } catch (_: IOException) {
            null // Pairing is optional. The verified QR session still works.
        } ?: return this
        val deviceKey = registration.string("key") ?: return this
        val id = registration.string("serverId") ?: return this
        if (deviceKey == key || id == key || !token.matches(deviceKey) || !token.matches(id)) return this
        return Connection(root, deviceKey, id)
    }

    enum class Reconnect { CONNECTED, REVOKED, UNAVAILABLE }

    // A LAN address can be reassigned. Check both public endpoints before sending a stored key.
    private suspend fun sameServer() = serverId != null &&
        read("api/session").json?.string("role") == "guest" &&
        read("api/pairing").json?.string("serverId") == serverId

    suspend fun reconnect(waitForRetry: suspend (seconds: Int) -> Unit): Reconnect {
        var seconds = 1
        while (true) {
            try {
                if (!sameServer()) return Reconnect.UNAVAILABLE
                val reply = read("api/status", authenticated = true)
                if (reply.code == 401 || reply.code == 403) return Reconnect.REVOKED
                val status = reply.json ?: return Reconnect.UNAVAILABLE
                return if (status.enabled("sharing") && !status.has("participant")) Reconnect.CONNECTED
                else Reconnect.UNAVAILABLE
            } catch (_: IOException) {
                waitForRetry(seconds)
                seconds = minOf(seconds * 2, 30)
            }
        }
    }

    suspend fun revoke() {
        try {
            if (sameServer()) read("api/pairing", authenticated = true, method = "DELETE")
        } catch (_: IOException) {
            // Local deletion must work even when the Mac is offline.
        }
    }

    fun pairingBytes() = "$origin\n$key\n${checkNotNull(serverId)}".toByteArray()

    suspend fun androidUpdate(packageName: String): ApkUpdate? {
        val response = read("api/updates", authenticated = true, http = updateClient).json ?: throw IOException()
        val android = response["android"]?.takeUnless { it.isJsonNull } ?: return null
        if (!android.isJsonObject) throw IOException()
        return ApkUpdate.parse(android.asJsonObject, packageName) ?: throw IOException()
    }

    suspend fun download(update: ApkUpdate, output: OutputStream) {
        // Only these fixed paths on this connection may receive the device key.
        val request = Request.Builder().url("${root}api/updates/android.apk")
            .header("Authorization", "Bearer $key")
            .header("Accept-Encoding", "identity")
            .build()
        val call = updateClient.newCall(request)
        call.timeout().timeout(3, TimeUnit.MINUTES)
        execute(call) { response ->
            if (response.code != 200) throw IOException()
            update.copyVerified(response.body, output)
        }
    }

    private fun JsonObject.string(name: String): String? =
        get(name)?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString

    private fun JsonObject.enabled(name: String): Boolean =
        get(name)?.let { it.isJsonPrimitive && it.asJsonPrimitive.isBoolean && it.asBoolean } == true

    private class Reply(val code: Int, val json: JsonObject?)

    private suspend fun read(
        path: String,
        authenticated: Boolean = false,
        method: String = "GET",
        http: OkHttpClient = client,
    ): Reply {
        val request = Request.Builder().url("$root$path")
        if (authenticated) request.header("Authorization", "Bearer $key")
        if (method == "POST") request.post(ByteArray(0).toRequestBody())
        if (method == "DELETE") request.delete()
        return execute(http.newCall(request.build()), ::parseReply)
    }

    // Deliver failures as values too, so cancellation wins over a late I/O failure.
    private suspend fun <T : Any> execute(call: Call, decode: (Response) -> T?): T {
        return suspendCancellableCoroutine<T?> { pending ->
            pending.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) = pending.resume(null)
                override fun onResponse(call: Call, response: Response) {
                    val reply = try {
                        response.use(decode)
                    } catch (_: IOException) {
                        null
                    }
                    pending.resume(reply)
                }
            })
        } ?: throw IOException()
    }

    private fun parseReply(response: Response): Reply? {
        val code = response.code
        if (code == 408 || code == 429 || code in 500..599) return null
        val body = response.body
        val mime = body.contentType()
        if (code != 200 || mime?.type != "application" || mime.subtype != "json" ||
            body.source().request(4097)
        ) return Reply(code, null)
        val data = try {
            json.fromJson(body.string(), JsonElement::class.java)?.takeIf { it.isJsonObject }?.asJsonObject
        } catch (_: JsonParseException) {
            null
        }
        return Reply(code, data)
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
        // The Mac can close an idle socket while the download confirmation is open.
        // Only the two update GETs can retry on a fresh connection. Keep redirects disabled.
        private val updateClient by lazy { client.newBuilder().retryOnConnectionFailure(true).build() }
        private val json = GsonBuilder().setStrictness(Strictness.STRICT).create()
        private val token = Regex("[A-Za-z0-9_-]{43}")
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

        fun restore(bytes: ByteArray): Connection? {
            val fields = bytes.decodeToString().split('\n')
            if (fields.size != 3) return null
            val (origin, key, serverId) = fields
            if (!token.matches(serverId)) return null
            val saved = parse("$origin/#key=$key") ?: return null
            if (saved.origin != origin) return null
            return Connection(saved.root, saved.key, serverId)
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
