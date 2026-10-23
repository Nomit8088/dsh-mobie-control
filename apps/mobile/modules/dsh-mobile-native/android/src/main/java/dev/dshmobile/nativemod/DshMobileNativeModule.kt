/**
 * Expo module "DshMobileNative".
 *
 * Bridges the two Android-native capabilities required by P2 to JS as plain async functions;
 * apps/mobile/src/native adapts them to the read-only contracts:
 *  - `contracts/transport.ts` (pinned TLS/WSS; docs/protocol.md §2.1, §2.4, §2.5)
 *  - `contracts/crypto.ts` (Ed25519 device identity/signing; docs/protocol.md §3.1, §3.3.4,
 *    docs/security.md §5.1, §11)
 *
 * Functions are promise-based so native failures keep a stable `code` on the JS error
 * (`ERR_TLS_PIN_MISMATCH`, `ERR_IDENTITY_NOT_INITIALIZED`, ...); see README for the table.
 * WebSocket events are delivered through the declared `onSocketEvent` Expo event.
 */
package dev.dshmobile.nativemod

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class DshMobileNativeModule : Module() {
  private val transport: PinnedTransport by lazy {
    PinnedTransport(PinnedClientCache()) { event ->
      sendEvent("onSocketEvent", event)
    }
  }

  private val identityStore: DeviceIdentityStore by lazy {
    DeviceIdentityStore(appContext.applicationContext)
  }

  private val updateListenerOwner = Any()
  private val updater: ApkUpdater by lazy {
    ApkUpdater.get(appContext.applicationContext)
  }

  override fun definition() = ModuleDefinition {
    Name("DshMobileNative")

    Events("onSocketEvent", "onUpdateDownloadEvent")

    OnCreate {
      updater.addListener(updateListenerOwner) { snapshot ->
        sendEvent("onUpdateDownloadEvent", snapshot)
      }
    }

    OnDestroy {
      updater.removeListener(updateListenerOwner)
      // Download service and its own pinned client survive JS/module recreation.
      transport.dispose()
    }

    // ------------------------------------------------------------------------------------
    // Pinned transport (contracts/transport.ts)
    // ------------------------------------------------------------------------------------

    AsyncFunction("request") { url: String, expectedSpkiB64: String, method: String, headers: Map<String, String>, body: String?, promise: Promise ->
      try {
        promise.resolve(transport.request(url, expectedSpkiB64, method, headers, body))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("openSocket") { url: String, expectedSpkiB64: String, socketId: Int, promise: Promise ->
      try {
        transport.openSocket(url, expectedSpkiB64, socketId)
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("sendSocket") { socketId: Int, text: String, promise: Promise ->
      try {
        transport.sendSocket(socketId, text)
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("closeSocket") { socketId: Int, code: Int, reason: String, promise: Promise ->
      try {
        transport.closeSocket(socketId, code, reason)
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    // ------------------------------------------------------------------------------------
    // Device identity (contracts/crypto.ts)
    // ------------------------------------------------------------------------------------

    AsyncFunction("ensureIdentity") { promise: Promise ->
      try {
        promise.resolve(identityStore.ensureIdentity().toNativeMap())
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("getIdentity") { promise: Promise ->
      try {
        promise.resolve(identityStore.getIdentity()?.toNativeMap())
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("deleteIdentity") { promise: Promise ->
      try {
        identityStore.deleteIdentity()
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("signText") { context: String, promise: Promise ->
      try {
        promise.resolve(identityStore.signText(context))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("verifyText") { publicKeyB64url: String, context: String, signatureB64url: String, promise: Promise ->
      try {
        promise.resolve(identityStore.verifyText(publicKeyB64url, context, signatureB64url))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("randomBytes") { length: Int, promise: Promise ->
      try {
        promise.resolve(Base64Url.encode(identityStore.randomBytes(length)))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    // ------------------------------------------------------------------------------------
    // App build info + APK update (contracts/update.ts, docs/protocol.md §15)
    // ------------------------------------------------------------------------------------

    /**
     * The installed build's identity. `versionCode` is what the update decision
     * compares against the signed manifest; `versionName` is display only.
     */
    AsyncFunction("getAppBuildInfo") { promise: Promise ->
      try {
        val context = appContext.reactContext ?: appContext.applicationContext
        val info = context.packageManager.getPackageInfo(context.packageName, 0)
        @Suppress("DEPRECATION")
        val versionCode = if (android.os.Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
        promise.resolve(
          mapOf(
            "packageName" to context.packageName,
            "versionCode" to versionCode,
            "versionName" to (info.versionName ?: ""),
          ),
        )
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /**
     * Stream the APK at [url] (pinned to [expectedSpkiB64]) into app cache and verify
     * its SHA-256/size against the signed manifest before returning the path.
     */
    AsyncFunction("downloadUpdateApk") {
      url: String,
      expectedSpkiB64: String,
      expectedSha256: String,
      expectedSizeBytes: Double,
      fileName: String,
      promise: Promise ->
      try {
        val spec = UpdateDownloadRequest.create(url, expectedSpkiB64, expectedSha256, expectedSizeBytes, fileName)
        updater.download(spec, updateListenerOwner) { result, error ->
          if (error != null) promise.rejectNative(error) else promise.resolve(result)
        }
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("getUpdateDownloadState") { promise: Promise ->
      try {
        promise.resolve(updater.getState())
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Explicit JS action only; rereads and hashes the cached APK before opening Android UI. */
    AsyncFunction("installUpdateApk") { path: String, promise: Promise ->
      try {
        val activity = appContext.currentActivity
          ?: throw PinnedTransportException("ERR_UPDATE_FOREGROUND_REQUIRED", "return to the app before installing")
        updater.install(path, activity) { error ->
          if (error != null) promise.rejectNative(error) else promise.resolve(null)
        }
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Clears cached downloads while protecting any active transfer or installation check. */
    AsyncFunction("clearUpdateFiles") { promise: Promise ->
      try {
        updater.clear()
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    // ------------------------------------------------------------------------------------
    // Device tool kernel, D1 read-only set (docs/protocol.md §5.12; src/device/executor.ts)
    //
    // Scope rules enforced here (the bridge's scope string is advisory):
    //  - fs.* touches ONLY the app's own external files dir (no storage
    //    permission needed). SAF roots arrive with D2 and extend fsRoots().
    //  - media.search reads MediaStore and requires READ_MEDIA_IMAGES/VIDEO
    //    (or READ_EXTERNAL_STORAGE below API 33).
    //  - calendar.read requires READ_CALENDAR.
    // ------------------------------------------------------------------------------------

    /** Canonical app-owned root every fs.* call must stay inside. */
    private fun deviceFsRoot(): String {
      val context = appContext.reactContext ?: appContext.applicationContext
      val dir = context.getExternalFilesDir(null) ?: context.filesDir
      return dir.absolutePath
    }

    private fun hasPermission(name: String): Boolean {
      val context = appContext.reactContext ?: appContext.applicationContext
      return context.checkSelfPermission(name) == android.content.pm.PackageManager.PERMISSION_GRANTED
    }

    AsyncFunction("devicePermissionStates") { promise: Promise ->
      try {
        val sdk = android.os.Build.VERSION.SDK_INT
        val mediaGranted = if (sdk >= 33) {
          hasPermission(android.Manifest.permission.READ_MEDIA_IMAGES) ||
            hasPermission(android.Manifest.permission.READ_MEDIA_VIDEO)
        } else {
          hasPermission(android.Manifest.permission.READ_EXTERNAL_STORAGE)
        }
        val calendarGranted = hasPermission(android.Manifest.permission.READ_CALENDAR)
        promise.resolve(
          listOf(
            mapOf("id" to "fs.list", "v" to 1, "state" to "granted", "granted" to listOf(deviceFsRoot())),
            mapOf("id" to "fs.read", "v" to 1, "state" to "granted", "granted" to listOf(deviceFsRoot())),
            mapOf("id" to "media.search", "v" to 1, "state" to if (mediaGranted) "granted" else "denied"),
            mapOf("id" to "calendar.read", "v" to 1, "state" to if (calendarGranted) "granted" else "denied"),
          )
        )
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Runtime permission request for one android permission (media/calendar grant flow). */
    AsyncFunction("ensureDevicePermission") { permission: String, promise: Promise ->
      try {
        val activity = appContext.currentActivity
          ?: throw IllegalArgumentException("return to the app before granting permissions")
        if (hasPermission(permission)) {
          promise.resolve(true)
          return@AsyncFunction
        }
        androidx.core.app.ActivityCompat.requestPermissions(
          activity, arrayOf(permission), 4711
        )
        // The system dialog is async; JS re-reads devicePermissionStates on resume.
        promise.resolve(false)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("deviceFsList") { root: String, max: Double, promise: Promise ->
      try {
        val base = java.io.File(deviceFsRoot())
        val target = java.io.File(root)
        if (target != base && !target.canonicalPath.startsWith(base.canonicalPath + "/")) {
          throw IllegalArgumentException("root outside the app's allowed roots")
        }
        if (!target.exists() || !target.isDirectory) {
          throw IllegalArgumentException("root is not a directory")
        }
        val entries = target.listFiles()
          ?.sortedBy { it.name }
          ?.take(max.toInt().coerceAtMost(200))
          ?.map { file ->
            mapOf(
              "name" to file.name,
              "kind" to if (file.isDirectory) "directory" else "file",
              *(if (file.isFile) arrayOf("bytes" to file.length()) else emptyArray<Pair<String, Any>>()),
            )
          }
          ?: emptyList<Map<String, Any?>>()
        promise.resolve(entries)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Window read: at most `maxBytes` raw bytes, returned as standard base64. */
    AsyncFunction("deviceFsRead") { path: String, offset: Double, maxBytes: Double, promise: Promise ->
      try {
        val base = java.io.File(deviceFsRoot())
        val file = java.io.File(path)
        if (!file.canonicalPath.startsWith(base.canonicalPath + "/") && file != base) {
          throw IllegalArgumentException("path outside the app's allowed roots")
        }
        if (!file.exists() || !file.isFile) throw IllegalArgumentException("not a regular file")
        val size = file.length()
        val start = offset.toLong().coerceIn(0, size)
        val length = maxBytes.toLong().coerceAtMost(180 * 1024).coerceAtMost(size - start)
        java.io.RandomAccessFile(file, "r").use { raf ->
          raf.seek(start)
          val buffer = ByteArray(length.toInt())
          raf.readFully(buffer)
          val encoded = android.util.Base64.encodeToString(buffer, android.util.Base64.NO_WRAP)
          promise.resolve(
            mapOf(
              "data" to encoded,
              "bytes" to size,
              "eof" to (start + length >= size),
            )
          )
        }
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Most recent media items (MediaStore). Metadata only — never bytes. */
    AsyncFunction("deviceMediaRecent") { limit: Double, days: Double?, promise: Promise ->
      try {
        val context = appContext.reactContext ?: appContext.applicationContext
        val now = System.currentTimeMillis()
        val since = if (days != null) now - (days.toLong() * 86_400_000L) else 0L
        val projection = arrayOf(
          android.provider.MediaStore.Images.Media._ID,
          android.provider.MediaStore.Images.Media.DISPLAY_NAME,
          android.provider.MediaStore.Images.Media.DATE_ADDED,
          android.provider.MediaStore.Images.Media.WIDTH,
          android.provider.MediaStore.Images.Media.HEIGHT,
          android.provider.MediaStore.Images.Media.MIME_TYPE,
          android.provider.MediaStore.Images.Media.SIZE,
        )
        val selection = if (since > 0) "${android.provider.MediaStore.Images.Media.DATE_ADDED} >= ?" else null
        val selectionArgs = if (since > 0) arrayOf((since / 1000).toString()) else null
        val items = mutableListOf<Map<String, Any?>>()
        context.contentResolver.query(
          android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
          projection, selection, selectionArgs,
          "${android.provider.MediaStore.Images.Media.DATE_ADDED} DESC",
        )?.use { cursor ->
          val count = limit.toInt().coerceAtMost(100)
          while (cursor.moveToNext() && items.size < count) {
            items.add(
              mapOf(
                "id" to cursor.getLong(0),
                "name" to cursor.getString(1),
                "dateAddedMs" to (cursor.getLong(2) * 1000L),
                "width" to cursor.getInt(3),
                "height" to cursor.getInt(4),
                "mime" to cursor.getString(5),
                "bytes" to cursor.getLong(6),
              )
            )
          }
        }
        promise.resolve(items)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Upcoming calendar events (CalendarContract.Instances). */
    AsyncFunction("deviceCalendarUpcoming") { days: Double, max: Double, promise: Promise ->
      try {
        if (!hasPermission(android.Manifest.permission.READ_CALENDAR)) {
          throw SecurityException("READ_CALENDAR not granted")
        }
        val context = appContext.reactContext ?: appContext.applicationContext
        val now = System.currentTimeMillis()
        val until = now + (days.toLong().coerceIn(1, 31) * 86_400_000L)
        val builder = android.provider.CalendarContract.Instances.CONTENT_URI.buildUpon()
        android.content.ContentUris.appendId(builder, now)
        android.content.ContentUris.appendId(builder, until)
        val projection = arrayOf(
          android.provider.CalendarContract.Instances.TITLE,
          android.provider.CalendarContract.Instances.BEGIN,
          android.provider.CalendarContract.Instances.END,
          android.provider.CalendarContract.Instances.ALL_DAY,
          android.provider.CalendarContract.Instances.CALENDAR_DISPLAY_NAME,
        )
        val events = mutableListOf<Map<String, Any?>>()
        context.contentResolver.query(builder.build(), projection, null, null, "${android.provider.CalendarContract.Instances.BEGIN} ASC")
          ?.use { cursor ->
            while (cursor.moveToNext() && events.size < max.toInt().coerceAtMost(100)) {
              events.add(
                mapOf(
                  "title" to cursor.getString(0),
                  "beginMs" to cursor.getLong(1),
                  "endMs" to cursor.getLong(2),
                  "allDay" to (cursor.getInt(3) == 1),
                  "calendar" to cursor.getString(4),
                )
              )
            }
          }
        promise.resolve(events)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Write bytes (standard base64) into one app-dir file. D2 write path for path-backed roots. */
    AsyncFunction("deviceFsWrite") { path: String, dataBase64: String, append: Boolean, promise: Promise ->
      try {
        val base = java.io.File(deviceFsRoot())
        val file = java.io.File(path)
        if (!file.canonicalPath.startsWith(base.canonicalPath + "/") && file != base) {
          throw IllegalArgumentException("path outside the app's allowed roots")
        }
        file.parentFile?.mkdirs()
        val bytes = android.util.Base64.decode(dataBase64, android.util.Base64.NO_WRAP)
        java.io.FileOutputStream(file, append).use { out ->
          out.write(bytes)
          out.flush()
        }
        promise.resolve(mapOf("bytes" to bytes.size.toLong()))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /**
     * SAF tree picker (D2 授权 UI): launches ACTION_OPEN_DOCUMENT_TREE and returns
     * the picked tree URI, or null when the user cancelled. The persist step
     * (safPersistTree) is separate so the caller decides read-only vs writable.
     */
    AsyncFunction("safPickTree") { promise: Promise ->
      try {
        val activity = appContext.currentActivity
          ?: throw IllegalArgumentException("return to the app before picking a folder")
        val intent = android.content.Intent(android.content.Intent.ACTION_OPEN_DOCUMENT_TREE)
        intent.addFlags(
          android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION or
            android.content.Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
            android.content.Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
        )
        val pending = java.util.concurrent.CompletableFuture<String?>()
        val listener = object : expo.modules.core.ActivityResultListener {
          override fun onActivityResult(requestCode: Int, resultCode: Int, data: android.content.Intent?): Boolean {
            if (requestCode != 4712) return false
            val uri = data?.data
            if (resultCode != android.app.Activity.RESULT_OK || uri == null) {
              pending.complete(null)
            } else {
              pending.complete(uri.toString())
            }
            return true
          }
        }
        appContext.registerForActivityResult(listener)
        activity.startActivityForResult(intent, 4712)
        Thread {
          // The picker is user-paced; resolve off the JS thread and hop back.
          val uri = try { pending.get(15, java.util.concurrent.TimeUnit.MINUTES) } catch (_: Exception) { null }
          android.os.Handler(android.os.Looper.getMainLooper()).post {
            appContext.unregisterForActivityResult(listener)
            promise.resolve(uri)
          }
        }.start()
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /**
     * Persist a picked tree grant. `writable=false` deliberately persists ONLY
     * the READ flag — read/write separation is clipped here (android doc §1.2):
     * DocumentsUI usually offers both; an ro root must never keep the WRITE bit.
     */
    AsyncFunction("safPersistTree") { treeUri: String, writable: Boolean, promise: Promise ->
      try {
        val context = appContext.reactContext ?: appContext.applicationContext
        val uri = android.net.Uri.parse(treeUri)
        val flags = android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION or
          (if (writable) android.content.Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0)
        context.contentResolver.takePersistableUriPermission(uri, flags)
        promise.resolve(true)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Drop one persisted tree grant (revoke flow). */
    AsyncFunction("safReleaseTree") { treeUri: String, promise: Promise ->
      try {
        val context = appContext.reactContext ?: appContext.applicationContext
        val uri = android.net.Uri.parse(treeUri)
        for (permission in context.contentResolver.persistedUriPermissions) {
          if (permission.uri == uri) {
            context.contentResolver.releasePersistableUriPermission(uri, permission.persistedFlags)
          }
        }
        promise.resolve(true)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** List the direct children of a SAF tree root (DocumentsContract query). */
    AsyncFunction("safListTree") { treeUri: String, promise: Promise ->
      try {
        val context = appContext.reactContext ?: appContext.applicationContext
        val tree = android.net.Uri.parse(treeUri)
        val rootDocId = android.provider.DocumentsContract.getTreeDocumentId(tree)
        val childrenUri = android.provider.DocumentsContract.buildChildDocumentsUriUsingTree(tree, rootDocId)
        val projection = arrayOf(
          android.provider.DocumentsContract.Document.COLUMN_DOCUMENT_ID,
          android.provider.DocumentsContract.Document.COLUMN_DISPLAY_NAME,
          android.provider.DocumentsContract.Document.COLUMN_MIME_TYPE,
          android.provider.DocumentsContract.Document.COLUMN_SIZE,
        )
        val entries = mutableListOf<Map<String, Any?>>()
        context.contentResolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
          while (cursor.moveToNext() && entries.size < 200) {
            val mime = cursor.getString(2)
            entries.add(
              mapOf(
                "documentUri" to android.provider.DocumentsContract.buildDocumentUriUsingTree(tree, cursor.getString(0)).toString(),
                "name" to cursor.getString(1),
                "kind" to when {
                  mime == android.provider.DocumentsContract.Document.MIME_TYPE_DIR -> "directory"
                  else -> "file"
                },
                "bytes" to cursor.getLong(3),
              )
            )
          }
        }
        promise.resolve(entries)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Read one SAF document (window ≤180 KiB, standard base64 out). */
    AsyncFunction("safReadDocument") { documentUri: String, offset: Double, maxBytes: Double, promise: Promise ->
      try {
        val context = appContext.reactContext ?: appContext.applicationContext
        val uri = android.net.Uri.parse(documentUri)
        val length = maxBytes.toLong().coerceAtMost(180 * 1024)
        context.contentResolver.openAssetFileDescriptor(uri, "r")?.use { pfd ->
          java.io.FileInputStream(pfd.fileDescriptor).use { input ->
            val start = offset.toLong().coerceAtLeast(0)
            val skipped = input.skip(start)
            if (skipped < start) {
              promise.resolve(mapOf("data" to "", "bytes" to pfd.length, "eof" to true))
              return@AsyncFunction
            }
            val buffer = ByteArray(length.toInt())
            val read = input.read(buffer)
            val out = if (read <= 0) ByteArray(0) else buffer.copyOf(read)
            promise.resolve(
              mapOf(
                "data" to android.util.Base64.encodeToString(out, android.util.Base64.NO_WRAP),
                "bytes" to pfd.length,
                "eof" to (start + out.size >= pfd.length),
              )
            )
          }
        } ?: throw IllegalArgumentException("document not readable")
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Write one SAF document ("wt" overwrite / "wa" append). */
    AsyncFunction("safWriteDocument") { documentUri: String, dataBase64: String, append: Boolean, promise: Promise ->
      try {
        val context = appContext.reactContext ?: appContext.applicationContext
        val uri = android.net.Uri.parse(documentUri)
        val bytes = android.util.Base64.decode(dataBase64, android.util.Base64.NO_WRAP)
        context.contentResolver.openOutputStream(uri, if (append) "wa" else "wt")?.use { out ->
          out.write(bytes)
          out.flush()
        } ?: throw IllegalArgumentException("document not writable")
        promise.resolve(mapOf("bytes" to bytes.size.toLong()))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    // ------------------------------------------------------------------------------------
    // T0 deterministic skills (D3, src/agent/skills.ts): zero-permission Intents.
    // Every action ENDS at a system UI (calendar editor / sms composer / viewer);
    // the app never completes the effect on its own — the user does.
    // ------------------------------------------------------------------------------------

    /** ACTION_INSERT calendar draft — no permission, user saves. */
    AsyncFunction("openCalendarDraft") { title: String, beginMs: Double?, endMs: Double?, note: String?, promise: Promise ->
      try {
        val activity = appContext.currentActivity
          ?: throw IllegalArgumentException("return to the app first")
        val intent = android.content.Intent(android.content.Intent.ACTION_INSERT)
          .setData(android.provider.CalendarContract.Events.CONTENT_URI)
          .putExtra(android.provider.CalendarContract.Events.TITLE, title)
        if (beginMs != null) {
          intent.putExtra(android.provider.CalendarContract.EXTRA_EVENT_BEGIN_TIME, beginMs.toLong())
        }
        if (endMs != null) {
          intent.putExtra(android.provider.CalendarContract.EXTRA_EVENT_END_TIME, endMs.toLong())
        }
        if (note != null) intent.putExtra(android.provider.CalendarContract.Events.DESCRIPTION, note)
        intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        activity.startActivity(intent)
        promise.resolve(true)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** ACTION_SENDTO smsto: draft — no permission, user sends. */
    AsyncFunction("openSmsDraft") { phoneNumber: String, body: String, promise: Promise ->
      try {
        val activity = appContext.currentActivity
          ?: throw IllegalArgumentException("return to the app first")
        val intent = android.content.Intent(android.content.Intent.ACTION_SENDTO)
          .setData(android.net.Uri.parse("smsto:" + phoneNumber))
          .putExtra("sms_body", body)
        intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        activity.startActivity(intent)
        promise.resolve(true)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Deep link / web open — leaves the app; T0 confirm gate applies. */
    AsyncFunction("openDeepLink") { url: String, promise: Promise ->
      try {
        val activity = appContext.currentActivity
          ?: throw IllegalArgumentException("return to the app first")
        val intent = android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url))
        intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        activity.startActivity(intent)
        promise.resolve(true)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }
  }
}

private fun DeviceIdentity.toNativeMap(): Map<String, Any?> = mapOf(
  "deviceId" to deviceId,
  "publicKeyB64url" to publicKeyB64url,
  "storageMode" to storageMode
)

/**
 * Maps native failures to stable JS error codes while never leaking key material.
 * For `ERR_TLS_PIN_MISMATCH` the message is the observed SPKI pin so the JS adapter can raise
 * `TlsPinMismatchError(expected, actual)` as required by contracts/transport.ts.
 */
private fun Promise.rejectNative(error: Throwable) {
  when (error) {
    is UpdateIntegrityException -> reject(error.code, error.message, error)
    is PinnedTransportException -> reject(
      error.code,
      error.actualSpkiB64 ?: error.message,
      error.cause
    )
    is IdentityNotInitializedException -> reject(
      "ERR_IDENTITY_NOT_INITIALIZED",
      error.message,
      null
    )
    is IdentityStorageException -> reject(
      "ERR_IDENTITY_STORAGE",
      error.message,
      error.cause
    )
    is IllegalArgumentException -> reject(
      "ERR_INVALID_ARGUMENT",
      error.message,
      null
    )
    else -> reject(
      "ERR_NATIVE",
      error.message ?: error.javaClass.simpleName,
      error
    )
  }
}
