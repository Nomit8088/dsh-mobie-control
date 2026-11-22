package dev.dshmobile.nativemod

import okhttp3.MediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okio.Buffer
import okio.BufferedSource
import java.io.File
import java.io.IOException
import java.security.MessageDigest

class UpdateApkTransferTest {
  companion object {
    @JvmStatic fun main(args: Array<String>) {
      require(!System.getProperty("dsh.updater.testDir").isNullOrBlank()) { "set dsh.updater.testDir to a test output directory" }
      val suite = UpdateApkTransferTest()
      val tests = listOf(
        suite::resumesAtThePersistedFileLength,
        suite::ignoredRangeReplacesRatherThanAppends,
        suite::truncatedResponseRetriesUsingBytesActuallyWritten,
        suite::networkFailuresKeepPartialAndStopAfterFourAttempts,
        suite::range416ResetsBeforeRetry,
        suite::badRangeIsRejectedBeforeAppendingAndWithoutRetry,
        suite::invalidAndOverflowingContentRangesAreRejected,
        suite::wrongContentLengthIsRejectedWithoutWriting,
        suite::unknownLengthCannotExceedManifestBounds,
        suite::permanentHttpAndTlsFailuresAreNotRetried,
        suite::transientHttpIsRetried,
        suite::completePartNeedsNoNetworkButStillRequiresHashVerification,
        suite::changedCacheSizeFailsVerification,
        suite::oversizedPartialIsRemovedBeforeAnyRequest,
        suite::validationRejectsUnsafeInputs,
      )
      tests.forEach { test -> test(); println("PASS ${test.name}") }
      println("Native updater regression: ${tests.size} passed")
    }
  }

  private fun assertEquals(expected: Any?, actual: Any?) = check(expected == actual) { "expected $expected, got $actual" }
  private fun assertArrayEquals(expected: ByteArray, actual: ByteArray) = check(expected.contentEquals(actual)) { "file bytes differ" }
  private fun assertNull(actual: Any?) = check(actual == null) { "expected null, got $actual" }
  private fun assertTrue(actual: Boolean) = check(actual)
  private fun assertFalse(actual: Boolean) = check(!actual)
  private fun <T : Throwable> assertThrows(type: Class<T>, action: () -> Unit): T {
    try { action() } catch (error: Throwable) {
      check(type.isInstance(error)) { "expected ${type.name}, got ${error.javaClass.name}: ${error.message}" }
      return requireNotNull(type.cast(error))
    }
    error("expected ${type.name} to be thrown")
  }
  private val temporary = object {
    fun newFile(): File = File(System.getProperty("dsh.updater.testDir"), java.util.UUID.randomUUID().toString()).apply {
      requireNotNull(parentFile).mkdirs()
      createNewFile()
    }
  }
  private val payload = "a-complete-apk-body".toByteArray()
  private val sha = MessageDigest.getInstance("SHA-256").digest(payload).joinToString("") { "%02x".format(it.toInt() and 255) }
  private fun spec() = UpdateDownloadRequest.create("https://gateway.test", "/v1/updates/apk/release.apk", sha, payload.size.toDouble())
  private fun response(request: Request, code: Int, bytes: ByteArray, range: String? = null, declared: Long = bytes.size.toLong()): Response {
    val body = object : ResponseBody() {
      private val content = Buffer().write(bytes)
      override fun contentType(): MediaType? = null
      override fun contentLength(): Long = declared
      override fun source(): BufferedSource = content
    }
    return Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("test")
      .body(body).apply { if (range != null) header("Content-Range", range) }.build()
  }

  fun resumesAtThePersistedFileLength() {
    val part = temporary.newFile().apply { writeBytes(payload.copyOf(5)) }
    UpdateApkTransfer.download(spec(), part, execute = { request ->
      assertEquals("bytes=5-", request.header("Range"))
      assertEquals("identity", request.header("Accept-Encoding"))
      response(request, 206, payload.copyOfRange(5, payload.size), "bytes 5-${payload.lastIndex}/${payload.size}")
    }, progress = { _, _ -> })
    assertArrayEquals(payload, part.readBytes())
    assertEquals(sha, UpdateApkTransfer.verify(part, sha, payload.size.toLong()))
  }

