package dev.dshmobile.nativemod

import android.app.Notification
import android.app.NotificationChannel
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
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/** User-enabled remote connection runtime; never a dataSync transfer or automatic process restart. */
class CetusBackgroundService : Service() {
  private val main = Handler(Looper.getMainLooper())
  private var wakeLock: PowerManager.WakeLock? = null
  private var generation = -1L
  private val renew = object : Runnable {
    override fun run() {
      wakeLock?.acquire(10 * 60_000L)
      main.postDelayed(this, 5 * 60_000L)
    }
  }

  override fun onCreate() {
    super.onCreate()
    val power = getSystemService(POWER_SERVICE) as PowerManager
    wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$packageName:remote-connection").apply {
      setReferenceCounted(false)
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val requestId = intent?.getStringExtra("requestId")
    val names = intent?.getStringArrayListExtra("hostNames") ?: arrayListOf()
    generation = intent?.getLongExtra("generation", -1L) ?: -1L
    if (!passesPlatformFence(intent)) {
      // Stale / retired / other-account headless start must not bring up business,
      // read current credentials, or run the old action. Fail closed.
      requestId?.let { requests.remove(it)?.invoke(Result.success(mapOf("enabled" to false, "running" to false))) }
      return START_NOT_STICKY
    }
    if (!desiredEnabled || generation != desiredGeneration.get()) {
      requestId?.let { requests.remove(it)?.invoke(Result.success(mapOf("enabled" to false, "running" to false))) }
      if (!desiredEnabled) stopSelfResult(startId)
      return START_NOT_STICKY
    }
    try {
      val manager = getSystemService(NotificationManager::class.java)
      CetusNotifications.get(this).createChannels()
      val launch = packageManager.getLaunchIntentForPackage(packageName)
        ?: throw IllegalStateException("Application launcher unavailable")
      val notification = NotificationCompat.Builder(this, CetusNotifications.CHANNEL_CONNECTION)
        .setSmallIcon(android.R.drawable.stat_notify_sync)
        .setContentTitle("Cetus 后台连接已开启")
        .setContentText(names.joinToString("、").ifBlank { "保持已启用电脑的连接与消息提醒" })
        .setStyle(NotificationCompat.BigTextStyle().bigText("保持连接：${names.joinToString("、")}。可在 Cetus 中按电脑关闭。"))
        .setContentIntent(PendingIntent.getActivity(this, 6201, launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
        .setCategory(NotificationCompat.CATEGORY_SERVICE)
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setOngoing(true).setOnlyAlertOnce(true).build()
      ServiceCompat.startForeground(this, NOTIFICATION_ID, notification,
        if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0)
      running = true
      main.removeCallbacks(renew)
      renew.run()
      requestId?.let { requests.remove(it)?.invoke(Result.success(mapOf("enabled" to true, "running" to true))) }
    } catch (error: Exception) {
      running = false
      requestId?.let { requests.remove(it)?.invoke(Result.failure(error)) }
      stopSelfResult(startId)
    }
    return START_NOT_STICKY
  }

  /**
   * Cold-start / headless fence. Fails closed for a configured install and preserves
   * exact legacy behaviour only for a genuinely unconfigured one:
   *
   *  - UNCONFIGURED (never had a platform scope): proceed, as before.
   *  - CONFIGURED but the intent carries NO platform scope/fence extra: this is a stale
   *    / untagged task, so FENCE — do not launch, do not read current credentials.
   *  - CONFIGURED + extras: compare against the DURABLE active binding and require that
   *    binding to have been written on the CURRENT device boot (device-derived boot
   *    signature), so the "current boot" is never taken from the intent itself.
   *  - UNREADABLE / FUTURE durable state: FENCE (never fall back to legacy).
   */
  private fun passesPlatformFence(intent: Intent?): Boolean {
    val inbox = PlatformNotificationInbox.get(this)
    val marker = when (inbox.profileMarker()) {
      PlatformNotificationInbox.ProfileMarker.UNCONFIGURED -> PlatformHeadlessFence.ConfigMarker.UNCONFIGURED
      PlatformNotificationInbox.ProfileMarker.UNREADABLE -> PlatformHeadlessFence.ConfigMarker.UNREADABLE
      PlatformNotificationInbox.ProfileMarker.FUTURE -> PlatformHeadlessFence.ConfigMarker.FUTURE
      PlatformNotificationInbox.ProfileMarker.CONFIGURED -> PlatformHeadlessFence.ConfigMarker.CONFIGURED
    }
    val scopeJson = intent?.getStringExtra("platformScopeJson")
    val fenceJson = intent?.getStringExtra("platformFenceJson")
    val scope = scopeJson?.let { runCatching { PlatformNotificationInbox.scopeFromJson(JSONObject(it)) }.getOrNull() }
    val fence = fenceJson?.let { runCatching { PlatformNotificationInbox.fenceFromJson(JSONObject(it)) }.getOrNull() }
    val keyguard = getSystemService(Context.KEYGUARD_SERVICE) as? android.app.KeyguardManager
    val decision = PlatformHeadlessFence.decideServiceStart(
      PlatformHeadlessFence.ServiceStart(
        marker = marker,
        bindingFreshThisBoot = inbox.isActiveBindingFresh(),
        incomingScope = scope,
        incomingFence = fence,
        activeScope = inbox.activeScope(),
        activeFence = inbox.activeFence(),
        retiredScopeKeys = inbox.retiredScopeKeys(),
        credentialsAvailable = true,
        deviceLocked = keyguard?.isKeyguardLocked == true,
        actionRequiresUserPresence = false,
      ),
    )
    return !decision.fenced
  }

  override fun onDestroy() {
    running = false
    main.removeCallbacksAndMessages(null)
    if (wakeLock?.isHeld == true) wakeLock?.release()
    wakeLock = null
    onStopped?.invoke()
    if (desiredEnabled && generation == desiredGeneration.get()) {
      desiredEnabled = false
      CetusNotifications.get(this).backgroundStopped()
    }
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }
  override fun onBind(intent: Intent?): IBinder? = null

  companion object {
    private const val NOTIFICATION_ID = 6844
    @Volatile internal var running = false
      private set
    @Volatile private var desiredEnabled = false
    private val desiredGeneration = AtomicLong(0)
    internal var onStopped: (() -> Unit)? = null
    private val requests = ConcurrentHashMap<String, (Result<Map<String, Boolean>>) -> Unit>()

    internal fun sync(context: Context, enabled: Boolean, names: List<String>, complete: (Result<Map<String, Boolean>>) -> Unit) {
      if (!enabled) {
        stop(context)
        complete(Result.success(mapOf("enabled" to false, "running" to false)))
        return
      }
      val id = UUID.randomUUID().toString()
      val requestGeneration = desiredGeneration.incrementAndGet()
      desiredEnabled = true
      requests[id] = complete
      try {
        val intent = Intent(context, CetusBackgroundService::class.java)
          .putExtra("requestId", id).putExtra("generation", requestGeneration).putStringArrayListExtra("hostNames", ArrayList(names.take(32).map { it.take(128) }))
        // Auto-attach the CURRENT durable binding so a user-initiated start on a
        // configured install is not mistaken for a stale untagged task. Unconfigured
        // installs have no active scope, so they keep the legacy no-extra path.
        val inbox = PlatformNotificationInbox.get(context)
        val activeScope = inbox.activeScope()
        val activeFence = inbox.activeFence()
        if (activeScope != null && activeFence != null) {
          intent.putExtra("platformScopeJson", PlatformNotificationInbox.scopeToJson(activeScope).toString())
          intent.putExtra("platformFenceJson", PlatformNotificationInbox.fenceToJson(activeFence).toString())
        }
        // Durable marker + freshness so the JS headless task can run the SAME fail-closed
        // decision (decideHeadlessStartFromTaskData) even though it cannot read the inbox.
        val marker = inbox.profileMarker()
        intent.putExtra("platformMarker", marker.name)
        intent.putExtra("platformConfigured", if (marker == PlatformNotificationInbox.ProfileMarker.UNCONFIGURED) "0" else "1")
        intent.putExtra("platformBindingFresh", if (inbox.isActiveBindingFresh()) "1" else "0")
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
        Handler(Looper.getMainLooper()).postDelayed({
          requests.remove(id)?.invoke(Result.failure(IllegalStateException("Background service start timed out")))
        }, 8_000)
      } catch (error: Exception) {
        requests.remove(id)?.invoke(Result.failure(error))
      }
    }

    internal fun stop(context: Context) {
      desiredEnabled = false
      desiredGeneration.incrementAndGet()
      running = false
      context.stopService(Intent(context, CetusBackgroundService::class.java))
      onStopped?.invoke()
    }
  }
}
