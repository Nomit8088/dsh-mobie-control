package dev.dshmobile.nativemod

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Request
import okhttp3.Response
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest

/** Kept independent of Android so resume/integrity rules can be exercised on the JVM. */
internal data class UpdateDownloadRequest(
  val url: String,
  val expectedSpkiB64: String,
  val expectedSha256: String,
  val expectedSizeBytes: Long,
  val fileName: String,
) {
  companion object {
    const val MAX_BYTES = 256L * 1024 * 1024

    fun create(url: String, pin: String, sha: String, size: Double, name: String): UpdateDownloadRequest {
      val parsed = url.toHttpUrlOrNull()
        ?: throw PinnedTransportException("ERR_INVALID_ARGUMENT", "invalid update URL")
      if (!parsed.isHttps) throw PinnedTransportException("ERR_URL_NOT_SECURE", "updates require HTTPS")
      require(Regex("^[A-Za-z0-9_-]{43}$").matches(pin)) { "expectedSpkiB64 must be 43 base64url characters" }
      if (!Regex("^[0-9a-f]{64}$").matches(sha)) {
        throw PinnedTransportException("ERR_UPDATE_BAD_DIGEST", "sha256 must be 64 lowercase hex characters")
      }
      if (!size.isFinite() || size <= 0 || size > MAX_BYTES || size != size.toLong().toDouble()) {
        throw PinnedTransportException("ERR_UPDATE_BAD_SIZE", "sizeBytes must be a positive integer at most 256 MiB")
      }
      if (!Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$").matches(name)) {
        throw PinnedTransportException("ERR_UPDATE_BAD_NAME", "file name must be flat")
      }
      return UpdateDownloadRequest(parsed.toString(), pin, sha, size.toLong(), name)
    }
  }
}

internal class UpdateIntegrityException(val code: String, message: String) : IOException(message)
internal class UpdateHttpException(val status: Int) : IOException("download failed with HTTP $status")

internal object UpdateApkTransfer {
  const val MAX_ATTEMPTS = 4

  /**
   * A failed transport leaves its bytes on disk. Only a full-file hash can promote a part.
   * execute must use a dedicated pinned client with redirects disabled; pin failures must
   * be converted to PinnedTransportException so they are never retried as network errors.
   */
  fun download(
    request: UpdateDownloadRequest,
    partial: File,
    execute: (Request) -> Response,
    progress: (Long, Int) -> Unit,
    checkRunning: () -> Unit = {},
    retryWait: (Int) -> Unit = { attempt -> Thread.sleep(1000L shl (attempt - 1)) },
  ) {
    if (partial.length() > request.expectedSizeBytes) {
      partial.delete()
      throw UpdateIntegrityException("ERR_UPDATE_SIZE_MISMATCH", "partial file exceeds manifest size")
    }
    for (attempt in 1..MAX_ATTEMPTS) {
      checkRunning()
      val offset = partial.length()
      progress(offset, attempt)
      if (offset == request.expectedSizeBytes) return
      try {
        val builder = Request.Builder().url(request.url).header("Accept-Encoding", "identity").get()
        if (offset > 0) builder.header("Range", "bytes=$offset-")
        execute(builder.build()).use { response ->
          if (response.code == 416) {
            // An interrupted/invalid part must not cause an endless sequence of 416s.
            partial.delete()
            throw IOException("server rejected the resume offset; restarting the download")
          }
          if (response.code != 200 && response.code != 206) throw UpdateHttpException(response.code)
          val encoding = response.header("Content-Encoding")
          if (encoding != null && !encoding.equals("identity", ignoreCase = true)) {
            throw UpdateIntegrityException("ERR_UPDATE_RANGE", "compressed update responses are unsupported")
          }
          val body = response.body ?: throw IOException("empty update response body")
          val append = response.code == 206 && offset > 0
          val start = if (append) offset else 0L
          val expectedBody = if (response.code == 206) {
            validateContentRange(response.header("Content-Range"), offset, request.expectedSizeBytes)
          } else request.expectedSizeBytes
          val declared = body.contentLength()
          if (declared >= 0 && declared != expectedBody) {
            throw UpdateIntegrityException("ERR_UPDATE_SIZE_MISMATCH", "response length differs from manifest/range")
          }
          var received = start
          var responseBytes = 0L
          FileOutputStream(partial, append).use { output ->
            progress(received, attempt) // A server ignoring Range starts at zero, never appends.
            body.byteStream().use { input ->
              val buffer = ByteArray(64 * 1024)
              while (true) {
                checkRunning()
                val count = input.read(buffer)
                if (count < 0) break
                if (received + count > request.expectedSizeBytes || responseBytes + count > expectedBody) {
                  throw UpdateIntegrityException("ERR_UPDATE_SIZE_MISMATCH", "response exceeds manifest/range size")
                }
                output.write(buffer, 0, count)
                received += count
                responseBytes += count
                progress(received, attempt)
              }
            }
            output.fd.sync()
          }
          if (responseBytes != expectedBody || received != request.expectedSizeBytes) {
            // Clean EOF can also be truncation: keep bytes and retry with their exact offset.
            throw IOException("update response ended before the expected size")
          }
          return
        }
      } catch (error: IOException) {
        if (error is UpdateIntegrityException) throw error
        if (error is UpdateHttpException && error.status !in listOf(408, 429) && error.status !in 500..599) throw error
        if (attempt == MAX_ATTEMPTS) throw error
        checkRunning()
        retryWait(attempt)
      }
    }
  }

  /** Returns the exact response byte count, rejecting malformed/misaligned ranges. */
  fun validateContentRange(value: String?, offset: Long, total: Long): Long {
    val match = Regex("^bytes ([0-9]+)-([0-9]+)/([0-9]+)$").matchEntire(value ?: "")
    val start = match?.groupValues?.get(1)?.toLongOrNull()
    val end = match?.groupValues?.get(2)?.toLongOrNull()
    val size = match?.groupValues?.get(3)?.toLongOrNull()
    if (start != offset || end == null || end < offset || end >= total || size != total) {
      throw UpdateIntegrityException("ERR_UPDATE_RANGE", "invalid Content-Range for the requested offset/manifest")
    }
    return end - offset + 1
  }

  fun verify(file: File, expectedSha256: String, expectedSizeBytes: Long): String {
    if (!file.isFile || file.length() != expectedSizeBytes) {
      throw UpdateIntegrityException("ERR_UPDATE_SIZE_MISMATCH", "cached update size differs from manifest")
    }
    val digest = MessageDigest.getInstance("SHA-256")
    var size = 0L
    file.inputStream().use { input ->
      val buffer = ByteArray(64 * 1024)
      while (true) {
        val count = input.read(buffer)
        if (count < 0) break
        size += count
        if (size > expectedSizeBytes) throw UpdateIntegrityException("ERR_UPDATE_SIZE_MISMATCH", "cached update grew during verification")
        digest.update(buffer, 0, count)
      }
    }
    if (size != expectedSizeBytes) throw UpdateIntegrityException("ERR_UPDATE_SIZE_MISMATCH", "cached update changed during verification")
    val actual = digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
    if (actual != expectedSha256) throw UpdateIntegrityException("ERR_UPDATE_DIGEST_MISMATCH", "cached update SHA-256 differs from manifest")
    return actual
  }
}
