package local.tabletcontrol.tablet

import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.crypto.KeyGenerator
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [26, 36])
class PairingStoreTest {
    private val dir = RuntimeEnvironment.getApplication().noBackupFilesDir
    private val file = File(dir, "pairing")
    private val origin = "http://192.168.1.22:4176"
    private val device = "d".repeat(43)
    private val id = "s".repeat(43)
    private val saved = requireNotNull(Connection.restore("$origin\n$device\n$id".toByteArray()))
    private val next = requireNotNull(Connection.restore("$origin\n${"b".repeat(43)}\n$id".toByteArray()))
    private fun generateKey() = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    private val key = generateKey()
    private val store = PairingStore(dir) { key }

    @Test fun legacyRecordSurvivesAdditionSelectionReplacementAndDeletion() = runBlocking {
        val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(javax.crypto.Cipher.ENCRYPT_MODE, key)
        file.writeBytes(cipher.iv + cipher.doFinal(saved.pairingBytes()))
        val otherOrigin = "http://192.168.1.23:4176"
        val other = requireNotNull(Connection.restore("$otherOrigin\n$device\n$id".toByteArray()))
        assertTrue(store.save(other))
        assertEquals(listOf(otherOrigin, origin), store.all().map { it.origin })
        assertFalse(file.readBytes().decodeToString().contains(otherOrigin))
        assertTrue(store.save(saved))
        assertEquals(origin, PairingStore(dir) { key }.load()?.origin)
        assertTrue(store.save(next))
        store.forget(saved)
        assertEquals(listOf(next.editorUrl, other.editorUrl), store.all().map { it.editorUrl })
        store.forget(next)
        assertEquals(other.editorUrl, store.load()?.editorUrl)
        store.forget(other)
        assertTrue(store.all().isEmpty())
    }

    @Test fun encryptedFileRestoresAfterRestartAndRejectsTampering() = runBlocking {
        assertNull(store.load())
        assertTrue(store.save(saved))
        val bytes = file.readBytes()
        for (field in listOf(origin, device, id)) assertFalse(bytes.decodeToString().contains(field))
        val restarted = PairingStore(dir) { key }
        assertEquals(saved.editorUrl, restarted.load()?.editorUrl)
        assertNull(PairingStore(dir) { generateKey() }.load())
        assertTrue(restarted.save(saved))
        assertFalse(bytes.contentEquals(file.readBytes()))
        bytes[bytes.lastIndex] = (bytes.last().toInt() xor 1).toByte()
        file.writeBytes(bytes)
        assertNull(restarted.load())
        file.writeBytes(ByteArray(4096))
        assertNull(restarted.load())
    }

    @Test fun neverStoresRawLinksOrFallsBackToPlaintextWhenKeystoreFails() = runBlocking {
        val link = requireNotNull(Connection.parse("$origin/#key=$device"))
        assertFalse(store.save(link))
        val broken = PairingStore(dir) { error("No Keystore") }
        assertFalse(broken.save(saved))
        assertFalse(file.exists())
        assertTrue(store.save(saved))
        assertFalse(broken.save(next))
        assertFalse(store.save(link))
        assertEquals(saved.editorUrl, store.load()?.editorUrl)
    }

    @Test fun cancellingDuringEncryptionDoesNotReplaceAnExistingPairing() = runBlocking {
        assertTrue(store.save(saved))
        val started = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        val busy = PairingStore(dir) {
            started.complete(Unit)
            release.await(3, TimeUnit.SECONDS)
            key
        }
        val job = launch { busy.save(next) }
        try {
            withTimeout(3_000) { started.await() }
            job.cancel()
        } finally {
            release.countDown()
        }
        job.join()
        assertEquals(saved.editorUrl, store.load()?.editorUrl)
    }

    @Test fun aLateDeletionCannotForgetANewerConnection() = runBlocking {
        assertTrue(store.save(saved))
        assertTrue(store.save(next))
        store.forget(saved)
        assertEquals(next.editorUrl, store.load()?.editorUrl)
        store.forget(next)
        assertNull(store.load())
        assertFalse(file.exists())
    }
}
