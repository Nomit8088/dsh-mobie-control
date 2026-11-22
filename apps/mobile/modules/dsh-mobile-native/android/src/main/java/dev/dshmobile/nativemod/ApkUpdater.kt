package dev.dshmobile.nativemod

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.AtomicFile
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException

/** Application-scoped owner. Expo module destruction only removes that runtime's listeners. */
internal class ApkUpdater private constructor(private val context: Context) {
  private val lock = Any()
  private val main = Handler(Looper.getMainLooper())
  private val installExecutor = Executors.newSingleThreadExecutor()
  // Lives with the download service and carries no platform account state.
  private val client by lazy { createPlatformHttpsClient() }
  private val stateFile = AtomicFile(File(context.noBackupFilesDir, "dsh-update-download.json"))
  private val listeners = mutableMapOf<Any, (Map<String, Any?>) -> Unit>()
  private data class Waiter(val owner: Any, val taskId: String, val completion: (Map<String, Any?>?, Throwable?) -> Unit)
  private val waiters = mutableListOf<Waiter>()
  private val history = ArrayDeque<Map<String, Any?>>()
  private val installing = mutableSetOf<String>()
  private var snapshot: Map<String, Any?>? = load()
  private var serviceRequested = false
  private var workerTaskId: String? = null

  companion object {
    @Volatile private var instance: ApkUpdater? = null
    fun get(context: Context): ApkUpdater = instance ?: synchronized(this) {
      instance ?: ApkUpdater(context.applicationContext).also { instance = it }
    }
    private fun active(state: Map<String, Any?>?) = state?.get("status") in listOf("downloading", "verifying")
    private fun number(state: Map<String, Any?>, key: String) = (state[key] as? Number)?.toLong() ?: 0L
    private fun request(state: Map<String, Any?>) = UpdateDownloadRequest.create(
      state["origin"] as String, state["fileUrl"] as String, state["expectedSha256"] as String,
      number(state, "expectedSizeBytes").toDouble(),
    )
    private fun jsonMap(json: JSONObject): Map<String, Any?> = json.keys().asSequence().associateWith { key ->
      json.get(key).let { if (it == JSONObject.NULL) null else it }
    }
  }

  fun addListener(owner: Any, listener: (Map<String, Any?>) -> Unit) = synchronized(lock) {
    listeners[owner] = listener
  }

  fun removeListener(owner: Any) = synchronized(lock) {
    listeners.remove(owner)
    // Do not retain promises/modules belonging to a destroyed JS runtime.
    waiters.removeAll { it.owner === owner }
  }

