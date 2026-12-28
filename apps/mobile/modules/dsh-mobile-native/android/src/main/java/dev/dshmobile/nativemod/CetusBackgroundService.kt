package dev.dshmobile.nativemod

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.util.AtomicFile
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong

/** Local logcat tag for background authorization diagnostics. */
private const val CETUS_BG_TAG = "CetusBg"

internal object CetusBackgroundPolicy {
  private val validModes = setOf("dsh", "events", "both")

  data class Summary(
    val configured: Int,
    val connected: Int?,
    val eventsEnabled: Boolean = false,
    val eventsConnected: Boolean = false,
  ) {
    val notificationTitle: String get() = if (eventsEnabled) "Cetus 实时消息" else "Cetus 后台连接"
    val text: String get() = when {
      eventsEnabled && configured > 0 -> {
        val eventsText = if (eventsConnected) "实时消息" else "正在重连实时消息…"
        val hostText = connected?.let { "已连接 $it / $configured 台电脑" } ?: "已启用 $configured 台电脑"
        "$eventsText · $hostText"
      }
      eventsEnabled -> if (eventsConnected) "实时消息已连接" else "正在重连实时消息…"
      else -> connected?.let { "已连接 $it / $configured 台" } ?: "已启用 $configured 台"
    }
  }

  fun summary(state: Map<String, Any?>): Summary {
    // Older JS sends host names. Only their count leaves the bridge.
    val configured = count(state, "configuredCount") ?: (state["hostNames"] as? List<*>)?.size ?: 0
    val connected = count(state, "connectedCount")
    require(connected == null || connected <= configured) { "connectedCount exceeds configuredCount" }
    val mode = state["mode"]
    if (mode != null) {
      require(mode is String && mode in validModes) { "Invalid mode" }
    }
    val rawEventsEnabled = state["eventsEnabled"]
    if (rawEventsEnabled != null && rawEventsEnabled !is Boolean) {
      throw IllegalArgumentException("Invalid eventsEnabled")
    }
    val rawEventsConnected = state["eventsConnected"]
    if (rawEventsConnected != null && rawEventsConnected !is Boolean) {
      throw IllegalArgumentException("Invalid eventsConnected")
    }
    val eventsEnabled = rawEventsEnabled == true || mode == "events" || mode == "both"
    val eventsConnected = eventsEnabled && rawEventsConnected == true
    return Summary(configured, connected, eventsEnabled, eventsConnected)
  }

  fun hasActiveWork(summary: Summary): Boolean = summary.configured > 0 || summary.eventsEnabled

  fun canStartSession(dshValid: Boolean, eventsValid: Boolean, epochOk: Boolean): Boolean =
    epochOk && (dshValid || eventsValid)

  fun canKeepSessionRunning(dshValid: Boolean, eventsValid: Boolean, epochOk: Boolean): Boolean =
    epochOk && (dshValid || eventsValid)

  private fun count(state: Map<String, Any?>, key: String): Int? {
    val value = state[key] ?: return null
    val number = (value as? Number)?.toDouble() ?: throw IllegalArgumentException("Invalid $key")
    require(number in 0.0..Int.MAX_VALUE.toDouble() && number == number.toInt().toDouble()) { "Invalid $key" }
    return number.toInt()
  }

  fun startBlock(
    foreground: Boolean,
    backgroundRestricted: Boolean,
    userStopped: Boolean,
    userInitiated: Boolean,
  ): String? = when {
    userStopped && !(foreground && userInitiated) -> "userStopped"
    !foreground -> "notForeground"
    backgroundRestricted -> "backgroundRestricted"
    else -> null
  }

  /** An explicit foreground resume drops the stop latch before a live anchor exists. */
  fun clearUserStop(foreground: Boolean, userInitiated: Boolean, userStopped: Boolean, running: Boolean): Boolean =
    userStopped && foreground && userInitiated && !running

  fun canRefreshSummary(
    bindingCurrent: Boolean,
    sameVerifiedLogin: Boolean,
    anchorSupplied: Boolean,
    summary: Summary,
    eventsVerified: Boolean = false,
  ): Boolean =
    bindingCurrent ||
      (sameVerifiedLogin && !anchorSupplied && summary.connected == 0) ||
      (summary.eventsEnabled && eventsVerified) ||
      (eventsVerified && !anchorSupplied && summary.configured == 0)

