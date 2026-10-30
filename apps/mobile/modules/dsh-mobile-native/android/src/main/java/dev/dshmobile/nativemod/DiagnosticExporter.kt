package dev.dshmobile.nativemod

import android.app.Activity
import android.app.ActivityManager
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.DocumentsContract
import expo.modules.kotlin.Promise
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/** Local-only diagnostics. No cache file, persistent URI grant, arbitrary path or network operation. */
internal class DiagnosticExporter(private val context: Context) {
  private val main = Handler(Looper.getMainLooper())
  private val writer = Executors.newSingleThreadExecutor()
  private data class Pending(val code: Int, val bytes: ByteArray, val promise: Promise, var writing: Boolean = false)
  private var pending: Pending? = null
  @Volatile private var destroyed = false
  private var expiry: Runnable? = null

  fun prepare(): Map<String, Any?> = mapOf(
    "supported" to (!destroyed && Build.VERSION.SDK_INT >= 19),
    "schemaVersion" to DiagnosticExportPolicy.SCHEMA_VERSION,
    "maxBytes" to DiagnosticExportPolicy.MAX_BYTES,
  )
  fun getSystemFacts(): Map<String, Any?> {
    val facts = mutableMapOf<String, Any?>("apiLevel" to Build.VERSION.SDK_INT)
    // Bucket only; Build.MODEL/DEVICE/FINGERPRINT/SERIAL, release properties and IDs are excluded.
    val manufacturer = Build.MANUFACTURER.lowercase(Locale.ROOT)
    facts["manufacturer"] = when (manufacturer) {
      "xiaomi", "redmi", "poco" -> "xiaomi"
      "samsung", "google", "oppo", "vivo", "huawei", "honor", "oneplus", "motorola", "sony" -> manufacturer
      else -> "other"
    }
    try {
      val info = context.packageManager.getPackageInfo(context.packageName, 0)
      facts["buildVersionCode"] = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
    } catch (_: Exception) { /* Unknown facts stay absent. */ }
    try {
      val activity = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
      activity?.let { facts["lowRamDevice"] = it.isLowRamDevice; if (Build.VERSION.SDK_INT >= 28) facts["backgroundRestricted"] = it.isBackgroundRestricted }
    } catch (_: Exception) { }
    try {
      val power = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
      power?.let {
        facts["powerSaveMode"] = it.isPowerSaveMode
        if (Build.VERSION.SDK_INT >= 23) facts["batteryOptimizationIgnored"] = it.isIgnoringBatteryOptimizations(context.packageName)
      }
    } catch (_: Exception) { }
    try {
      val keyguard = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
      keyguard?.let { if (Build.VERSION.SDK_INT >= 23) facts["deviceLocked"] = it.isDeviceLocked }
    } catch (_: Exception) { }
    return facts
  }

  /** Called only after explicit save click; validation precedes showing any system UI. */
  fun export(activity: Activity?, json: String, promise: Promise) {
    if (json.length > DiagnosticExportPolicy.MAX_BYTES) { resolve(promise, "error"); return }
    val bytes = prepareJson(json) ?: run { resolve(promise, "error"); return }
    main.post {
      if (destroyed || activity == null || activity.isFinishing || activity.isDestroyed) { resolve(promise, "unavailable"); return@post }
      if (pending != null) { resolve(promise, "error"); return@post }
      val requestCode = nextCode.incrementAndGet()
      if (requestCode > 31000) { resolve(promise, "unavailable"); return@post }
      val entry = Pending(requestCode, bytes, promise)
      pending = entry
      val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
        .setType("application/json").putExtra(Intent.EXTRA_TITLE, "cetus-diagnostics.json")
        .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
      try {
        activity.startActivityForResult(intent, requestCode)
        // Release the bounded payload if a ROM drops its result callback. Never report success.
        val timeout = Runnable { if (pending === entry && !entry.writing) { pending = null; expiry = null; resolve(entry.promise, "cancelled") } }
        expiry = timeout
        main.postDelayed(timeout, 15 * 60 * 1000L)
      } catch (_: Exception) { pending = null; resolve(promise, "unavailable") }
    }
  }

  /** Forward from the module's existing OnActivityResult callback. Must run on main. */
  fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?): Boolean {
    val entry = pending?.takeIf { it.code == requestCode && !it.writing } ?: return false
    expiry?.let(main::removeCallbacks); expiry = null
    if (destroyed || resultCode != Activity.RESULT_OK) { pending = null; resolve(entry.promise, "cancelled"); return true }
    val uri = data?.data
    if (uri == null || !DiagnosticExportPolicy.safeDestination(uri.scheme, uri.authority, uri.query, uri.fragment) ||
      !DocumentsContract.isDocumentUri(context, uri) || ((data?.flags ?: 0) and Intent.FLAG_GRANT_WRITE_URI_PERMISSION) == 0) {
      pending = null; resolve(entry.promise, "error"); return true
    }
    entry.writing = true
    try {
      writer.execute {
        val status = try {
          // Write only the one URI returned by this picker. Never retain its grant or expose it to JS.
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

  /** Forward from OnDestroy. No internal diagnostics files exist to expire or clean up. */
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
  private fun prepareJson(json: String): ByteArray? = try {
    require(json.toByteArray(Charsets.UTF_8).size <= DiagnosticExportPolicy.MAX_BYTES)
    val parsed = JSONObject(json)
    val root = decode(parsed, 0) as? Map<*, *>
    @Suppress("UNCHECKED_CAST")
    if (root != null && DiagnosticExportPolicy.validate(root as Map<String, Any?>)) {
      // Re-encode the validated parse. Permissive JSON parsers may accept duplicate keys,
      // comments or trailing text, so writing the caller's original bytes is unsafe.
      parsed.toString().toByteArray(Charsets.UTF_8).takeIf { it.size <= DiagnosticExportPolicy.MAX_BYTES }
    } else null
  } catch (_: Throwable) { null }
  private fun decode(value: Any?, depth: Int): Any? {
    require(depth <= 5)
    return when (value) {
      is JSONObject -> {
        require(value.length() <= 40)
        value.keys().asSequence().associateWith { key -> require(key.length <= 40); decode(value.get(key), depth + 1) }
      }
      is JSONArray -> { require(value.length() <= DiagnosticExportPolicy.MAX_EVENTS); (0 until value.length()).map { decode(value.get(it), depth + 1) } }
      is String -> { require(value.length <= 128); value }
      JSONObject.NULL -> null
      else -> value
    }
  }
  companion object { private val nextCode = AtomicInteger(29000) }
}
