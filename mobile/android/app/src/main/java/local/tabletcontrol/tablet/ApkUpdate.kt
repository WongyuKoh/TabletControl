package local.tabletcontrol.tablet

import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.os.Build
import androidx.core.content.pm.PackageInfoCompat
import com.google.gson.JsonObject
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.security.MessageDigest
import okhttp3.ResponseBody

internal val PackageInfo.code: Long get() = PackageInfoCompat.getLongVersionCode(this)

internal class ApkUpdate private constructor(
    private val packageName: String,
    val versionCode: Long,
    val versionName: String,
    private val size: Long,
    private val sha256: String,
) {
    companion object {
        private const val MAX_SIZE = 128L * 1024 * 1024
        private val digestFormat = Regex("[0-9a-f]{64}")
        private val versionFormat = Regex("""[0-9]+(?:\.[0-9]+){1,3}""")

        fun parse(data: JsonObject, packageName: String): ApkUpdate? {
            fun field(key: String) = data[key]?.takeIf { it.isJsonPrimitive }?.asJsonPrimitive
            fun text(key: String) = field(key)?.takeIf { it.isString }?.asString
            fun number(key: String) = field(key)?.takeIf { it.isNumber }?.asString?.toLongOrNull()

            if (text("packageName") != packageName) return null
            val code = number("versionCode")?.takeIf { it in 1..Int.MAX_VALUE.toLong() } ?: return null
            // Only display the same bounded version format the Mac publishes.
            val name = text("versionName")?.takeIf { it.length <= 32 && versionFormat.matches(it) } ?: return null
            val size = number("size")?.takeIf { it in 1..MAX_SIZE } ?: return null
            val digest = text("sha256")?.takeIf { digestFormat.matches(it) } ?: return null
            return ApkUpdate(packageName, code, name, size, digest)
        }
    }

    // A chunked response has no declared length. Bound the stream independently.
    fun copyVerified(body: ResponseBody, output: OutputStream) {
        if (body.contentLength() != -1L && body.contentLength() != size) throw IOException()
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(64 * 1024)
        var total = 0L
        val input = body.byteStream()
        while (true) {
            val count = input.read(buffer)
            if (count == -1) break
            total += count
            if (total > size) throw IOException()
            digest.update(buffer, 0, count)
            output.write(buffer, 0, count)
        }
        if (total != size || digest.digest().toHexString() != sha256) throw IOException()
    }

    @Suppress("DEPRECATION")
    fun verify(manager: PackageManager, apk: File): Boolean {
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES
            else PackageManager.GET_SIGNATURES
        val installed = manager.getPackageInfo(packageName, flags)
        val archive = manager.getPackageArchiveInfo(apk.path, flags) ?: return false
        return matches(installed, archive)
    }

    fun matches(installed: PackageInfo, archive: PackageInfo): Boolean {
        if (installed.packageName != packageName || archive.packageName != packageName ||
            versionCode <= installed.code || versionCode != archive.code || versionName != archive.versionName
        ) return false
        val signers = installed.signers()
        return signers.isNotEmpty() && signers == archive.signers()
    }

    // Match all current signers, never just one certificate or a past signing key.
    @Suppress("DEPRECATION")
    private fun PackageInfo.signers(): Set<Signature> {
        val current = if (Build.VERSION.SDK_INT >= 28) signingInfo?.apkContentsSigners else signatures
        return current.orEmpty().toSet()
    }
}
