package local.tabletcontrol.tablet

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

private const val ALIAS = "TabletControl.pairing"
private const val MAX_BYTES = 1024L * 1024
private const val IV_BYTES = 12

private fun deviceKey(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setKeySize(256)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
        init(spec)
        generateKey()
    }
}

internal class PairingStore(noBackupDir: File, private val key: () -> SecretKey = ::deviceKey) {
    private val file = AtomicFile(File(noBackupDir, "pairing"))

    // Serialize reads and replacements across activity recreation. Never fall back to plaintext.
    private companion object {
        val io = Dispatchers.IO.limitedParallelism(1)
    }

    suspend fun load(): Connection? = all().firstOrNull()

    suspend fun all(): List<Connection> = withContext(io) { read().orEmpty() }

    // The first record is the last selection. Legacy files contain exactly one record.
    private fun read(): List<Connection>? {
        return try {
            val bytes = file.openRead().use {
                if (it.channel.size() !in (IV_BYTES + 16L)..MAX_BYTES) return null
                it.readBytes()
            }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, IV_BYTES))
            cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES).decodeToString()
                .split("\n\n").map { Connection.restore(it.toByteArray()) ?: return null }
        } catch (_: java.io.FileNotFoundException) {
            if (file.baseFile.exists()) null else emptyList()
        } catch (_: Exception) {
            null // Never overwrite an unreadable collection.
        }
    }

    suspend fun save(connection: Connection): Boolean = withContext(io) {
        if (!connection.paired) return@withContext false
        val current = read() ?: return@withContext false
        write(listOf(connection) + current.filterNot { it.origin == connection.origin })
    }

    private suspend fun write(records: List<Connection>): Boolean {
        return try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key())
            check(cipher.iv.size == IV_BYTES)
            val plaintext = records.joinToString("\n\n") { it.pairingBytes().decodeToString() }
            val encrypted = cipher.iv + cipher.doFinal(plaintext.toByteArray())
            if (encrypted.size > MAX_BYTES) return false
            currentCoroutineContext().ensureActive()
            val out = file.startWrite()
            try {
                out.write(encrypted)
                currentCoroutineContext().ensureActive()
                file.finishWrite(out)
            } catch (error: Exception) {
                file.failWrite(out)
                throw error
            }
            true
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            false
        }
    }

    // Finish a requested deletion even if the user immediately leaves the screen.
    suspend fun forget(connection: Connection) = withContext(NonCancellable + io) {
        val current = read() ?: return@withContext false
        if (!connection.paired) return@withContext false
        val remaining = current.filterNot { it.pairingBytes().contentEquals(connection.pairingBytes()) }
        when {
            remaining.size == current.size -> true
            remaining.isNotEmpty() -> write(remaining)
            else -> {
                file.delete()
                !file.baseFile.exists()
            }
        }
    }
}
