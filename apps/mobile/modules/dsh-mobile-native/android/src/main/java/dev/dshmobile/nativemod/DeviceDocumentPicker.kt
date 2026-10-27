package dev.dshmobile.nativemod

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.UserManager
import android.provider.DocumentsContract
import expo.modules.kotlin.Promise
import java.util.concurrent.atomic.AtomicInteger

/** User-paced picker. It returns actual identity only; approval and intent matching belong to policy UI. */
internal class DeviceDocumentPicker(private val context: Context) {
  private val main = Handler(Looper.getMainLooper())
  private data class Pending(val requestCode: Int, val caller: Map<String,Any?>?, val selection: String, val promise: Promise)
  private var pending: Pending? = null

  fun launch(activity: Activity, caller: Map<String,Any?>?, options: Map<String,Any?>, promise: Promise) {
    check(Looper.myLooper() == Looper.getMainLooper())
    if (pending != null) controlFail("device/control-busy", "document picker already open")
    if (caller != null) DeviceControlRuntime.get(context).guard.check(caller)
    val selection = options["selection"] as? String
    if (selection !in listOf("existing", "create")) controlFail("protocol/args-invalid", "document selection required")
    val types = (options["mimeTypes"] as? List<*>)?.map { it as? String ?: controlFail("protocol/args-invalid", "invalid MIME type") } ?: listOf("*/*")
    if(types.isEmpty() || types.size > 20 || types.any { it.length > 128 || !it.contains('/') }) controlFail("protocol/args-invalid", "invalid MIME filter")
    val code = nextCode.incrementAndGet()
    if(code > 28000) controlFail("device/control-busy", "restart the app before opening another picker")
    val intent = Intent(if(selection == "create") Intent.ACTION_CREATE_DOCUMENT else Intent.ACTION_OPEN_DOCUMENT)
      .addCategory(Intent.CATEGORY_OPENABLE).setType(if(types.size == 1) types[0] else "*/*")
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
    if(types.size > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
    (options["displayNameHint"] as? String)?.take(255)?.let { if(selection == "create") intent.putExtra(Intent.EXTRA_TITLE,it) }
    val entry = Pending(code, caller?.toMap(), selection!!, promise)
    pending = entry
    try { activity.startActivityForResult(intent,code) }
    catch(e: Throwable) { pending = null; throw e }
    main.postDelayed({ if(pending === entry) { pending = null; promise.resolve(null) } }, 15*60*1000L)
  }

  fun result(requestCode: Int, resultCode: Int, data: Intent?): Boolean {
    val entry = pending?.takeIf { it.requestCode == requestCode } ?: return false
    pending = null
    try {
      val runtime = DeviceControlRuntime.get(context)
      if(entry.caller != null) runtime.guard.check(entry.caller)
      if(resultCode != Activity.RESULT_OK || data?.data == null) { entry.promise.resolve(null); return true }
      val uri = data.data!!
      if(uri.scheme != "content" || uri.authority.isNullOrEmpty() || uri.authority!!.contains('@') || uri.fragment != null || uri.query != null || !DocumentsContract.isDocumentUri(context,uri))
        controlFail("device/selection-changed", "document provider identity cannot be verified")
      val flags = data.flags and (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
      val userManager = context.getSystemService(Context.USER_SERVICE) as UserManager
      val serial = userManager.getSerialNumberForUser(Process.myUserHandle())
      if(serial < 0) controlFail("device/profile-unsupported", "Android user identity unavailable")
      val record = context.contentResolver.query(uri,arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_FLAGS, DocumentsContract.Document.COLUMN_MIME_TYPE),null,null,null)?.use { c ->
        if(!c.moveToFirst() || c.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) controlFail("device/selection-changed", "a single document is required")
        val providerFlags = c.getInt(1)
        val actions = mutableListOf<String>()
        if(flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0) actions.add("read")
        if(flags and Intent.FLAG_GRANT_WRITE_URI_PERMISSION != 0) {
          if(providerFlags and DocumentsContract.Document.FLAG_SUPPORTS_WRITE != 0) { actions.add("modify"); if(entry.selection == "create") actions.add("create") }
          if(providerFlags and DocumentsContract.Document.FLAG_SUPPORTS_RENAME != 0) actions.add("rename")
          if(providerFlags and DocumentsContract.Document.FLAG_SUPPORTS_DELETE != 0) actions.add("delete")
          if(providerFlags and DocumentsContract.Document.FLAG_SUPPORTS_MOVE != 0) actions.add("move")
        }
        mapOf("uri" to uri.toString(), "flags" to flags, "provider" to uri.authority, "documentId" to DocumentsContract.getDocumentId(uri),
          "displayName" to c.getString(0), "mimeType" to c.getString(2), "userId" to "serial:$serial", "selection" to entry.selection, "systemActions" to actions)
      } ?: controlFail("device/selection-changed", "selected document unavailable")
      if(entry.caller == null) entry.promise.resolve(record)
      else runtime.guard.dispatch(entry.caller) { entry.promise.resolve(record) }
    } catch(e: Throwable) { entry.promise.reject((e as? DeviceControlException)?.code ?: "device/native-failed", if(e is DeviceControlException) e.message else "document selection failed", null) }
    return true
  }
  fun cancel() { val old = pending; pending = null; old?.promise?.reject("device/cancelled", "document selection stopped", null) }
  companion object { private val nextCode = AtomicInteger(18000) }
}