  fun ignoredRangeReplacesRatherThanAppends() {
    val part = temporary.newFile().apply { writeBytes("stale".toByteArray()) }
    UpdateApkTransfer.download(spec(), part, execute = { request ->
      assertEquals("bytes=5-", request.header("Range"))
      response(request, 200, payload)
    }, progress = { _, _ -> })
    assertArrayEquals(payload, part.readBytes())
  }

  fun truncatedResponseRetriesUsingBytesActuallyWritten() {
    val part = temporary.newFile()
    var calls = 0
    val waits = mutableListOf<Int>()
    UpdateApkTransfer.download(spec(), part, execute = { request ->
      calls++
      if (calls == 1) response(request, 200, payload.copyOf(7), declared = payload.size.toLong())
      else {
        assertEquals("bytes=7-", request.header("Range"))
        response(request, 206, payload.copyOfRange(7, payload.size), "bytes 7-${payload.lastIndex}/${payload.size}")
      }
    }, progress = { _, _ -> }, retryWait = { waits.add(it) })
    assertEquals(listOf(1), waits)
    assertEquals(2, calls)
    assertArrayEquals(payload, part.readBytes())
  }

  fun networkFailuresKeepPartialAndStopAfterFourAttempts() {
    val prefix = payload.copyOf(4)
    val part = temporary.newFile().apply { writeBytes(prefix) }
    var calls = 0
    var waits = 0
    assertThrows(IOException::class.java) {
      UpdateApkTransfer.download(spec(), part, execute = { request ->
        calls++
        assertEquals("bytes=4-", request.header("Range"))
        throw IOException("offline")
      }, progress = { _, _ -> }, retryWait = { waits++ })
    }
    assertEquals(4, calls)
    assertEquals(3, waits)
    assertArrayEquals(prefix, part.readBytes())
  }

  fun range416ResetsBeforeRetry() {
    val part = temporary.newFile().apply { writeBytes(payload.copyOf(2)) }
    var calls = 0
    UpdateApkTransfer.download(spec(), part, execute = { request ->
      calls++
      if (calls == 1) response(request, 416, byteArrayOf(), "bytes */${payload.size}")
      else {
        assertNull(request.header("Range"))
        response(request, 200, payload)
      }
    }, progress = { _, _ -> }, retryWait = {})
    assertEquals(2, calls)
    assertArrayEquals(payload, part.readBytes())
  }

  fun badRangeIsRejectedBeforeAppendingAndWithoutRetry() {
    val part = temporary.newFile().apply { writeBytes(payload.copyOf(3)) }
    var calls = 0
    val error = assertThrows(UpdateIntegrityException::class.java) {
      UpdateApkTransfer.download(spec(), part, execute = { request ->
        calls++
        response(request, 206, payload.copyOfRange(3, payload.size), "bytes 2-${payload.lastIndex}/${payload.size}")
      }, progress = { _, _ -> }, retryWait = {})
    }
    assertEquals("ERR_UPDATE_RANGE", error.code)
    assertEquals(1, calls)
    assertEquals(3L, part.length())
  }

  fun invalidAndOverflowingContentRangesAreRejected() {
    listOf(null, "bytes 3-2/18", "bytes 3-18/18", "bytes 3-17/*", "bytes 4-17/18", "bytes 3-17/19",
      "bytes 999999999999999999999999-17/18", "bytes 3-999999999999999999999999/18", "bytes 3-17/18 trailing").forEach { range ->
      assertThrows(UpdateIntegrityException::class.java) { UpdateApkTransfer.validateContentRange(range, 3, 18) }
    }
    assertEquals(15L, UpdateApkTransfer.validateContentRange("bytes 3-17/18", 3, 18))
  }

  fun wrongContentLengthIsRejectedWithoutWriting() {
    val part = temporary.newFile()
    assertThrows(UpdateIntegrityException::class.java) {
      UpdateApkTransfer.download(spec(), part, execute = { response(it, 200, payload, declared = payload.size + 1L) }, progress = { _, _ -> })
    }
    assertEquals(0L, part.length())
  }

