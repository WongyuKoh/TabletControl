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
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

private const val ALIAS = "TabletControl.pairing"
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

    suspend fun load(): Connection? = withContext(io) { read() }

    private fun read(): Connection? {
        return try {
            val bytes = file.openRead().use {
                if (it.channel.size() !in (IV_BYTES + 16L)..1024L) return null
                it.readBytes()
            }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, IV_BYTES))
            Connection.restore(cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES))
        } catch (_: Exception) {
            null // Missing file, unavailable Keystore or unauthenticated data.
        }
    }

    suspend fun save(connection: Connection): Boolean = withContext(io) {
        if (!connection.paired) return@withContext false
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key())
            check(cipher.iv.size == IV_BYTES)
            val encrypted = cipher.iv + cipher.doFinal(connection.pairingBytes())
            ensureActive()
            val out = file.startWrite()
            try {
                out.write(encrypted)
                ensureActive()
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
        val current = read() ?: return@withContext
        if (connection.paired && current.pairingBytes().contentEquals(connection.pairingBytes())) file.delete()
    }
}