  fun requestManifest(origin: PlatformOrigin): Map<String, Any> {
    val request = Request.Builder().url(origin.origin + UpdateDownloadRequest.MANIFEST_PATH)
      .header("Accept", "application/json").get().build()
    val call = client.newCall(request)
    call.timeout().timeout(PlatformTransportPolicy.DEFAULT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
    return try {
      call.execute().use { response ->
        if (PlatformTransportPolicy.isRedirect(response.code)) {
          throw PlatformApiException(PlatformApiException.REDIRECT, "Gateway update manifest must not redirect")
        }
        mapOf("status" to response.code, "body" to if (response.code == 200) readCapped(response) else "")
      }
    } catch (error: IOException) {
      throw PlatformTransportPolicy.classifyFailure(error)
    }
  }

  fun getState(origin: String): Map<String, Any?>? {
    val state = synchronized(lock) { snapshot?.takeIf { it["origin"] == origin }?.toMap() } ?: return null
    if (state["status"] == "ready") {
      val file = artifact(request(state).expectedSha256)
      if (!file.isFile || file.length() != number(state, "expectedSizeBytes")) {
        invalidateReady(state, "cached APK is missing or has changed")
      } else {
        // Keep reusable artifacts, but hide an obsolete notification/snapshot after an upgrade.
        val installed = installedVersionCode()
        val before = number(state, "installedVersionCodeAtDownload")
        val apkVersion = number(state, "versionCode")
        if (before > 0 && apkVersion > 0 && installed != before && installed >= apkVersion) {
          synchronized(lock) {
            if (snapshot?.get("taskId") == state["taskId"]) {
              snapshot = null
              history.clear()
              persist()
            }
          }
        }
      }
    } else if (active(state)) {
      // A new process/JS runtime may recover a persisted task. Android also restarts a
      // sticky service after ordinary process reclamation; foreground launch limits apply.
      startServiceIfNeeded()
    }
    return synchronized(lock) { snapshot?.takeIf { it["origin"] == origin }?.toMap() }
  }

  fun download(spec: UpdateDownloadRequest, owner: Any, completion: (Map<String, Any?>?, Throwable?) -> Unit) {
    synchronized(lock) {
      val current = snapshot
      if (active(current)) {
        if (request(current!!) != spec) {
          throw PinnedTransportException("ERR_UPDATE_BUSY", "another APK download is in progress")
        }
        waiters.add(Waiter(owner, current["taskId"] as String, completion))
      } else {
        val taskId = UUID.randomUUID().toString()
        snapshot = mapOf(
          "taskId" to taskId, "origin" to spec.origin, "fileUrl" to spec.fileUrl,
          "expectedSha256" to spec.expectedSha256, "expectedSizeBytes" to spec.expectedSizeBytes,
          "status" to "downloading", "receivedBytes" to partial(spec.expectedSha256).length(),
          "totalBytes" to spec.expectedSizeBytes, "bytesPerSecond" to 0L, "attempt" to 0,
          "installedVersionCodeAtDownload" to installedVersionCode(),
          "eventSequence" to number(current ?: emptyMap(), "eventSequence"),
        )
        waiters.add(Waiter(owner, taskId, completion))
        // Persist before requesting the service; a process death cannot lose the manifest.
        try {
          publish(taskId, emptyMap())
        } catch (error: Throwable) {
          snapshot = current
          waiters.removeAll { it.taskId == taskId }
          throw error
        }
      }
    }
    startServiceIfNeeded()
  }

  private fun startServiceIfNeeded() {
    val taskId = synchronized(lock) {
      if (!active(snapshot) || workerTaskId != null || serviceRequested) return
      serviceRequested = true
      snapshot!!["taskId"] as String
    }
    try {
      ContextCompat.startForegroundService(context, Intent(context, UpdateDownloadService::class.java))
    } catch (error: Exception) {
      synchronized(lock) { serviceRequested = false }
      fail(taskId, PinnedTransportException("ERR_UPDATE_SERVICE", "could not start the foreground update service: ${error.message}", cause = error))
    }
  }

  fun currentSnapshot(): Map<String, Any?>? = synchronized(lock) { snapshot?.toMap() }
  fun hasActiveTask(): Boolean = synchronized(lock) { active(snapshot) }

  fun serviceFailed(error: Throwable, acceptedTaskId: String? = null) {
    val taskId = synchronized(lock) {
      if (!active(snapshot) || (acceptedTaskId != null && snapshot!!["taskId"] != acceptedTaskId)) return
      serviceRequested = false
      snapshot!!["taskId"] as String
    }
    fail(taskId, if (error is PinnedTransportException) error else
      PinnedTransportException("ERR_UPDATE_SERVICE", error.message ?: "update service could not run", cause = error))
  }

  /** Called by the service's executor, never by Expo's serial AsyncFunction queue. */
  fun runDownload(service: UpdateDownloadService) {
    val state = synchronized(lock) {
      serviceRequested = false
      if (!active(snapshot) || workerTaskId != null) return
      snapshot!!.toMap().also { workerTaskId = it["taskId"] as String }
    }
    val taskId = state["taskId"] as String
    val spec = request(state)
    val part = partial(spec.expectedSha256)
    val target = artifact(spec.expectedSha256)
    try {
      if (target.isFile) {
        publish(taskId, mapOf("status" to "verifying", "receivedBytes" to target.length(), "bytesPerSecond" to 0L))
        UpdateApkTransfer.verify(target, spec.expectedSha256, spec.expectedSizeBytes)
      } else {
        var lastAt = SystemClock.elapsedRealtime()
        var lastBytes = part.length()
        var lastAttempt = 0
        publish(taskId, mapOf("status" to "downloading", "receivedBytes" to lastBytes, "bytesPerSecond" to 0L))
        UpdateApkTransfer.download(spec, part, execute = { httpRequest ->
          val call = client.newCall(httpRequest)
          service.activeCall = call
          try {
            service.checkRunning()
            call.execute()
          } catch (error: SSLException) {
            throw PinnedTransportException("ERR_UPDATE_TLS", "Gateway HTTPS connection failed", cause = error)
          }
        }, progress = { bytes, attempt ->
          val now = SystemClock.elapsedRealtime()
          if (attempt != lastAttempt || bytes < lastBytes || now - lastAt >= 350) {
            val speed = if (bytes >= lastBytes && now > lastAt) (bytes - lastBytes) * 1000 / (now - lastAt) else 0L
            publish(taskId, mapOf("status" to "downloading", "receivedBytes" to bytes, "bytesPerSecond" to speed, "attempt" to attempt))
            lastAt = now
            lastBytes = bytes
            lastAttempt = attempt
          }
        }, checkRunning = { service.checkRunning() })
        service.checkRunning()
        publish(taskId, mapOf("status" to "verifying", "receivedBytes" to part.length(), "bytesPerSecond" to 0L))
        UpdateApkTransfer.verify(part, spec.expectedSha256, spec.expectedSizeBytes)
        if (!part.renameTo(target)) throw PinnedTransportException("ERR_UPDATE_STORE", "could not promote the verified APK")
      }
      service.checkRunning()
      // Per-digest metadata outlives the current snapshot and permits reinstalling a cached APK.
      writeAtomic(metadata(spec.expectedSha256), JSONObject(state + mapOf("sha256" to spec.expectedSha256, "sizeBytes" to spec.expectedSizeBytes)))
      val archive = context.packageManager.getPackageArchiveInfo(target.absolutePath, 0)
      val versionFields = if (archive?.packageName == context.packageName) mapOf(
        "versionName" to (archive.versionName ?: ""),
        "versionCode" to packageVersionCode(archive),
      ) else emptyMap()
      publish(taskId, mapOf(
        "status" to "ready", "receivedBytes" to spec.expectedSizeBytes, "bytesPerSecond" to 0L,
        "path" to target.absolutePath, "sha256" to spec.expectedSha256, "sizeBytes" to spec.expectedSizeBytes,
      ) + versionFields)
    } catch (error: Throwable) {
      if (error is UpdateIntegrityException) {
        part.delete()
        target.delete()
        metadata(spec.expectedSha256).delete()
      }
      fail(taskId, error)
    } finally {
      service.activeCall = null
      synchronized(lock) { if (workerTaskId == taskId) workerTaskId = null }
    }
  }

  private fun fail(taskId: String, error: Throwable) {
    val code = when (error) {
      is PinnedTransportException -> error.code
      is UpdateIntegrityException -> error.code
      is UpdateHttpException -> "ERR_UPDATE_HTTP"
      is IOException -> "ERR_UPDATE_NETWORK"
      is InterruptedException -> "ERR_UPDATE_INTERRUPTED"
      else -> "ERR_UPDATE_STORE"
    }
    val state = currentSnapshot() ?: return
    if (state["taskId"] != taskId || !active(state)) return
    val bytes = partial(state["expectedSha256"] as String).length()
    publish(taskId, mapOf("status" to "failed", "receivedBytes" to bytes, "bytesPerSecond" to 0L,
      "message" to (error.message ?: error.javaClass.simpleName), "errorCode" to code),
      if (error is PinnedTransportException) error else PinnedTransportException(code, error.message ?: "update failed", cause = error))
  }

  private fun publish(taskId: String, fields: Map<String, Any?>, error: Throwable? = null) {
    val observers: List<(Map<String, Any?>) -> Unit>
    val completions: List<Waiter>
    var updated: Map<String, Any?>
    var completionError = error
    synchronized(lock) {
      val current = snapshot ?: return
      if (current["taskId"] != taskId) return
      updated = current + fields + mapOf(
        "eventSequence" to (number(current, "eventSequence") + 1), "updatedAt" to System.currentTimeMillis(),
      )
      snapshot = updated
      history.addLast(updated)
      while (history.size > 32) history.removeFirst()
      try {
        persist()
      } catch (writeError: Exception) {
        // Even a disk-full error must settle promises. Preserve part, fail in memory,
        // and make one best-effort write; never resolve ready without durable metadata.
        completionError = PinnedTransportException("ERR_UPDATE_STORE", "could not persist update state", cause = writeError)
        updated = (updated - setOf("path", "sha256", "sizeBytes")) + mapOf(
          "status" to "failed", "bytesPerSecond" to 0L, "errorCode" to "ERR_UPDATE_STORE",
          "message" to "could not persist update state",
        )
        snapshot = updated
        history.removeLast()
        history.addLast(updated)
        runCatching { persist() }
      }
      val terminal = !active(updated)
      if (terminal && workerTaskId == taskId) workerTaskId = null
      observers = listeners.values.toList()
      completions = if (terminal) waiters.filter { it.taskId == taskId } else emptyList()
      if (terminal) waiters.removeAll { it.taskId == taskId }
    }
    observers.forEach { runCatching { it(updated.toMap()) } }
    completions.forEach { waiter ->
      runCatching {
        if (updated["status"] == "ready") waiter.completion(updated.toMap(), null)
        else waiter.completion(null, completionError ?: PinnedTransportException(updated["errorCode"] as? String ?: "ERR_UPDATE_FAILED", updated["message"] as? String ?: "update failed"))
      }
    }
  }

  /** User-initiated only. Hash on a separate executor, then request permission/installer on main. */
  fun install(path: String, origin: String, activity: Activity, completion: (Throwable?) -> Unit) {
    installExecutor.execute {
      var digest: String? = null
      try {
        val file = File(path).canonicalFile
        val root = updatesDir().canonicalFile
        if (file.parentFile != root || !Regex("^[0-9a-f]{64}\\.apk$").matches(file.name)) {
          throw PinnedTransportException("ERR_UPDATE_BAD_PATH", "not a digest-keyed cached update")
        }
        digest = file.name.removeSuffix(".apk")
        val saved = synchronized(lock) {
          val record = metadata(digest).openRead().use { JSONObject(it.readBytes().toString(Charsets.UTF_8)) }
          request(jsonMap(record)).also { installing.add(digest) }
        }
        if (saved.expectedSha256 != digest || saved.origin != origin) {
          throw PinnedTransportException("ERR_UPDATE_BAD_PATH", "cached APK does not match this Gateway and digest")
        }
        try {
          UpdateApkTransfer.verify(file, saved.expectedSha256, saved.expectedSizeBytes)
        } catch (error: UpdateIntegrityException) {
          synchronized(lock) {
            file.delete()
            metadata(digest).delete()
          }
          currentSnapshot()?.takeIf { it["expectedSha256"] == digest && it["status"] == "ready" }?.let {
            invalidateReady(it, error.message ?: "cached APK verification failed")
          }
          throw error
        }
        main.post {
          try {
            if (activity.isFinishing || activity.isDestroyed || !activity.hasWindowFocus()) {
              throw PinnedTransportException("ERR_UPDATE_FOREGROUND_REQUIRED", "return to the app before installing the cached update")
            }
            if (Build.VERSION.SDK_INT >= 26 && !context.packageManager.canRequestPackageInstalls()) {
              activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")))
              throw PinnedTransportException("ERR_UPDATE_INSTALL_PERMISSION", "allow installs from this app, then tap install again")
            }
            val uri = FileProvider.getUriForFile(context, context.packageName + ".updatefiles", file)
            activity.startActivity(Intent(Intent.ACTION_VIEW).apply {
              setDataAndType(uri, "application/vnd.android.package-archive")
              addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            })
            completion(null)
          } catch (error: Throwable) {
            completion(error)
          } finally {
            synchronized(lock) { installing.remove(digest) }
          }
        }
      } catch (error: Throwable) {
        synchronized(lock) { installing.remove(digest) }
        completion(error)
      }
    }
  }

  /** Never remove bytes/metadata used by a running task or an installation verification. */
  fun clear() = synchronized(lock) {
    val protected = installing.toMutableSet()
    if (active(snapshot)) protected.add(snapshot!!["expectedSha256"] as String)
    updatesDir().listFiles()?.forEach { file ->
      if (file.name.substringBefore('.') !in protected && !file.delete()) {
        throw PinnedTransportException("ERR_UPDATE_STORE", "could not clear a cached update")
      }
    }
    if (!active(snapshot) && snapshot?.get("expectedSha256") !in protected) {
      snapshot = null
      history.clear()
      persist()
    }
  }

  private fun invalidateReady(state: Map<String, Any?>, message: String) {
    val taskId = state["taskId"] as String
    synchronized(lock) {
      if (snapshot?.get("taskId") != taskId || snapshot?.get("status") != "ready") return
      val digest = state["expectedSha256"] as String
      if (digest !in installing) {
        artifact(digest).delete()
        partial(digest).delete()
        metadata(digest).delete()
      }
      snapshot = snapshot!! - setOf("path", "sha256", "sizeBytes")
      publish(taskId, mapOf("status" to "failed", "message" to message, "errorCode" to "ERR_UPDATE_CACHE_MISSING", "bytesPerSecond" to 0L))
    }
  }

  private fun updatesDir() = File(context.cacheDir, "updates").apply { if (!isDirectory && !mkdirs()) throw IOException("could not create update cache") }
  private fun artifact(digest: String) = File(updatesDir(), "$digest.apk")
  private fun partial(digest: String) = File(updatesDir(), "$digest.part")
  private fun metadata(digest: String) = AtomicFile(File(updatesDir(), "$digest.json"))

  private fun load(): Map<String, Any?>? = try {
    stateFile.openRead().use { input ->
      val stored = JSONObject(input.readBytes().toString(Charsets.UTF_8))
      val state = stored.optJSONObject("snapshot")?.let { jsonMap(it) }
      if (state != null) {
        request(state) // Validate persisted paths/expectations before trusting them.
        require(state["status"] in listOf("downloading", "verifying", "ready", "failed"))
        require(state["taskId"] is String)
      }
      val events = stored.optJSONArray("events")
      if (events != null) for (index in maxOf(0, events.length() - 32) until events.length()) {
        history.addLast(jsonMap(events.getJSONObject(index)))
      }
      state
    }
  } catch (_: Exception) { null }

  private fun persist() = writeAtomic(stateFile, JSONObject().apply {
    put("snapshot", snapshot?.let { JSONObject(it) } ?: JSONObject.NULL)
    put("events", JSONArray(history.map { JSONObject(it) }))
  })

  private fun writeAtomic(file: AtomicFile, json: JSONObject) {
    val output = file.startWrite()
    try {
      output.write(json.toString().toByteArray(Charsets.UTF_8))
      file.finishWrite(output)
    } catch (error: Throwable) {
      file.failWrite(output)
      throw error
    }
  }

  private fun installedVersionCode() = packageVersionCode(context.packageManager.getPackageInfo(context.packageName, 0))
  @Suppress("DEPRECATION")
  private fun packageVersionCode(info: android.content.pm.PackageInfo) = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
}