  fun unknownLengthCannotExceedManifestBounds() {
    val part = temporary.newFile()
    assertThrows(UpdateIntegrityException::class.java) {
      UpdateApkTransfer.download(spec(), part, execute = { response(it, 200, payload + byteArrayOf(1), declared = -1) }, progress = { _, _ -> })
    }
    assertTrue(part.length() <= payload.size)
  }

  fun permanentHttpAndTlsFailuresAreNotRetried() {
    var calls = 0
    val part = temporary.newFile()
    assertThrows(UpdateHttpException::class.java) {
      UpdateApkTransfer.download(spec(), part, execute = { calls++; response(it, 404, byteArrayOf()) }, progress = { _, _ -> })
    }
    assertEquals(1, calls)
    calls = 0
    assertThrows(PinnedTransportException::class.java) {
      UpdateApkTransfer.download(spec(), part, execute = { calls++; throw PinnedTransportException("ERR_UPDATE_TLS", "Gateway certificate rejected") }, progress = { _, _ -> })
    }
    assertEquals(1, calls)
  }

  fun transientHttpIsRetried() {
    var calls = 0
    val part = temporary.newFile()
    UpdateApkTransfer.download(spec(), part, execute = { request ->
      calls++
      if (calls < 3) response(request, 503, byteArrayOf()) else response(request, 200, payload)
    }, progress = { _, _ -> }, retryWait = {})
    assertEquals(3, calls)
    assertArrayEquals(payload, part.readBytes())
  }

  fun completePartNeedsNoNetworkButStillRequiresHashVerification() {
    val part = temporary.newFile().apply { writeBytes(payload) }
    UpdateApkTransfer.download(spec(), part, execute = { throw AssertionError("unexpected network") }, progress = { _, _ -> })
    assertEquals(sha, UpdateApkTransfer.verify(part, sha, payload.size.toLong()))
    part.writeBytes(ByteArray(payload.size))
    assertEquals("ERR_UPDATE_DIGEST_MISMATCH", assertThrows(UpdateIntegrityException::class.java) {
      UpdateApkTransfer.verify(part, sha, payload.size.toLong())
    }.code)
  }

  fun changedCacheSizeFailsVerification() {
    val file = temporary.newFile().apply { writeBytes(payload.copyOf(2)) }
    assertEquals("ERR_UPDATE_SIZE_MISMATCH", assertThrows(UpdateIntegrityException::class.java) {
      UpdateApkTransfer.verify(file, sha, payload.size.toLong())
    }.code)
  }

  fun oversizedPartialIsRemovedBeforeAnyRequest() {
    val part = temporary.newFile().apply { writeBytes(payload + byteArrayOf(1)) }
    assertThrows(UpdateIntegrityException::class.java) {
      UpdateApkTransfer.download(spec(), part, execute = { throw AssertionError("unexpected network") }, progress = { _, _ -> })
    }
    assertFalse(part.exists())
  }

  fun validationRejectsUnsafeInputs() {
    listOf(Double.NaN, Double.POSITIVE_INFINITY, 0.0, -1.0, 2.5, UpdateDownloadRequest.MAX_BYTES + 1.0).forEach { size ->
      assertThrows(PinnedTransportException::class.java) { UpdateDownloadRequest.create(spec().origin, spec().fileUrl, sha, size) }
    }
    assertThrows(PlatformApiException::class.java) { UpdateDownloadRequest.create("http://gateway.test", spec().fileUrl, sha, 1.0) }
    assertThrows(PlatformApiException::class.java) { UpdateDownloadRequest.create("https://gateway.test/other", spec().fileUrl, sha, 1.0) }
    val badPaths = listOf("https://other.test/apk", "//other.test/apk", "/v1/updates/apk/../a.apk", "/v1/updates/apk/manifest", "/v1/updates/apk/a.apk?x=1")
    badPaths.forEach { path ->
      assertThrows(PinnedTransportException::class.java) { UpdateDownloadRequest.create(spec().origin, path, sha, 1.0) }
    }
    assertThrows(PinnedTransportException::class.java) { UpdateDownloadRequest.create(spec().origin, spec().fileUrl, sha.uppercase(), 1.0) }
    assertEquals("https://gateway.test/v1/updates/apk/release.apk", spec().url)
  }
}
