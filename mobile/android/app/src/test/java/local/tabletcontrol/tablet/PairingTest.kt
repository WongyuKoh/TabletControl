package local.tabletcontrol.tablet

import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import local.tabletcontrol.tablet.Connection.Reconnect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PairingTest {
    private val qr = "q".repeat(43)
    private val device = "D".repeat(41) + "-_"
    private val id = "s".repeat(43)
    private val guest = """{"role":"guest"}"""
    private val main = """{"sharing":true,"pairable":true}"""
    private val invitation = """{"sharing":true,"pairable":true,"participant":{"id":"1","name":"A"}}"""
    private val identity = """{"serverId":"$id"}"""
    private val registration = """{"key":"$device","serverId":"$id"}"""
    private val verifyRequests = listOf("GET /api/session none", "GET /api/status qr")
    private val publicChecks = listOf("GET /api/session none", "GET /api/pairing none")

    // The server records exactly which secret (if any) was sent at each step.
    private inner class Mac {
        val requests = mutableListOf<String>()
        private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val origin = "http://127.0.0.1:${server.address.port}"
        val link = requireNotNull(Connection.parse("$origin/#key=$qr"))
        val saved = requireNotNull(Connection.restore("$origin\n$device\n$id".toByteArray()))
        var session = guest
        var status = main
        var pairing = registration
        var serverId = identity
        var statusCode = 200
        var pairingCode = 200
        var sessionCode = 200
        var beforeReply: (String) -> Unit = {}

        fun run(block: suspend Mac.() -> Unit) {
            server.createContext("/") { exchange ->
                val route = "${exchange.requestMethod} ${exchange.requestURI}"
                val auth = when (exchange.requestHeaders.getFirst("Authorization")) {
                    null -> "none"
                    "Bearer $qr" -> "qr"
                    "Bearer $device" -> "device"
                    else -> "unexpected"
                }
                requests += "$route $auth"
                if (exchange.requestBody.read() != -1) requests += "unexpected body"
                beforeReply(route)
                val (code, text) = when (route) {
                    "GET /api/session" -> sessionCode to session
                    "GET /api/status" -> statusCode to status
                    "GET /api/pairing" -> pairingCode to serverId
                    "POST /api/pairing" -> pairingCode to pairing
                    "DELETE /api/pairing" -> 200 to "{}"
                    else -> 404 to "{}"
                }
                if (code == 0) return@createContext exchange.close()
                exchange.responseHeaders.set("Content-Type", "application/json")
                if (code in 300..399) exchange.responseHeaders.set("Location", "/redirect")
                val bytes = text.toByteArray()
                exchange.sendResponseHeaders(code, bytes.size.toLong())
                exchange.responseBody.use { it.write(bytes) }
            }
            server.start()
            try {
                runBlocking { withTimeout(8_000) { block() } }
            } finally {
                server.stop(0)
            }
        }
    }

    @Test fun mainRegistrationExchangesTheQrAndRestartsWithOnlyTheDeviceKey() = Mac().run {
        val result = requireNotNull(link.verify())
        assertTrue(result.paired)
        assertEquals("$origin/#key=$device", result.editorUrl)
        assertEquals("$origin\n$device\n$id", result.pairingBytes().decodeToString())
        val restored = requireNotNull(Connection.restore(result.pairingBytes()))
        assertEquals(Reconnect.CONNECTED, restored.reconnect { error("Unexpected retry") })
        assertEquals(verifyRequests + "POST /api/pairing qr" + publicChecks + "GET /api/status device", requests)
        assertFalse(restored.toString().contains(device))
    }

    @Test fun invitationsOlderServersAndNonBooleanFlagsStaySessionOnly() {
        for (reply in listOf(invitation, """{"sharing":true}""", """{"sharing":true,"pairable":"true"}""",
            """{"sharing":true,"pairable":false}""")) Mac().run {
            status = reply
            assertEquals(link, link.verify())
            assertFalse(link.paired)
            assertEquals(verifyRequests, requests)
        }
    }

    @Test fun failedOrMalformedRegistrationKeepsTheVerifiedSession() {
        for ((code, reply) in listOf(
            403 to registration, 307 to registration, 500 to registration, 200 to "{",
            200 to registration.replace(device, qr), 200 to registration.replace(device, device + "1"),
            200 to registration.replace(id, qr), 200 to registration.replace(id, id.dropLast(1)), 200 to registration.replace(id, "가".repeat(43)),
            200 to registration.replace(device, " ".repeat(43)), 200 to registration + " ".repeat(4096),
        )) Mac().run {
            pairingCode = code
            pairing = reply
            assertEquals(link, link.verify())
            assertEquals(verifyRequests + "POST /api/pairing qr", requests)
        }
    }

    @Test fun rejectsUntrustedSavedOriginsKeysAndIds() {
        val origin = "http://192.168.1.2:4176"
        val valid = "$origin\n$device\n$id"
        for (text in listOf(
            valid + "\n", valid.replace(origin, "http://evil.example"),
            valid.replace(origin, "https://user@example.org"), valid.replace(origin, "$origin/"),
            valid.replace(origin, "$origin?x"), valid.replace(origin, "$origin/#key=$qr"),
            valid.replace(device, "가".repeat(43)), valid.replace(id, "+".repeat(43)), valid.drop(1),
        )) assertNull(Connection.restore(text.toByteArray()))
    }

    @Test fun wrongServerAdminPortAndRedirectsNeverReceiveAStoredKeyEvenDuringDeletion() {
        Mac().run {
            session = """{"role":"host"}"""
            assertEquals(Reconnect.UNAVAILABLE, saved.reconnect { error("Unexpected retry") })
            saved.revoke()
            assertEquals(List(2) { "GET /api/session none" }, requests)
        }
        for (code in listOf(200, 307, 401, 403, 404)) Mac().run {
            pairingCode = code
            if (code == 200) serverId = identity.replace(id, "x".repeat(43))
            assertEquals(Reconnect.UNAVAILABLE, saved.reconnect { error("Unexpected retry") })
            saved.revoke()
            assertEquals(publicChecks + publicChecks, requests)
        }
    }

    @Test fun onlyAnAuthenticatedRejectionRevokesTheStoredKey() {
        for (code in listOf(401, 403, 302, 404, 200)) Mac().run {
            status = invitation
            statusCode = code
            val expected = if (code == 401 || code == 403) Reconnect.REVOKED else Reconnect.UNAVAILABLE
            assertEquals(expected, saved.reconnect { error("Unexpected retry") })
            assertEquals(publicChecks + "GET /api/status device", requests)
        }
    }

    @Test fun aMacThatComesOnlineLaterNeedsNoNewQr() = Mac().run {
        sessionCode = 0 // Close the socket without a response on the first attempt.
        val result = saved.reconnect { seconds ->
            assertEquals(1, seconds)
            sessionCode = 200
        }
        assertEquals(Reconnect.CONNECTED, result)
        assertEquals(listOf("GET /api/session none") + publicChecks + "GET /api/status device", requests)
    }

    @Test fun retriesAreBoundedAndRepeatPublicChecksBeforeUsingTheKey() = Mac().run {
        val delays = mutableListOf<Int>()
        statusCode = 503
        val result = saved.reconnect { seconds ->
            delays += seconds
            if (delays.size == 7) statusCode = 200
        }
        assertEquals(Reconnect.CONNECTED, result)
        assertEquals(listOf(1, 2, 4, 8, 16, 30, 30), delays)
        assertEquals(List(8) { publicChecks + "GET /api/status device" }.flatten(), requests)
    }

    @Test fun cancellationDuringTheServerCheckCannotOpenTheEditorOrSendTheKey() = Mac().run {
        val checking = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        beforeReply = { route ->
            if (route == "GET /api/pairing") {
                checking.complete(Unit)
                release.await(3, TimeUnit.SECONDS)
            }
        }
        coroutineScope {
            val job = launch {
                saved.reconnect { error("Cancelled connection retried") }
                error("Cancelled connection resumed")
            }
            checking.await()
            try {
                withTimeout(1_000) { job.cancelAndJoin() }
            } finally {
                release.countDown()
            }
        }
        assertEquals(publicChecks, requests)
    }

    @Test fun explicitlyForgettingRevokesOnlyTheCheckedDevice() = Mac().run {
        saved.revoke()
        assertEquals(publicChecks + "DELETE /api/pairing device", requests)
    }
}
