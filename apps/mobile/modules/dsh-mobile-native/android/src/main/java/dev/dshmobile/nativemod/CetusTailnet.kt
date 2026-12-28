package dev.dshmobile.nativemod

import android.content.Context
import android.util.AtomicFile
import dev.cetus.tailnet.tailnet.Node
import dev.cetus.tailnet.tailnet.Tailnet
import org.json.JSONObject
import java.io.File
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** One native node per Android process, shared by foreground and Headless JS runtimes. */
internal class CetusTailnet private constructor(context: Context) {
  private val lock = Any()
  private val intents = TailnetIntentGate()
  private val root = File(context.noBackupFilesDir, "cetus-tailnet")
  private val preference = AtomicFile(File(context.noBackupFilesDir, "cetus-tailnet-mode.json"))
  private val networkFeed = TailnetNetworkFeed(context.applicationContext) { triggerMonitorRefresh() }
  private val listeners = CopyOnWriteArraySet<() -> Unit>()
  private val monitor = Executors.newSingleThreadScheduledExecutor { runnable ->
    Thread(runnable, "cetus-tailnet-status").apply { isDaemon = true }
  }
  private var monitorTask: ScheduledFuture<*>? = null
  private var monitorDelayMs: Long = 0L
  private val recovery = runCatching {
    preference.openRead().use {
      val saved = JSONObject(it.readBytes().toString(Charsets.UTF_8))
      TailnetRecoveryState(saved.optBoolean("enabled", false), saved.optBoolean("active", false), saved.optInt("format") == 2)
    }
  }.getOrDefault(TailnetRecoveryState(false, false, true))
  @Volatile private var enabled = recovery.resume
  private var node: Node? = null
  private var suspendedTicket: Long? = null
  private var generation = 0L
  private var state = if (recovery.interrupted) "error" else "stopped"
  private var online = false
  private var backendState: String? = null
  private var authUrl: String? = null

  private var tailscaleDeviceId: String? = null
  private var hostname: String? = null

  private fun scheduleMonitorLocked(forceReschedule: Boolean = false) {
    if (node == null || !enabled || intents.paused || state == "stopped") {
      monitorTask?.cancel(false)
      monitorTask = null
      monitorDelayMs = 0L
      return
    }
    val desiredDelayMs = if (state == "running" && online) 30_000L else 2_000L
    if (!forceReschedule && monitorTask != null && !monitorTask!!.isDone && !monitorTask!!.isCancelled && monitorDelayMs == desiredDelayMs) {
      return
    }
    monitorTask?.cancel(false)
    monitorDelayMs = desiredDelayMs
    monitorTask = monitor.schedule({
      synchronized(lock) {
        monitorTask = null
        monitorDelayMs = 0L
      }
      runCatching { status() }
    }, desiredDelayMs, TimeUnit.MILLISECONDS)
  }

  private fun triggerMonitorRefresh() {
    if (!enabled || intents.paused) return
    runCatching { monitor.execute { runCatching { status() } } }
  }

  companion object {
    @Volatile private var instance: CetusTailnet? = null
    fun existing(): CetusTailnet? = instance
    fun get(context: Context): CetusTailnet = instance ?: synchronized(this) {
      instance ?: CetusTailnet(context.applicationContext).also { instance = it }
    }
  }

  fun addRetirementListener(listener: () -> Unit) { listeners.add(listener) }
  fun removeRetirementListener(listener: () -> Unit) { listeners.remove(listener) }

  /** Queue admission must not borrow a later node after pause/logout/login. */
  fun operationFence(url: String): () -> Boolean {
    val host = runCatching { java.net.URI(url.trim()).host.orEmpty() }.getOrDefault("")
    if (!isTailnetHost(host)) return { true }
    val accepted = enabled
    val check = intents.captureOperation()
    return { accepted && check() }
  }

  fun reserveIntent(pause: Boolean): Long {
    try {
      return synchronized(intents) {
        val ticket = intents.issue(pause)
        if (pause) persistMode(false)
        ticket
      }
    } finally {
      // Runs at bridge receipt without waiting for an SDK operation, even on storage failure.
      if (pause) listeners.forEach { runCatching { it() } }
    }
  }

  private fun persistMode(value: Boolean, active: Boolean = false) {
    val stream = preference.startWrite()
    try {
      stream.write(JSONObject().put("format", 2).put("enabled", value).put("active", active).toString().toByteArray(Charsets.UTF_8))
      preference.finishWrite(stream)
    } catch (error: Throwable) {
      preference.failWrite(stream)
      throw error
    }
  }

