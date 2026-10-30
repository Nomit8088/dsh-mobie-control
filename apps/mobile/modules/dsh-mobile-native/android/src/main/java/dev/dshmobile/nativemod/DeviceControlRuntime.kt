package dev.dshmobile.nativemod

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Process
import android.os.UserManager
import android.provider.DocumentsContract
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.ConcurrentHashMap

/** Shared by Expo, accessibility and native socket callbacks; no task state survives process restart. */
internal class DeviceControlRuntime private constructor(private val context: Context) {
  val guard = DeviceControlGuard()
  private val journal = DeviceOperationJournal(context)
  private val artifacts = ConcurrentHashMap<String, Artifact>()
  private val results = ConcurrentHashMap<String, Map<String, Any?>>()
  private val connections = ConcurrentHashMap<String, String>()
  private val taskSources = ConcurrentHashMap<String, String>()
  private val remoteTasks = ConcurrentHashMap.newKeySet<String>()
  private val socketBindings = DeviceControlConnections()
  private data class Artifact(val caller: Map<String, Any?>, val resourceId: String, val bytes: ByteArray, val expires: Long, val windowStamp: String)
  private val workspace: File get() = File(context.filesDir, "device-workspace").apply { mkdirs() }.canonicalFile

  fun install(value: Map<String, Any?>) {
    val taskId = value.controlString("taskId")
    val sourceId = value.controlString("sourceId")
    val install = {
      guard.install(value)
      taskSources[taskId] = sourceId
      if(value["sourceKind"] == "host") remoteTasks.add(taskId)
      (value["connectionId"] as? String)?.let { connections[taskId] = it }
      artifacts.entries.removeAll { it.value.caller["taskId"] == value["taskId"] && it.value.caller["generation"] != value["generation"] }
      Unit
    }
    if (value["sourceKind"] == "host") socketBindings.withAttachment(taskId, value.controlString("connectionId"), sourceId, install)
    else install()
  }
  fun stopTask(taskId: String) { guard.revokeTask(taskId); DeviceAccessibilityService.instance?.invalidateTask(taskId); CetusNotifications.get(context).cancel("control:$taskId"); connections.remove(taskId); artifacts.entries.removeAll { it.value.caller["taskId"] == taskId }; results.keys.removeAll { it.startsWith("$taskId\n") } }
  fun stopSource(source: String) { guard.revokeSource(source); taskSources.filterValues { it == source }.keys.toList().forEach(::stopTask) }
  fun invalidateTask(taskId: String) { guard.invalidateTask(taskId); DeviceAccessibilityService.instance?.invalidateTask(taskId); CetusNotifications.get(context).cancel("control:$taskId"); artifacts.entries.removeAll { it.value.caller["taskId"] == taskId }; results.keys.removeAll { it.startsWith("$taskId\n") } }
  fun setRemoteSocket(socketId: Int) { socketBindings.open(socketId) }
  fun bindRemoteConnection(socketId: Int, connectionId: String, sourceId: String) { socketBindings.bind(socketId, connectionId, sourceId) }
  fun stopRemote(socketId: Int) { socketBindings.close(socketId).forEach(::stopTask) }
  fun stopAll() { guard.clear(); taskSources.keys.toList().forEach(::stopTask); socketBindings.clear(); connections.clear(); artifacts.clear(); results.clear() }
  fun pause(value: Boolean) { guard.pause(value); if(value) stopAll() }

  @Suppress("UNCHECKED_CAST")
  fun resource(actual: Map<String, Any?>, id: String, action: String): Map<String, Any?> {
    val resources = actual["resources"] as? List<Map<String, Any?>> ?: controlFail("device/permission-revoked", "no resources granted")
    val resource = resources.singleOrNull { it["resourceId"] == id } ?: controlFail("device/permission-revoked", "resource not granted")
    if ((resource["actions"] as? List<*>)?.contains(action) != true) controlFail("device/permission-revoked", "resource action not granted")
    if (resource["kind"] == "app" && action == "act" && (resource["actions"] as? List<*>)?.contains("observe") != true)
      controlFail("device/permission-revoked", "UI act requires observe")
    return resource
  }

