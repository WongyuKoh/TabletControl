package local.tabletcontrol.tablet

import com.google.gson.JsonParser
import com.sun.net.httpserver.HttpServer
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.InetSocketAddress
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

internal const val APP = "local.tabletcontrol.tablet"
internal val apkBytes = ByteArray(70_000) { it.toByte() }
private val digest = MessageDigest.getInstance("SHA-256").digest(apkBytes).toHexString()
private val apkJson = """{"packageName":"$APP","versionCode":4,"versionName":"1.3","size":70000,"sha256":"$digest"}"""

internal class UpdateMac : AutoCloseable {
    private val device = "d".repeat(43)
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private val origin = "http://127.0.0.1:${server.address.port}"
    val connection = requireNotNull(Connection.restore("$origin\n$device\n${"s".repeat(43)}".toByteArray()))
    val requests = CopyOnWriteArrayList<String>()
    var metadata = """{"android":$apkJson,"ipad":{}}"""
    var bytes = apkBytes
    var redirect: String? = null
    var chunked = false
    var editorAgent: String? = null
    var onDownload: () -> Unit = {}

    init {
        server.createContext("/") { exchange ->
            val path = exchange.requestURI.toString()
            if (path == "/") {
                editorAgent = exchange.requestHeaders.getFirst("User-Agent")
                exchange.responseHeaders.set("Content-Type", "text/html")
                exchange.sendResponseHeaders(200, 0)
                exchange.responseBody.use { it.write("<html></html>".toByteArray()) }
                return@createContext
            }
            val auth = exchange.requestHeaders.getFirst("Authorization")
            requests += if (auth == "Bearer $device") "${exchange.requestMethod} $path" else "wrong key"
            val binary = path == "/api/updates/android.apk"
            if (binary) onDownload()
            val content = if (binary) bytes else metadata.toByteArray()
            val mime = if (binary) "application/vnd.android.package-archive" else "application/json"
            exchange.responseHeaders.set("Content-Type", mime)
            if (path == redirect) exchange.responseHeaders.set("Location", "/untrusted")
            exchange.sendResponseHeaders(if (path == redirect) 307 else 200, if (binary && chunked) 0 else content.size.toLong())
            exchange.responseBody.use { it.write(content) }
        }
        server.start()
    }

    override fun close() = server.stop(0)
}

class ApkUpdateTest {
    @Test fun validatesTypesPackageSizeAndDigestBeforeDownloading() {
        fun parse(json: String) = ApkUpdate.parse(JsonParser.parseString(json).asJsonObject, APP)
        assertNotNull(parse(apkJson.replace("70000", "134217728")))
        for ((field, replacements) in listOf(
            APP to listOf("another.app"),
            "70000" to listOf("0", "-1", "134217729", "70000.1", "\"70000\"", "null"),
            ":4," to listOf(":0,", ":-1,", ":\"4\",", ":2147483648,", ":4.5,", ":true,"),
            "\"1.3\"" to listOf(
                "1.3", "\"\"", "null", "\"1.3\\nFake prompt\"", "\"1.2.3.4.5\"", "\"1.${"3".repeat(31)}\"",
            ),
            digest to listOf(digest.uppercase(), digest.dropLast(1), "g".repeat(64)),
        )) for (value in replacements) assertNull(value, parse(apkJson.replace(field, value)))
        assertNull(parse("{}"))
    }

    @Test fun usesOnlyAuthenticatedFixedPathsAndVerifiesChunkedDownloads() = UpdateMac().use { mac ->
        mac.metadata = mac.metadata.replace("\"android\":{", """"android":{"url":"https://other.example/app.apk",""")
        mac.chunked = true
        val output = ByteArrayOutputStream()
        runBlocking {
            val update = requireNotNull(mac.connection.androidUpdate(APP))
            mac.connection.download(update, output)
        }
        assertArrayEquals(apkBytes, output.toByteArray())
        assertEquals(listOf("GET /api/updates", "GET /api/updates/android.apk"), mac.requests)
    }

    @Test fun noAndroidBuildMeansNoUpdate() = UpdateMac().use { mac ->
        for (reply in listOf("""{"ipad":{}}""", """{"android":null}""")) {
            mac.metadata = reply
            assertNull(runBlocking { mac.connection.androidUpdate(APP) })
        }
    }

    @Test fun rejectsRedirectsForMetadataAndApk() {
        for (path in listOf("/api/updates", "/api/updates/android.apk")) UpdateMac().use { mac ->
            mac.redirect = path
            assertThrows(IOException::class.java) {
                runBlocking {
                    val update = requireNotNull(mac.connection.androidUpdate(APP))
                    mac.connection.download(update, ByteArrayOutputStream())
                }
            }
            assertEquals("GET $path", mac.requests.last())
        }
    }

    @Test fun rejectsTruncationExcessDataAndTamperingWithOrWithoutContentLength() {
        for (chunked in listOf(true, false)) UpdateMac().use { mac ->
            val update = requireNotNull(runBlocking { mac.connection.androidUpdate(APP) })
            mac.chunked = chunked
            for (bytes in listOf(apkBytes.copyOf(1), apkBytes + 1.toByte(), apkBytes.reversedArray())) {
                mac.bytes = bytes
                val output = ByteArrayOutputStream()
                assertThrows(IOException::class.java) { runBlocking { mac.connection.download(update, output) } }
                assertTrue(output.size() <= apkBytes.size)
            }
        }
    }
}