  fun hasUserStopEvidence(startedAt: Long, exitedAt: Long, exitReason: Int): Boolean =
    startedAt > 0L && exitedAt >= startedAt && exitReason == ApplicationExitInfo.REASON_USER_REQUESTED
}

/** One user-enabled foreground service. Android may terminate it without a lifecycle callback. */
class CetusBackgroundService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null
  private var session: Session? = null
  private val renew = object : Runnable {
    override fun run() {
      val current = session ?: return
      if (!canKeepRunning(this@CetusBackgroundService, current)) {
        Log.i(CETUS_BG_TAG, "renew: canKeepRunning=false -> stop platformFence")
        stop(this@CetusBackgroundService, "platformFence")
        return
      }
      try {
        wakeLock?.acquire(10 * 60_000L)
        main.postDelayed(this, 5 * 60_000L)
      } catch (_: Exception) {
        stop(this@CetusBackgroundService, "startFailed")
      }
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val request = pending
    if (request == null || request.id != intent?.getStringExtra("requestId")) {
      if (request == null && active == null) stopSelfResult(startId)
      return START_NOT_STICKY
    }
    takePending()
    val next = request.session
    if (!canStart(this, next)) {
      Log.i(CETUS_BG_TAG, "onStartCommand: canStart=false -> platformFence")
      reason = "platformFence"
      stopSelfResult(startId)
    } else {
      try {
        CetusNotifications.get(this).ensureChannels()
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(next.summary),
          if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0)
        val power = getSystemService(PowerManager::class.java)
          ?: throw IllegalStateException("PowerManager unavailable")
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$packageName:remote-connection").apply {
          setReferenceCounted(false)
          acquire(10 * 60_000L)
        }
        session = next
        next.client.activate(next.proof?.scopeJson, next.proof?.fenceJson, if (next.eventsEnabled) next.loginKey else null)
        check(writeMarkers(this, Process.myPid(), System.currentTimeMillis())) { "Could not record service start" }
        active = this
        activeLoginEpoch = next.loginEpoch
        main.postDelayed(renew, 5 * 60_000L)
      } catch (error: Exception) {
        reason = startError(error)
        release()
        stopSelfResult(startId)
      }
    }
    publish(this, next.client, request.complete)
    return START_NOT_STICKY
  }

  private fun notification(summary: CetusBackgroundPolicy.Summary): Notification {
    val builder = NotificationCompat.Builder(this, CetusNotifications.CHANNEL_CONNECTION)
      .setSmallIcon(R.drawable.ic_cetus_connection)
      .setContentTitle(summary.notificationTitle)
      .setContentText(summary.text)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
    packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
      builder.setContentIntent(PendingIntent.getActivity(this, 6201,
        launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
    }
    return builder.build()
  }

  private fun update(next: Session) {
    val previous = checkNotNull(session)
    if (next.summary != previous.summary) {
      // Revoking notification permission must not stop an otherwise active service.
      try {
        getSystemService(NotificationManager::class.java)?.notify(NOTIFICATION_ID, notification(next.summary))
      } catch (_: SecurityException) { }
    }
    if (next.client !== previous.client || next.proof != previous.proof || next.eventsEnabled != previous.eventsEnabled) {
      previous.client.deactivate()
      session = next
      next.client.activate(next.proof?.scopeJson, next.proof?.fenceJson, if (next.eventsEnabled) next.loginKey else null)
    } else {
      session = next
    }
  }

  private fun release() {
    main.removeCallbacks(renew)
    wakeLock?.let { lock -> runCatching { if (lock.isHeld) lock.release() } }
    wakeLock = null
    session?.client?.let { runCatching(it.deactivate) }
    session = null
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
  }

  override fun onDestroy() {
    val client = session?.client
    release()
    if (active === this) {
      active = null
      activeLoginEpoch = null
      interrupted = true
      writeMarkers(this)
      publish(this, client)
      runCatching { CetusNotifications.get(this).backgroundStopped() }
    }
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  internal class Client(
    val activate: (String?, String?, String?) -> Unit,
    val deactivate: () -> Unit,
    private val changed: (Map<String, Any?>) -> Unit,
  ) {
    private var lastState: Map<String, Any?>? = null

    fun publish(state: Map<String, Any?>) {
      if (state == lastState) return
      lastState = state
      runCatching { changed(state) }
    }
  }

  private data class Proof(val scopeJson: String, val fenceJson: String)
  private data class Session(
    val client: Client,
    val proof: Proof?,
    val eventsEnabled: Boolean,
    val summary: CetusBackgroundPolicy.Summary,
    val loginKey: String?,
    val loginEpoch: Long,
  )
  private class StartRequest(var session: Session, val complete: (Map<String, Any?>) -> Unit) {
    val id: String = UUID.randomUUID().toString()
    lateinit var timeout: Runnable
  }

  companion object {
    private const val NOTIFICATION_ID = 6844
    private const val STOP_MARKER = "cetus-background-service-v1.json"
    private val main by lazy { Handler(Looper.getMainLooper()) }
    // Start/stop requests and Android service callbacks run on the main thread.
    private val loginEpoch = AtomicLong()
    private var pending: StartRequest? = null
    private var active: CetusBackgroundService? = null
    @Volatile private var activeLoginEpoch: Long? = null
    internal val running: Boolean get() = activeLoginEpoch == loginEpoch.get()
    private var recovered = false
    private var enabled = false
    private var interrupted = false
    private var userStopped = false
    private var reason: String? = null

    internal fun snapshot(context: Context): Map<String, Any?> {
      recoverMarkers(context)
      val restricted = backgroundRestricted(context)
      val currentReason = when {
        userStopped && (reason == null || reason == "userStopped") -> "userStopped"
        enabled && !running && pending == null && restricted == true -> "backgroundRestricted"
        reason == "backgroundRestricted" && restricted == false -> null
        else -> reason
      }
      val status = when {
        running -> "running"
        pending != null -> "starting"
        userStopped -> "stopped"
        currentReason != null -> "restricted"
        interrupted || enabled -> "stopped"
        else -> "off"
      }
      return buildMap {
        put("enabled", enabled)
        put("running", running)
        put("status", status)
        put("userStopped", userStopped)
        currentReason?.let { put("reason", it) }
        restricted?.let { put("backgroundRestricted", it) }
      }
    }

    internal fun sync(
      context: Context,
      client: Client,
      requested: Boolean,
      summary: CetusBackgroundPolicy.Summary,
      scopeJson: String?,
      fenceJson: String?,
      loginKey: String?,
      foreground: Boolean,
      userInitiated: Boolean,
      complete: (Map<String, Any?>) -> Unit,
    ) {
      recoverMarkers(context)
      stopRetiredLogin(context)
      val requestEpoch = loginEpoch.get()
      Log.i(CETUS_BG_TAG, "sync: requested=$requested configured=${summary.configured} events=${summary.eventsEnabled} userInitiated=$userInitiated foreground=$foreground loginKeySet=${loginKey != null} proof=${if (scopeJson != null && fenceJson != null) "present" else "absent"} epoch=$requestEpoch")
      if (CetusBackgroundPolicy.clearUserStop(foreground, userInitiated, userStopped, running)) {
        userStopped = false
        if (reason == "userStopped") reason = null
        if (!writeMarkers(context)) {
          userStopped = true
          reason = "startFailed"
          publish(context, client, complete)
          return
        }
      }
      if (loginKey != null && !inbox(context).isBackgroundLoginKey(loginKey)) {
        Log.i(CETUS_BG_TAG, "sync: background login key mismatch -> platformFence")
        if (userInitiated && pending == null) reason = "platformFence"
        publish(context, client, complete)
        return
      }
      if (userInitiated && !foreground) {
        complete(snapshot(context) + ("reason" to "notForeground"))
        return
      }
      if (!requested || !CetusBackgroundPolicy.hasActiveWork(summary)) {
        val session = active?.session ?: pending?.session
        if (session?.loginKey != null && session.loginKey != loginKey) {
          complete(snapshot(context))
          return
        }
        if (!requested && userInitiated) userStopped = true
        enabled = false
        interrupted = false
        stop(context)
        publish(context, client, complete)
        return
      }
      enabled = true
      val proof = if (scopeJson == null || fenceJson == null) null else Proof(scopeJson, fenceJson)
      val currentProof = proof?.takeIf { passesPlatformFence(context, it) }
      val verifiedLogin = loginKey != null && isCurrentBackgroundLogin(context, loginKey)
      val verifiedEventsLogin = loginKey != null && isVerifiedEventsLogin(context, loginKey)
      val dshValid = currentProof != null && (loginKey == null || verifiedLogin)
      val eventsValid = summary.eventsEnabled && verifiedEventsLogin
      val runningService = active
      val previous = runningService?.session
      if (runningService != null && previous != null) {
        if (!canKeepRunning(context, previous)) {
          stop(context, "platformFence")
        } else if (previous.loginKey == loginKey && requestEpoch == previous.loginEpoch &&
          CetusBackgroundPolicy.canRefreshSummary(
            currentProof != null,
            verifiedLogin,
            scopeJson != null || fenceJson != null,
            summary,
            eventsVerified = verifiedEventsLogin,
          )) {
          try {
            val nextProof = when {
              currentProof != null -> currentProof
              summary.configured == 0 && summary.eventsEnabled -> null
              else -> previous.proof
            }
            runningService.update(Session(client, nextProof, summary.eventsEnabled, summary, loginKey, requestEpoch))
          } catch (error: Exception) {
            stop(context, startError(error))
          }
        }
        publish(context, client, complete)
        return
      }
      if (!CetusBackgroundPolicy.canStartSession(dshValid, eventsValid, requestEpoch == loginEpoch.get())) {
        Log.i(CETUS_BG_TAG, "sync: platformFence dshValid=$dshValid eventsValid=$eventsValid epochOk=${requestEpoch == loginEpoch.get()} loginKeySet=${loginKey != null}")
        if (pending == null) reason = "platformFence"
        publish(context, client, complete)
        return
      }
      val next = Session(client, if (dshValid) currentProof else null, summary.eventsEnabled, summary, loginKey, requestEpoch)
      pending?.let {
        if (it.session.loginEpoch == requestEpoch && it.session.loginKey == loginKey) it.session = next
        publish(context, client, complete)
        return
      }
      reason = CetusBackgroundPolicy.startBlock(foreground, backgroundRestricted(context) == true, userStopped, userInitiated)
      if (reason != null) {
        Log.i(CETUS_BG_TAG, "sync: startBlock=$reason")
        publish(context, client, complete)
        return
      }
      if (userStopped) {
        userStopped = false
        if (!writeMarkers(context)) {
          userStopped = true
          publish(context, client, complete)
          return
        }
      }
      interrupted = false
      Log.i(CETUS_BG_TAG, "sync: scheduling foreground service start")
      val start = StartRequest(next, complete)
      start.timeout = Runnable { if (pending === start) stop(context, "startFailed") }
      pending = start
      try {
        val intent = serviceIntent(context).putExtra("requestId", start.id)
        val component = if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
        check(component != null) { "Background service unavailable" }
        main.postDelayed(start.timeout, 4_000L)
        publish(context, client)
      } catch (error: Exception) {
        stop(context, startError(error))
      }
    }

    internal fun detach(context: Context, client: Client) {
      if (Looper.myLooper() != Looper.getMainLooper()) {
        main.post { detach(context, client) }
        return
      }
      if (active?.session?.client === client || pending?.session?.client === client) {
        enabled = false
        interrupted = false
        stop(context)
      }
    }

    internal fun platformLoginChanged(context: Context) {
      // The login fence changes synchronously. OS service cleanup belongs on the main thread.
      loginEpoch.incrementAndGet()
      main.post { stopRetiredLogin(context) }
    }

    internal fun pauseForAccessSwitch(context: Context) {
      check(Looper.myLooper() == Looper.getMainLooper())
      loginEpoch.incrementAndGet()
      stopRetiredLogin(context)
      check(active == null && pending == null)
    }

    private fun stopRetiredLogin(context: Context) {
      val current = active?.session ?: pending?.session ?: return
      if (current.loginEpoch == loginEpoch.get()) return
      enabled = false
      interrupted = false
      stop(context)
    }

    private fun serviceIntent(context: Context) = Intent(context, CetusBackgroundService::class.java)

    private fun takePending(): StartRequest? = pending?.also {
      pending = null
      main.removeCallbacks(it.timeout)
    }

    private fun stop(context: Context, stoppedReason: String? = null) {
      reason = stoppedReason
      val start = takePending()
      val previous = active
      val client = previous?.session?.client ?: start?.session?.client
      active = null
      activeLoginEpoch = null
      previous?.release()
      if (!writeMarkers(context)) reason = "startFailed"
      if (previous != null || start != null) context.stopService(serviceIntent(context))
      publish(context, client, start?.complete)
    }

    private fun publish(context: Context, client: Client?, complete: ((Map<String, Any?>) -> Unit)? = null) {
      val state = snapshot(context)
      client?.publish(state)
      complete?.invoke(state)
    }

    private fun backgroundRestricted(context: Context): Boolean? = if (Build.VERSION.SDK_INT >= 28) {
      runCatching { context.getSystemService(ActivityManager::class.java)?.isBackgroundRestricted }.getOrNull()
    } else null

    private fun startError(error: Exception): String = if (Build.VERSION.SDK_INT >= 31 && error is android.app.ForegroundServiceStartNotAllowedException) {
      "startDenied"
    } else "startFailed"

    private fun inbox(context: Context) = PlatformNotificationInbox.get(context)

    private fun isCurrentBackgroundLogin(context: Context, key: String): Boolean =
      inbox(context).isCurrentBackgroundLogin(key)

    private fun isVerifiedEventsLogin(context: Context, key: String): Boolean =
      inbox(context).isVerifiedEventsLogin(key)

    private fun canStart(context: Context, session: Session): Boolean {
      if (!PlatformSecureStore.get(context).managedActive()) return false
      val dshOk = session.proof != null && passesPlatformFence(context, session.proof) &&
        (session.loginKey == null || isCurrentBackgroundLogin(context, session.loginKey))
      val eventsOk = session.eventsEnabled && session.loginKey != null && isVerifiedEventsLogin(context, session.loginKey)
      return CetusBackgroundPolicy.canStartSession(dshOk, eventsOk, session.loginEpoch == loginEpoch.get())
    }

    private fun canKeepRunning(context: Context, session: Session): Boolean {
      if (!PlatformSecureStore.get(context).managedActive()) return false
      val dshOk = session.proof != null &&
        (session.loginKey?.let { isCurrentBackgroundLogin(context, it) } ?: passesPlatformFence(context, session.proof))
      val eventsOk = session.eventsEnabled && session.loginKey != null && isVerifiedEventsLogin(context, session.loginKey)
      return CetusBackgroundPolicy.canKeepSessionRunning(dshOk, eventsOk, session.loginEpoch == loginEpoch.get())
    }

    private fun passesPlatformFence(context: Context, proof: Proof): Boolean = runCatching {
      val scope = PlatformNotificationInbox.scopeFromJson(JSONObject(proof.scopeJson))
      val fence = PlatformNotificationInbox.fenceFromJson(JSONObject(proof.fenceJson))
      val active = if (scope == null) null else inbox(context).activeBinding(scope)?.fence
      val ok = scope != null && fence != null && active == fence
      Log.i(CETUS_BG_TAG, "passesPlatformFence: ok=$ok scopeParsed=${scope != null} fenceParsed=${fence != null} activeBinding=${active != null} fenceMatch=${active == fence}")
      ok
    }.getOrDefault(false)

    private fun recoverMarkers(context: Context) {
      if (recovered) return
      val marker = runCatching { JSONObject(String(markerFile(context).readFully(), Charsets.UTF_8)) }.getOrNull()
      userStopped = marker?.optBoolean("userStopped") == true
      val pid = marker?.optInt("runningPid") ?: 0
      val since = marker?.optLong("runningSince") ?: 0L
      if (pid != 0 && since > 0L) {
        interrupted = true
        if (Build.VERSION.SDK_INT >= 30) {
          // The system Active apps Stop button kills the process without onDestroy.
          val exit = runCatching {
            context.getSystemService(ActivityManager::class.java)
              ?.getHistoricalProcessExitReasons(context.packageName, pid, 1)?.firstOrNull()
          }.getOrNull()
          if (exit != null && CetusBackgroundPolicy.hasUserStopEvidence(since, exit.timestamp, exit.reason)) userStopped = true
        }
        writeMarkers(context)
      }
      recovered = true
    }

    private fun markerFile(context: Context) = AtomicFile(File(context.noBackupFilesDir, STOP_MARKER))

    private fun writeMarkers(context: Context, pid: Int = 0, since: Long = 0L): Boolean = runCatching {
      val data = JSONObject().put("userStopped", userStopped).put("runningPid", pid).put("runningSince", since)
      val file = markerFile(context)
      val stream = file.startWrite()
      try {
        stream.write(data.toString().toByteArray(Charsets.UTF_8))
        file.finishWrite(stream)
      } catch (error: Exception) {
        file.failWrite(stream)
        throw error
      }
    }.isSuccess
  }
}