  fun capabilities(): Map<String, Any?> {
    val users = context.getSystemService(Context.USER_SERVICE) as UserManager
    val single = users.userProfiles.size == 1 && users.userProfiles.single() == Process.myUserHandle()
    val serial = users.getSerialNumberForUser(Process.myUserHandle())
    return mapOf("apiLevel" to android.os.Build.VERSION.SDK_INT, "accessibilityEnabled" to (DeviceAccessibilityService.instance != null),
      "screenshotSupported" to (android.os.Build.VERSION.SDK_INT >= 30), "windowScreenshotSupported" to (android.os.Build.VERSION.SDK_INT >= 34),
      "profileSupported" to (single && serial >= 0), "userId" to if (serial >= 0) "serial:$serial" else null,
      "workspacePath" to workspace.path, "submissionAdapters" to emptyList<String>(), "mediaProjectionRequired" to false)
  }

  fun listApps(): List<Map<String, Any?>> {
    val users = context.getSystemService(Context.USER_SERVICE) as UserManager
    val serial = users.getSerialNumberForUser(Process.myUserHandle())
    if (serial < 0) controlFail("device/profile-unsupported", "Android user identity unavailable")
    val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
    return context.packageManager.queryIntentActivities(intent, 0).mapNotNull { info ->
      val app = info.activityInfo.applicationInfo
      if (android.os.UserHandle.getUserHandleForUid(app.uid) != Process.myUserHandle() || app.packageName == context.packageName) null
      else mapOf("packageName" to app.packageName, "userId" to "serial:$serial", "displayName" to info.loadLabel(context.packageManager).toString())
    }.distinctBy { it["packageName"] }.sortedBy { it["displayName"].toString() }
  }

  fun storeArtifact(caller: Map<String, Any?>, resourceId: String, bytes: ByteArray, width: Int, height: Int): Map<String, Any?> {
    guard.check(caller, true); resource(guard.check(caller), resourceId, "observe")
    if(bytes.size > 2 * 1024 * 1024 || width.toLong() * height > 3_000_000) controlFail("device/too-large", "screenshot exceeds image budget")
    artifacts.entries.removeAll { it.value.expires <= System.currentTimeMillis() || it.value.caller["taskId"] == caller["taskId"] }
    val id = "image:" + UUID.randomUUID()
    artifacts[id] = Artifact(caller.toMap(), resourceId, bytes, System.currentTimeMillis() + 30_000,
      DeviceAccessibilityService.instance?.snapshotStamp() ?: controlFail("device/capture-unavailable", "service unavailable"))
    return mapOf("artifactId" to id, "mediaType" to "image/jpeg", "bytes" to bytes.size, "width" to width, "height" to height, "sha256" to hashBytes(bytes))
  }
  fun readArtifact(caller: Map<String, Any?>, id: String, offset: Int, maxBytes: Int): Map<String, Any?> = guard.dispatch(caller, true) {
    val value = artifacts[id] ?: controlFail("device/permission-expired", "image unavailable")
    if (value.caller["taskId"] != caller["taskId"] || value.caller["sourceId"] != caller["sourceId"] ||
      value.caller["generation"] != caller["generation"] || value.expires <= System.currentTimeMillis()) controlFail("device/permission-expired", "image expired")
    resource(guard.check(caller), value.resourceId, "observe")
    // Recheck current live window/lock before releasing each chunk, not only during capture.
    if (DeviceAccessibilityService.instance?.snapshotStamp() != value.windowStamp) controlFail("device/stale-observation", "image window changed")
    DeviceAccessibilityService.instance?.validateArtifact(this, caller, value.resourceId)
      ?: controlFail("device/capture-unavailable", "accessibility service unavailable")
    if (offset !in 0..value.bytes.size || maxBytes !in 1..65536) controlFail("protocol/args-invalid", "invalid image range")
    val end = minOf(value.bytes.size, offset + maxBytes)
    mapOf("artifactId" to id, "mediaType" to "image/jpeg", "data" to Base64.encodeToString(value.bytes.copyOfRange(offset, end), Base64.NO_WRAP), "offset" to offset,
      "bytes" to value.bytes.size, "length" to (end - offset), "totalBytes" to value.bytes.size, "eof" to (end == value.bytes.size), "sha256" to hashBytes(value.bytes))
  }
  fun operationGet(source: String, task: String, operation: String): Map<String, Any?>? = journal.get(source, task, operation)?.minus("requestHash")

