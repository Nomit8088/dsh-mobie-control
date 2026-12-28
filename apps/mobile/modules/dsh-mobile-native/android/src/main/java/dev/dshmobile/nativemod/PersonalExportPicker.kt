package dev.dshmobile.nativemod

import android.app.Activity
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import expo.modules.kotlin.Promise
import java.util.concurrent.atomic.AtomicInteger

/** A stale activity result never completes the next request, even across JS reloads. */
internal class PersonalPick<T> {
  private var pending: Pair<Int, T>? = null

  @Synchronized fun begin(value: T): Int {
    check(pending == null)
    val code = codes.incrementAndGet()
    check(code in 10001..17000)
    pending = code to value
    return code
  }

  @Synchronized fun take(code: Int? = null): T? {
    val item = pending ?: return null
    if (code != null && item.first != code) return null
    pending = null
    return item.second
  }

  private companion object { val codes = AtomicInteger(10000) }
}

/** A personal save must never add the chosen directory to the persisted device-control roots. */
internal class PersonalExportPicker {
  private class Request(val promise: Promise, val current: () -> Boolean)
  private val picks = PersonalPick<Request>()

  fun launch(activity: Activity, promise: Promise, current: () -> Boolean) {
    val code = picks.begin(Request(promise, current))
    try {
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(PERMISSIONS)
      activity.startActivityForResult(intent, code)
      Handler(Looper.getMainLooper()).postDelayed({ picks.take(code)?.promise?.resolve(null) }, 15 * 60 * 1000L)
    } catch (_: Exception) { picks.take(code)?.promise?.resolve(null) }
  }

  fun result(code: Int, resultCode: Int, data: Intent?) {
    val request = picks.take(code) ?: return
    val directory = runCatching {
      require(resultCode == Activity.RESULT_OK && data != null && data.clipData == null && data.flags and PERMISSIONS == PERMISSIONS)
      val uri = checkNotNull(data.data)
      require(uri.scheme == "content" && !uri.authority.isNullOrBlank() && '@' !in uri.authority!! && uri.fragment == null && uri.query == null)
      require(DocumentsContract.isTreeUri(uri) && uri.pathSegments.size == 2 && DocumentsContract.getTreeDocumentId(uri).isNotBlank())
      check(request.current())
      uri.toString()
    }.getOrNull()
    request.promise.resolve(directory)
  }

  fun cancel() { picks.take()?.promise?.resolve(null) }

  private companion object {
    const val PERMISSIONS = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
  }
}
