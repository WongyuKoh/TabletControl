package local.tabletcontrol.tablet

import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectionTest {
    private val key = "a".repeat(41) + "_-"
    private val suffix = "/#key=$key"

    @Test fun acceptsTabletAndInvitationOrigins() {
        for (base in listOf(
            "http://localhost:4176", "http://127.0.0.1:4174", "http://[::1]", "http://10.1.2.3",
            "http://172.16.0.1:1", "http://172.31.255.255:65535", "http://192.168.1.1:12345",
            "https://mac.example.ts.net", "https://10.0.0.1:8443", "https://[2001:db8::1]:8443",
        )) {
            val link = requireNotNull(Connection.parse(base + suffix))
            assertEquals(base, link.origin)
            assertEquals(base + suffix, link.editorUrl)
            assertFalse(link.toString().contains(key))
            assertTrue(link.allowsResource("$base/api/frame"))
            assertFalse(link.allowsResource("$base.example.org/api/frame"))
            assertFalse(link.allowsResource("$base@other.example.org/"))
            assertFalse(link.allowsResource("file:///etc/hosts"))
        }
        assertEquals("https://example.com", Connection.parse("https://EXAMPLE.com:443$suffix")?.origin)
        assertEquals("http://localhost", Connection.parse("http://LOCALHOST:80$suffix")?.origin)
    }

    @Test fun rejectsInvalidOriginsAndNonCanonicalLinks() {
        for (base in listOf(
            "http://example.org", "http://10.0.0.256", "http://10.1.2.-0", "http://10.0.0.01",
            "http://172.15.255.255", "http://172.32.0.1", "http://192.169.0.1", "http://169.254.0.1",
            "http://127.1", "http://0.0.0.0", "http://2130706433", "http://[::ffff:127.0.0.1]",
            "ftp://localhost", "file://localhost", "javascript:alert(1)", "http://%6cocalhost",
            "https://", "https://[:::]", "https://a:0", "https://a:65536", "https://a:", "https://a:080",
            "https://a?", "https://a/..", "https://a/path", "https://a//", "https://a/?q=1",
            "https://user@a", "https://u:p@a", "https://a\\@b", "https://a..com", "https://a-.com",
            "https://-a", "https://a.123", "https://a%2f.com", " https://a", "https://" + "x".repeat(64),
        )) assertNull(base, Connection.parse(base + suffix))
        for (tail in listOf(
            "", suffix.dropLast(1), suffix + "a", suffix + "&x", suffix + "#", suffix + "\n",
            suffix.replace('_', '+'), suffix.drop(1), suffix.replace("#", "?"), suffix.replace("key", "token"),
        )) assertNull(Connection.parse("http://localhost$tail"))
    }

    @Test fun verifiesMainAndParticipantOnlyAfterGuestSession() {
        assertTrue(verify())
        assertTrue(verify(status = """{"sharing":true,"participant":{"id":"one","name":"참여자"}}"""))
        assertFalse(verify(session = """{"role":"host","token":"ignored"}""", sendsKey = false))
        assertFalse(verify(session = """{"role":true}""", sendsKey = false))
        assertFalse(verify(sessionCode = 401, sendsKey = false))
        assertFalse(verify(statusCode = 401))
        assertFalse(verify(statusCode = 403))
    }

    @Test fun rejectsRedirectsAtBothStepsWithoutFollowingThem() {
        assertFalse(verify(sessionCode = 302, sendsKey = false))
        assertFalse(verify(statusCode = 307))
    }

    @Test fun acceptsOnlyHtmlFromOriginalRootAndSendsNoCredentials() {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val requests = mutableListOf<String>()
        val agent = "WebView TabletControlTablet/1.0"
        val html = "<div id=\"root\"></div>"
        val replies = listOf(200 to "text/html", 302 to "text/html", 404 to "text/html", 200 to "text/plain")
        server.createContext("/") { exchange ->
            val headers = exchange.requestHeaders
            requests.add(if (headers.getFirst("User-Agent") == agent && "Authorization" !in headers)
                exchange.requestURI.toString() else "unexpected headers")
            val (code, type) = replies.getOrElse(requests.lastIndex) { 404 to "text/plain" }
            exchange.responseHeaders.set("Content-Type", type)
            exchange.responseHeaders.set("Content-Security-Policy", "frame-ancestors 'none'")
            if (code == 302) exchange.responseHeaders.set("Location", "/redirect")
            exchange.sendResponseHeaders(code, html.length.toLong())
            exchange.responseBody.use { it.write(html.toByteArray()) }
        }
        server.start()
        try {
            val link = requireNotNull(Connection.parse("http://127.0.0.1:" + server.address.port + suffix))
            val page = requireNotNull(link.document(agent))
            assertEquals(html, page.html.decodeToString())
            assertTrue(page.policy.contains("frame-ancestors 'none'"))
            assertTrue(page.policy.contains("default-src 'self'"))
            repeat(3) { assertNull(link.document(agent)) }
            assertEquals(List(4) { "/" }, requests)
        } finally {
            server.stop(0)
        }
    }

    @Test fun rejectsMalformedDisabledAndOversizedResponses() {
        for (status in listOf(
            "null", "{}", "{", "[]", "{'sharing':true}", """{"sharing":"true"}""", """{"sharing":false}""",
            """{"sharing":true,"participant":null}""", """{"sharing":true,"participant":{"name":"A"}}""",
            """{"sharing":true,"participant":{"id":"main","name":"A"}}""",
            """{"sharing":true,"participant":{"id":"1","name":1}}""",
            """{"sharing":true,"participant":{"id":"1","name":" "}}""",
            """{"sharing":true}""" + " ".repeat(4096),
        )) assertFalse(status.take(64), verify(status = status))
        assertFalse(verify(mime = "text/html", sendsKey = false))
    }

    private fun verify(
        session: String = """{"role":"guest"}""",
        status: String = """{"sharing":true}""",
        sessionCode: Int = 200,
        statusCode: Int = 200,
        mime: String = "application/json; charset=utf-8",
        sendsKey: Boolean = true,
    ): Boolean {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val requests = mutableListOf<String>()
        server.createContext("/") { exchange ->
            val path = exchange.requestURI.toString()
            val auth = when (exchange.requestHeaders.getFirst("Authorization")) {
                null -> "none"
                "Bearer $key" -> "key"
                else -> "unexpected"
            }
            requests.add("$path $auth")
            val first = path == "/api/session"
            val bytes = (if (first) session else status).toByteArray()
            val code = if (first) sessionCode else statusCode
            exchange.responseHeaders.set("Content-Type", mime)
            if (code in 300..399) exchange.responseHeaders.set("Location", "/redirect")
            exchange.sendResponseHeaders(code, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        try {
            val link = requireNotNull(Connection.parse("http://127.0.0.1:" + server.address.port + suffix))
            val verified = runBlocking { link.verify() != null }
            val expected = mutableListOf("/api/session none")
            if (sendsKey) expected += "/api/status key"
            assertEquals(expected, requests)
            return verified
        } finally {
            server.stop(0)
        }
    }
}