  private fun invalidateLocked() {
    generation += 1
    // Listeners only cancel their own operations; they must not re-enter node operations.
    listeners.forEach { runCatching { it() } }
  }

  private fun startLocked(authKey: String? = null, requestedHostname: String = "", forceRestart: Boolean = false) {
    if (node != null && authKey == null && !forceRestart && state != "error") return
    if (node != null && authKey == null) {
      runCatching { node?.stop() }
      node = null
      networkFeed.close()
    }
    root.mkdirs()
    state = "starting"
    online = false
    backendState = null
    authUrl = null
    invalidateLocked()
    try {
      // A fatal Go/JNI abort cannot be caught by Kotlin. Persist BEFORE touching the SDK;
      // a subsequent process must stay usable instead of repeating the same native start.
      synchronized(intents) {
        if (intents.paused || !enabled) throw IllegalStateException("tailnet_paused")
        persistMode(true, active = true)
      }
      // Android >= 30 cannot expose interfaces through Go's net.Interfaces.
      val created = node ?: run {
        networkFeed.start()
        Tailnet.newNode(root.absolutePath, "cetus-android").also { node = it }
      }
      if (authKey == null) created.start() else created.startWithAuthKey(authKey, requestedHostname)
    } catch (_: Throwable) {
      runCatching { node?.stop() }
      node = null
      enabled = false
      online = false
      backendState = null
      synchronized(intents) { intents.issue(true); runCatching { persistMode(false) } }
      networkFeed.close()
      state = "error"
      throw PinnedTransportException("ERR_TAILNET_START", "内置网络启动失败，已停止自动重试")
    }
  }

  private fun refreshLocked() {
    val current = node ?: return
    try {
      val snapshot = JSONObject(current.snapshotJSON())
      val raw = snapshot.optString("state", "error")
      val reported = if (raw == "needs_machine_auth") "needs_approval" else raw
      val next = if (reported in setOf("stopped", "starting", "needs_login", "needs_approval", "running", "error")) reported else "error"
      val nextOnline = next == "running" && snapshot.optBoolean("online", false)
      val nextBackendState = snapshot.optString("backendState").takeIf { it.isNotEmpty() }
      if ((state == "running" && next != "running") || (online && !nextOnline)) invalidateLocked()
      tailscaleDeviceId = snapshot.optString("tailscaleDeviceId").takeIf { it.isNotEmpty() }
      hostname = snapshot.optString("hostname").takeIf { it.isNotEmpty() }
      state = next
      online = nextOnline
      backendState = nextBackendState
      authUrl = snapshot.optString("authUrl").takeIf { it.isNotEmpty() && state == "needs_login" }
    } catch (_: Throwable) {
      if (state == "running" || online) invalidateLocked()
      state = "error"
      online = false
      backendState = null
      authUrl = null
    }
  }

  private fun snapshotLocked(): Map<String, Any?> = linkedMapOf<String, Any?>(
    "state" to if (intents.paused) "stopped" else state,
    "online" to (!intents.paused && state == "running" && online),
    "generation" to generation,
  ).also {
    if (!intents.paused && backendState != null) it["backendState"] = backendState
    if (authUrl != null && !intents.paused) it["authUrl"] = authUrl
    if (state == "running" && !intents.paused) {
      tailscaleDeviceId?.let { id -> it["tailscaleDeviceId"] = id }
      hostname?.let { name -> it["hostname"] = name }
    }
  }

  fun status(): Map<String, Any?> = synchronized(lock) {
    if (!intents.paused) {
      if (enabled && node == null) runCatching { startLocked() }
      refreshLocked()
    }
    scheduleMonitorLocked()
    snapshotLocked()
  }

  fun probePath(host: String, port: Int, socketCurrent: () -> Boolean): Map<String, Any>? {
    val current = synchronized(lock) {
      if (!enabled || intents.paused || !online || state != "running" || !socketCurrent()) return null
      node ?: return null
    }
    // Stop and network retirement must remain runnable while waiting for the discovery reply.
    val sample = JSONObject(current.probePathJSON(host, port.toLong()))
    val path = sample.optString("path")
    val latency = sample.optInt("latencyMs", -1)
    if (path !in setOf("direct", "derp", "peer-relay") || latency !in 1..3000) return null
    return mapOf("path" to path, "latencyMs" to latency)
  }

  private fun enableModeLocked(ticket: Long): Boolean = synchronized(intents) {
    if (!intents.latest(ticket)) return@synchronized false
    persistMode(true, active = node != null)
    intents.resume(ticket)
  }

