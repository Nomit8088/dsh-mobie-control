/**
 * APK update download + install (docs/protocol.md §15).
 *
 * Why this is native rather than JS:
 *  - an APK is ~88 MB; routing it through the JS bridge (base64 or chunk arrays)
 *    would triple memory and take minutes. Here it streams straight to disk;
 *  - the TLS pin is enforced by the same PinnedClient the rest of the app uses, so
 *    the download rides the gateway connection trust the app already has;
 *  - the SHA-256 in the signed manifest is re-checked against the bytes actually
 *    written, so a truncated/corrupted transfer can never be installed;
 *  - handing a file to the system installer needs FileProvider (content:// URI) and
 *    REQUEST_INSTALL_PACKAGES, both of which live in native/app config.
 *
 * The manifest signature is NOT checked here: that is the protocol package's job
 * (pure, unit-tested) and it happens before this is ever called. This layer only
 * guarantees "the bytes on disk are exactly the bytes the manifest named".
 */
package dev.dshmobile.nativemod

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import okhttp3.Request
import java.io.File
import java.security.MessageDigest

internal class ApkUpdater(private val context: Context) {

  private companion object {
    /** Only files this class wrote live here; see res/xml/dsh_update_paths.xml. */
    const val UPDATE_DIR = "updates"
    const val MAX_BYTES = 256L * 1024 * 1024
  }

  private fun updatesDir(): File = File(context.cacheDir, UPDATE_DIR).apply { mkdirs() }

  /**
   * Stream [url] (pinned to [expectedSpkiB64]) into the app cache, hashing as we go.
   * Returns `{path, sizeBytes, sha256}`. Nothing is left on disk when any check fails.
   */
  fun download(
    url: String,
    expectedSpkiB64: String,
    expectedSha256: String,
    expectedSizeBytes: Long,
    fileName: String,
    transport: PinnedTransport,
  ): Map<String, Any?> {
    if (expectedSha256.length != 64 || !expectedSha256.all { it in "0123456789abcdef" }) {
      throw PinnedTransportException("ERR_UPDATE_BAD_DIGEST", "manifest sha256 must be 64 lowercase hex chars")
    }
    if (expectedSizeBytes <= 0 || expectedSizeBytes > MAX_BYTES) {
      throw PinnedTransportException("ERR_UPDATE_BAD_SIZE", "manifest sizeBytes is out of range")
    }
    // Flat name only: a caller-supplied separator would escape the cache dir.
    if (!Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$").matches(fileName)) {
      throw PinnedTransportException("ERR_UPDATE_BAD_NAME", "file name must be flat")
    }

    val target = File(updatesDir(), fileName)
    val partial = File(updatesDir(), fileName + ".part")
    partial.delete()

    val client = transport.httpClientFor(expectedSpkiB64)
    val request = Request.Builder().url(url).get().build()
    try {
      client.newCall(request).execute().use { response ->
        if (!response.isSuccessful) {
          throw PinnedTransportException("ERR_UPDATE_HTTP", "download failed with HTTP " + response.code)
        }
        val body = response.body ?: throw PinnedTransportException("ERR_UPDATE_HTTP", "empty response body")
        val declared = body.contentLength()
        if (declared > 0 && declared != expectedSizeBytes) {
          throw PinnedTransportException(
            "ERR_UPDATE_SIZE_MISMATCH",
            "server declared " + declared + " bytes, manifest says " + expectedSizeBytes,
          )
        }
        val digest = MessageDigest.getInstance("SHA-256")
        var total = 0L
        body.byteStream().use { input ->
          partial.outputStream().use { output ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
              val read = input.read(buffer)
              if (read < 0) break
              total += read
              if (total > MAX_BYTES) throw PinnedTransportException("ERR_UPDATE_TOO_LARGE", "download exceeded the size limit")
              digest.update(buffer, 0, read)
              output.write(buffer, 0, read)
            }
          }
        }
        if (total != expectedSizeBytes) {
          throw PinnedTransportException(
            "ERR_UPDATE_SIZE_MISMATCH",
            "downloaded " + total + " bytes, manifest says " + expectedSizeBytes,
          )
        }
        val actual = digest.digest().joinToString("") { "%02x".format(it) }
        if (actual != expectedSha256) {
          throw PinnedTransportException(
            "ERR_UPDATE_DIGEST_MISMATCH",
            "sha256 mismatch: expected $expectedSha256, got $actual",
          )
        }
        // Only after every check passes does the file become visible under its
        // final name, so a failed attempt can never be handed to the installer.
        if (!partial.renameTo(target)) {
          throw PinnedTransportException("ERR_UPDATE_STORE", "could not move the download into place")
        }
        return mapOf(
          "path" to target.absolutePath,
          "sizeBytes" to total,
          "sha256" to actual,
        )
      }
    } finally {
      partial.delete()
    }
  }

  /**
   * Hand a previously downloaded APK to the system installer. The user still
   * confirms; Android does not allow silent installs.
   */
  fun install(absolutePath: String) {
    val file = File(absolutePath)
    // Refuse anything outside the directory this class owns: a stale/forged path
    // must not turn into "install an arbitrary file".
    val root = updatesDir().canonicalFile
    val canonical = file.canonicalFile
    if (!canonical.path.startsWith(root.path + File.separator) || !canonical.isFile) {
      throw PinnedTransportException("ERR_UPDATE_BAD_PATH", "not a downloaded update file")
    }
    val authority = context.packageName + ".updatefiles"
    val uri: Uri = FileProvider.getUriForFile(context, authority, canonical)
    val intent = Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(uri, "application/vnd.android.package-archive")
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    context.startActivity(intent)
  }

  /** Remove leftover downloads (called before a new download and after install). */
  fun clear() {
    updatesDir().listFiles()?.forEach { it.delete() }
  }
}