  @Suppress("UNCHECKED_CAST")
  fun execute(request: Map<String, Any?>, complete: (Map<String, Any?>) -> Unit) {
    val supplied = request["context"] as? Map<String, Any?> ?: controlFail("protocol/args-invalid", "trusted context required")
    guard.check(supplied)
    val source = supplied.controlString("sourceId"); val task = supplied.controlString("taskId")
    val operationId = request.controlString("operationId"); val operation = request.controlString("operation")
    val input = request["input"] as? Map<String, Any?> ?: emptyMap()
    if (input.keys.any { it in setOf("path", "uri", "sourceId", "taskId", "leaseFence", "policyEpoch") }) controlFail("protocol/args-invalid", "resource references required")
    val existing = journal.accept(source, task, operationId, controlHash(mapOf("operation" to operation, "input" to input)))
    val key = "$task\n$operationId"
    if (existing != null) { guard.check(supplied); complete(results[key] ?: existing.minus("requestHash")); return }
    val dispatched = AtomicBoolean(false)
    val finished = AtomicBoolean(false)
    val beforeDispatch = { guard.dispatch(supplied) { journal.dispatched(source, task, operationId); dispatched.set(true) } }
    val finish: (Map<String, Any?>?, Throwable?) -> Unit = finish@ { result, error ->
      // Gesture callbacks, stop races and a later failure must not settle an operation twice.
      if (!finished.compareAndSet(false, true)) return@finish
      var failure = error
      try { guard.check(supplied, operation.startsWith("ui.")) } catch(e: Throwable) { failure = e }
      val effect = if (failure == null) "executed" else if (dispatched.get()) "unknown" else "not_started"
      val code = (failure as? DeviceControlException)?.code ?: if (failure != null) "device/native-failed" else null
      val verification = DeviceActionVerification.verification(result, failure != null)
      journal.settle(source, task, operationId, effect, code, verification)
      val response = mutableMapOf<String, Any?>("phase" to "settled", "effect" to effect, "verification" to verification)
      if (failure == null) response["result"] = result
      else response["error"] = mapOf("code" to code, "message" to if(failure is DeviceControlException) failure.message else "Android operation failed", "retryable" to false)
      if (failure == null) results[key] = response
      complete(response)
    }
    try {
      if (operation.startsWith("ui.")) {
        val service = DeviceAccessibilityService.instance ?: controlFail("device/capture-unavailable", "enable the accessibility service in Android settings")
        service.execute(this, supplied, operation, input, beforeDispatch, finish)
      } else {
        Thread({ try { finish(fileOperation(supplied, operation, input, beforeDispatch), null) } catch(e: Throwable) { finish(null,e) } }, "dsh-device-file").start()
      }
    } catch(e: Throwable) { finish(null,e) }
  }