  fun start(ticket: Long): Map<String, Any?> = synchronized(lock) {
    if (!enableModeLocked(ticket)) return@synchronized snapshotLocked()
    invalidateLocked()
    enabled = true
    startLocked()
    refreshLocked()
    scheduleMonitorLocked()
    snapshotLocked()
  }

  fun restart(ticket: Long): Map<String, Any?> = synchronized(lock) {
    if (!enableModeLocked(ticket)) return@synchronized snapshotLocked()
    invalidateLocked()
    enabled = true
    startLocked(forceRestart = true)
    refreshLocked()
    scheduleMonitorLocked()
    snapshotLocked()
  }

  fun startWithAuthKey(ticket: Long, authKey: String, hostname: String): Map<String, Any?> = synchronized(lock) {
    if (!enableModeLocked(ticket)) return@synchronized snapshotLocked()
    enabled = true
    startLocked(authKey, hostname)
    refreshLocked()
    scheduleMonitorLocked()
    snapshotLocked()
  }

  fun login(ticket: Long): Map<String, Any?> = synchronized(lock) {
    if (!enableModeLocked(ticket)) return@synchronized snapshotLocked()
    invalidateLocked()
    enabled = true
    startLocked()
    try { node!!.login() } catch (_: Throwable) {
      throw PinnedTransportException("ERR_TAILNET_LOGIN", "无法发起网络登录，请重试")
    }
    refreshLocked()
    scheduleMonitorLocked()
    snapshotLocked()
  }

  fun stop(ticket: Long): Map<String, Any?> = synchronized(lock) {
    if (!intents.latest(ticket)) return@synchronized snapshotLocked()
    enabled = false
    invalidateLocked()
    val previous = node
    node = null
    state = "stopped"
    online = false
    backendState = null
    authUrl = null
    runCatching { previous?.stop() }
    networkFeed.close()
    scheduleMonitorLocked()
    snapshotLocked()
  }

  /** Invalidate queued work and stop the writer without changing the user's enabled preference. */
  fun pauseForAccessSwitch() = synchronized(lock) {
    suspendedTicket = intents.issue(true)
    invalidateLocked()
    scheduleMonitorLocked()
    node?.stop()
    networkFeed.close()
    node = null
    state = "stopped"
    online = false
    backendState = null
    authUrl = null
    if (enabled) persistMode(true, active = false)
  }

  fun resumeAfterAccessSwitch() = synchronized(lock) {
    suspendedTicket?.let { if (enabled) check(intents.resume(it)) }
    suspendedTicket = null
  }

  fun logout(ticket: Long): Map<String, Any?> = synchronized(lock) {
    if (!intents.latest(ticket)) return@synchronized snapshotLocked()
    enabled = false
    invalidateLocked()
    val previous = node
    node = null
    state = "stopped"
    online = false
    backendState = null
    authUrl = null
    try {
      if (previous != null) previous.logout()
      previous?.stop()
      // Stop writers before removal. This directory contains only this app's network node, never bridge pairing or projects.
      if (root.exists() && !root.deleteRecursively()) throw IllegalStateException("state removal failed")
    } catch (_: Throwable) {
      state = "error"
      throw PinnedTransportException("ERR_TAILNET_LOGOUT", "网络凭据清理失败，请重试")
    } finally {
      runCatching { previous?.stop() }
      networkFeed.close()
      scheduleMonitorLocked()
    }
    snapshotLocked()
  }

  /** Tailnet destinations fail closed while paused or unauthenticated; there is no system fallback. */
  fun route(host: String): TailnetRoute? {
    if (!isTailnetHost(host)) return null
    if (intents.paused) throw PinnedTransportException("ERR_TAILNET_PAUSED", "请先在设置中启用内置网络")
    return synchronized(lock) {
      if (!enabled || intents.paused) throw PinnedTransportException("ERR_TAILNET_PAUSED", "请先在设置中启用内置网络")
      startLocked()
      refreshLocked()
      if (state != "running" || !online) throw PinnedTransportException("ERR_TAILNET_NOT_READY", "内置网络尚未在线，请稍候重连")
      val current = node!!
      val captured = generation
      val retirement = intents.retirement
      TailnetRoute(captured, current.port().toInt(), current.username(), current.password()) {
        !intents.paused && intents.retirement == retirement && synchronized(lock) {
          enabled && node === current && generation == captured && state == "running" && online
        }
      }
    }
  }
}
