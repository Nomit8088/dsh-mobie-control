package dev.dshmobile.nativemod

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import expo.modules.kotlin.Promise
import java.util.concurrent.Executors

/** UI-only, one system-picked document. No files in app storage, persistent grants or network. */
internal class ConversationExporter(private val context: Context) {
  private val main = Handler(Looper.getMainLooper())
  private val writer = Executors.newSingleThreadExecutor()
  private data class Pending(val code: Int, val bytes: ByteArray, val promise: Promise, var writing: Boolean = false)
  private var pending: Pending? = null
  @Volatile private var destroyed = false
  private var expiry: Runnable? = null

  fun prepare(): Map<String, Any?> = mapOf(
    "supported" to (!destroyed && Build.VERSION.SDK_INT >= 19),
    "schemaVersion" to ConversationExportPolicy.SCHEMA_VERSION,
    "maxBytes" to ConversationExportPolicy.MAX_BYTES,
  )

  fun export(activity: Activity?, markdown: String, promise: Promise) {
    val bytes = ConversationExportPolicy.prepareText(markdown) ?: run { resolve(promise, "error"); return }
    main.post {
      if (destroyed || activity == null || activity.isFinishing || activity.isDestroyed) { resolve(promise, "unavailable"); return@post }
      if (pending != null) { resolve(promise, "error"); return@post }
      val requestCode = requestCodes.next() ?: run { resolve(promise, "unavailable"); return@post }
      val entry = Pending(requestCode, bytes, promise)
      pending = entry
      val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
        .setType("text/markdown").putExtra(Intent.EXTRA_TITLE, "cetus-conversation.md")
        .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
      try {
        activity.startActivityForResult(intent, requestCode)
        val timeout = Runnable {
          if (pending === entry && !entry.writing) {
            pending = null; expiry = null; resolve(entry.promise, "cancelled")
          }
        }
        expiry = timeout
        main.postDelayed(timeout, 15 * 60 * 1000L)
      } catch (_: Exception) { pending = null; resolve(promise, "unavailable") }
    }
  }

  fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?): Boolean {
    val entry = pending?.takeIf { it.code == requestCode && !it.writing } ?: return false
    expiry?.let(main::removeCallbacks); expiry = null
    if (destroyed || resultCode != Activity.RESULT_OK) { pending = null; resolve(entry.promise, "cancelled"); return true }
    val uri = data?.data
    if (uri == null || !ConversationExportPolicy.safeDestination(uri.scheme, uri.authority, uri.query, uri.fragment) ||
      !DocumentsContract.isDocumentUri(context, uri) || ((data?.flags ?: 0) and Intent.FLAG_GRANT_WRITE_URI_PERMISSION) == 0) {
      pending = null; resolve(entry.promise, "error"); return true
    }
    entry.writing = true
    try {
      writer.execute {
        val status = try {
          if (destroyed) throw IllegalStateException("export cancelled")
          context.contentResolver.openOutputStream(uri, "wt")?.use { output ->
            output.write(entry.bytes); output.flush()
          } ?: throw IllegalStateException("document unavailable")
          "saved"
        } catch (_: Exception) { "error" }
        main.post { if (pending === entry) { pending = null; resolve(entry.promise, if (destroyed) "cancelled" else status) } }
      }
    } catch (_: Exception) { pending = null; resolve(entry.promise, "error") }
    return true
  }

  fun destroy() {
    main.post {
      destroyed = true
      expiry?.let(main::removeCallbacks); expiry = null
      val old = pending; pending = null
      old?.let { resolve(it.promise, "cancelled") }
      writer.shutdownNow()
    }
  }
  private fun resolve(promise: Promise, status: String) { promise.resolve(mapOf("status" to status)) }
  // Shared across module instances: pending and late callbacks never share a new request's code.
  companion object { private val requestCodes = ConversationExportRequestCodes() }
}