  @Suppress("UNCHECKED_CAST")
  private fun target(resource: Map<String, Any?>): Uri {
    val locator = resource["locator"] as? Map<String, Any?> ?: controlFail("device/intent-not-resolved", "actual resource not selected")
    val value = locator["uri"] as? String
    if (value != null) {
      val selected = Uri.parse(value)
      if (selected.authority?.contains('@') == true) controlFail("device/profile-unsupported", "cross-user document URI unsupported")
      val uri = if (DocumentsContract.isTreeUri(selected) && !DocumentsContract.isDocumentUri(context, selected))
        DocumentsContract.buildDocumentUriUsingTree(selected, DocumentsContract.getTreeDocumentId(selected)) else selected
      if (uri.scheme != "content" || uri.authority.isNullOrBlank() || uri.fragment != null || uri.query != null || !DocumentsContract.isDocumentUri(context, uri))
        controlFail("device/permission-revoked", "document identity invalid")
      if (locator["provider"] != null && locator["provider"] != uri.authority || locator["documentId"] != null && locator["documentId"] != DocumentsContract.getDocumentId(uri))
        controlFail("device/permission-revoked", "document identity changed")
      return uri
    }
    val path = locator["path"] as? String ?: controlFail("device/intent-not-resolved", "resource location unavailable")
    val file = File(path).canonicalFile
    if (file != workspace && !file.path.startsWith(workspace.path + File.separator)) controlFail("device/permission-revoked", "file outside dedicated workspace")
    return Uri.fromFile(file)
  }
  private fun metadata(uri: Uri): Map<String, Any?> {
    if(uri.scheme == "file") { val file = File(uri.path!!); return mapOf("displayName" to file.name, "bytes" to file.length(), "directory" to file.isDirectory) }
    return context.contentResolver.query(uri, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_SIZE, DocumentsContract.Document.COLUMN_MIME_TYPE), null, null, null)?.use { c ->
      if(!c.moveToFirst()) controlFail("device/conflict", "document no longer exists")
      mapOf("displayName" to c.getString(0), "bytes" to if(c.isNull(1)) null else c.getLong(1), "directory" to (c.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR))
    } ?: controlFail("device/conflict", "document unavailable")
  }
  private fun openRead(uri: Uri): InputStream = if(uri.scheme == "file") File(uri.path!!).inputStream() else context.contentResolver.openInputStream(uri)
    ?: controlFail("device/conflict", "document not readable")
  private fun contents(uri: Uri, caller: Map<String, Any?>): ByteArray = openRead(uri).use { stream ->
    val out = ByteArrayOutputStream(); val buf = ByteArray(8192)
    while(true) { guard.check(caller); val count = stream.read(buf); if(count < 0) break
      if(count == 0) controlFail("device/native-failed", "document provider stalled")
      if(out.size() + count > 8 * 1024 * 1024) controlFail("device/too-large", "versioned document exceeds 8 MiB")
      out.write(buf,0,count) }
    out.toByteArray()
  }
  private fun fileOperation(caller: Map<String, Any?>, operation: String, input: Map<String, Any?>, beforeDispatch: () -> Unit): Map<String, Any?> {
    val action = when(operation) { "file.list", "file.search", "file.read" -> "read"; "file.create" -> "create"; "file.modify" -> "modify"; "file.rename" -> "rename"; "file.move" -> "move"; "file.delete" -> "delete"; else -> controlFail("protocol/args-invalid", "unsupported operation") }
    val resource = resource(guard.check(caller), input.controlString("resourceId"), action)
    if(resource["kind"] !in listOf("file", "directory")) controlFail("device/permission-revoked", "file resource required")
    val uri = target(resource)
    fun name(): String = (input["name"] as? String)?.takeIf { it.isNotBlank() && it.length <= 255 && it !in listOf(".","..") && !it.contains('/') && !it.contains('\\') && !it.contains('\u0000') }
      ?: controlFail("protocol/args-invalid", "single document name required")
    if(operation == "file.list" || operation == "file.search") {
      if(metadata(uri)["directory"] != true) controlFail("protocol/args-invalid", "directory required")
      val max = ((input["max"] as? Number)?.toInt() ?: 50).coerceIn(1,200)
      val query = (input["query"] as? String)?.take(1024)
      val entries = mutableListOf<DeviceListingEntry>()
      var scanned = 0
      if(uri.scheme == "file") File(uri.path!!).listFiles()?.forEach { child ->
        guard.check(caller)
        if(++scanned > 5000) controlFail("device/too-large", "directory exceeds 5000 entries")
        if(query == null || child.name.contains(query,true)) {
          val childPath = child.canonicalPath
          if(!childPath.startsWith(workspace.path + File.separator)) controlFail("device/permission-revoked", "directory contains outside-workspace link")
          val row = mapOf("name" to child.name, "kind" to if(child.isDirectory) "directory" else "file", "bytes" to child.length(), "locator" to mapOf("path" to childPath))
          entries.add(DeviceListingEntry(childPath, "${child.name}:${child.isDirectory}:${child.length()}",row))
        }
      } ?: controlFail("device/native-failed", "cannot enumerate directory") else {
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(uri, DocumentsContract.getDocumentId(uri))
        context.contentResolver.query(children, arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE),null,null,null)?.use { c ->
          while(c.moveToNext()) {
            guard.check(caller)
            if(++scanned > 5000) controlFail("device/too-large", "directory exceeds 5000 entries")
            val id = c.getString(0); val n = c.getString(1); val mime = c.getString(2); val size = if(c.isNull(3)) null else c.getLong(3)
            if(query == null || n.contains(query,true)) {
              val row = mapOf("name" to n, "kind" to if(mime == DocumentsContract.Document.MIME_TYPE_DIR) "directory" else "file", "bytes" to size,
                "locator" to mapOf("uri" to DocumentsContract.buildDocumentUriUsingTree(uri,id).toString(), "provider" to uri.authority, "documentId" to id))
              entries.add(DeviceListingEntry(id,"$n:$mime:$size",row))
            }
          }
        } ?: controlFail("device/native-failed", "provider could not list directory")
      }
      guard.check(caller)
      return DeviceControlPaging.page(entries,input["cursor"] as? String,max)
    }
    if(operation == "file.read") {
      val data = contents(uri,caller); val offset = ((input["offset"] as? Number)?.toInt() ?: 0)
      if(offset !in 0..data.size) controlFail("protocol/args-invalid", "invalid offset")
      val max = ((input["maxBytes"] as? Number)?.toInt() ?: 65536).coerceIn(1,180*1024)
      val end = minOf(data.size,offset+max)
      return mapOf("data" to Base64.encodeToString(data.copyOfRange(offset,end),Base64.NO_WRAP), "bytes" to data.size, "eof" to (end==data.size), "version" to hashBytes(data))
    }
    if(operation != "file.create") {
      val expected = input["expectedVersion"] as? String ?: controlFail("device/conflict", "expectedVersion required")
      if(hashBytes(contents(uri,caller)) != expected) controlFail("device/conflict", "document changed")
    }
    val data = if(operation == "file.create" || operation == "file.modify") {
      val encoded = input["dataBase64"] as? String ?: ""
      if(encoded.length > 2800000) controlFail("device/too-large", "file write exceeds 2 MiB")
      Base64.decode(encoded,Base64.NO_WRAP)
    } else null
    val destination = if(operation == "file.move") {
      val dest = resource(guard.check(caller), input.controlString("destinationResourceId"), "create")
      if(dest["kind"] != "directory") controlFail("protocol/args-invalid", "move destination must be a directory")
      target(dest).also { if(metadata(it)["directory"] != true) controlFail("protocol/args-invalid", "move destination is not a directory") }
    } else null
    if(operation == "file.create" && resource["kind"] == "file" && (metadata(uri)["bytes"] as? Number)?.toLong() != 0L)
      controlFail("device/conflict", "selected created document is no longer empty")
    val requestedName = if(operation in listOf("file.rename") || operation == "file.create" && resource["kind"] == "directory") name() else null
    return guard.dispatch(caller) {
      // Provider IO is not atomic CAS: hash checked immediately before dispatch, report guarantee explicitly.
      when(operation) {
        "file.create" -> {
          if(resource["kind"] == "file") {
            beforeDispatch(); write(uri,data!!)
            mapOf("bytes" to data.size, "locator" to locator(uri), "version" to hashBytes(data), "atomic" to false)
          } else {
          if(metadata(uri)["directory"] != true) controlFail("protocol/args-invalid", "create requires directory")
          val n = requestedName!!
          beforeDispatch()
          val created = if(uri.scheme == "file") {
            val file = File(File(uri.path!!),n).canonicalFile
            if(file.parentFile != File(uri.path!!).canonicalFile || !file.createNewFile()) controlFail("device/conflict", "target already exists")
            Uri.fromFile(file)
          } else DocumentsContract.createDocument(context.contentResolver,uri,(input["mimeType"] as? String) ?: "application/octet-stream",n)
            ?: controlFail("device/native-failed", "provider refused create")
          if(metadata(created)["displayName"] != n) controlFail("device/selection-changed", "provider created a different document; partial creation")
          write(created,data!!); mapOf("bytes" to data.size, "locator" to locator(created), "version" to hashBytes(data), "atomic" to false)
          }
        }
        "file.modify" -> { beforeDispatch(); write(uri,data!!); mapOf("bytes" to data.size,"version" to hashBytes(data),"atomic" to false) }
        "file.delete" -> { beforeDispatch(); val ok = if(uri.scheme == "file") File(uri.path!!).delete() else DocumentsContract.deleteDocument(context.contentResolver,uri)
          if(!ok) controlFail("device/result-unknown", "delete result unconfirmed"); mapOf("deleted" to true) }
        "file.rename" -> {
          val n = requestedName!!
          val result = if(uri.scheme == "file") { val file = File(uri.path!!); val dest = File(file.parentFile,n)
            if(dest.exists()) controlFail("device/conflict", "rename destination exists")
            beforeDispatch(); if(!file.renameTo(dest)) controlFail("device/result-unknown", "rename result unconfirmed"); Uri.fromFile(dest)
          } else { beforeDispatch(); DocumentsContract.renameDocument(context.contentResolver,uri,n) ?: controlFail("device/result-unknown", "rename result unconfirmed") }
          mapOf("locator" to locator(result))
        }
        "file.move" -> {
          val dest = destination!!
          if(uri.scheme == "file" && dest.scheme == "file") {
            val file = File(uri.path!!); val moved = File(File(dest.path!!),file.name).canonicalFile
            if(moved.parentFile != File(dest.path!!).canonicalFile || moved.exists()) controlFail("device/conflict", "move destination exists or is outside directory")
            beforeDispatch(); if(!file.renameTo(moved)) controlFail("device/result-unknown", "filesystem move result unconfirmed")
            mapOf("locator" to locator(Uri.fromFile(moved)), "atomic" to false)
          } else {
            if(uri.scheme != "content" || dest.scheme != "content" || uri.authority != dest.authority)
              controlFail("device/provider-unsupported", "cross-provider moves require explicit copy and source authorization")
            val actual = guard.check(caller)
            @Suppress("UNCHECKED_CAST")
            val parent = (actual["resources"] as? List<Map<String,Any?>>)?.singleOrNull { it["resourceId"] == resource["parentResourceId"] }
              ?: controlFail("device/provider-unsupported", "verified source parent required for provider move")
            val parentUri = target(parent)
            if(parentUri.authority != uri.authority || !DocumentsContract.isChildDocument(context.contentResolver,parentUri,uri))
              controlFail("device/permission-revoked", "provider cannot verify source parent")
            if(childExists(dest, metadata(uri)["displayName"] as String)) controlFail("device/conflict", "move destination already exists")
            beforeDispatch()
            val moved = DocumentsContract.moveDocument(context.contentResolver,uri,parentUri,dest)
              ?: controlFail("device/result-unknown", "provider move result unconfirmed")
            if(moved.authority != dest.authority || !DocumentsContract.isChildDocument(context.contentResolver,dest,moved))
              controlFail("device/result-unknown", "provider returned unverifiable moved identity")
            mapOf("locator" to locator(moved), "atomic" to false)
          }
        }
        else -> controlFail("protocol/args-invalid", "unsupported file action")
      }
    }
  }
  private fun childExists(parent: Uri, name: String): Boolean {
    val children = DocumentsContract.buildChildDocumentsUriUsingTree(parent, DocumentsContract.getDocumentId(parent))
    return context.contentResolver.query(children, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { cursor ->
      var found = false
      while (cursor.moveToNext()) if (cursor.getString(0) == name) { found = true; break }
      found
    } ?: controlFail("device/provider-unsupported", "provider cannot verify destination entries")
  }
  private fun write(uri: Uri, data: ByteArray) {
    val out = if(uri.scheme == "file") File(uri.path!!).outputStream() else context.contentResolver.openOutputStream(uri,"wt")
      ?: controlFail("device/native-failed", "document not writable")
    out.use { it.write(data); it.flush() }
  }
  fun locator(uri: Uri): Map<String, Any?> = if(uri.scheme == "file") mapOf("path" to uri.path) else mapOf("uri" to uri.toString(),"provider" to uri.authority,"documentId" to DocumentsContract.getDocumentId(uri))
  companion object {
    @Volatile private var singleton: DeviceControlRuntime? = null
    @Synchronized fun get(context: Context): DeviceControlRuntime = singleton ?: DeviceControlRuntime(context.applicationContext).also { singleton = it }
    fun existing(): DeviceControlRuntime? = singleton
    /** Called only after this module's transport is disposed. Old callbacks retain the old instance. */
    @Synchronized fun release(expected: DeviceControlRuntime) {
      expected.guard.pause(true)
      expected.stopAll()
      expected.socketBindings.release()
      expected.taskSources.clear(); expected.remoteTasks.clear()
      if (singleton === expected) singleton = null
    }
    fun hashBytes(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
  }
}
