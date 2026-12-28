package dev.dshmobile.nativemod

import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import java.util.UUID

/** Never persisted. Neither a tap nor a service intent can recreate an expired connection. */
internal class PersonalNotices {
  private val seen = linkedSetOf<String>()
  private val visible = linkedMapOf<String, Pair<String, Long>>()
  var enabled = false
  fun show(digest: String, token: String, now: Long): Boolean {
    require(digest.matches(DIGEST))
    if (!enabled || !seen.add(digest)) return false
    if (seen.size > 256) seen.remove(seen.first())
    visible.entries.removeAll { it.value.second <= now }
    if (visible.size >= 16) return false
    visible[digest] = token to now + TTL
    return true
  }

  fun dismiss(digest: String): String? {
    require(digest.matches(DIGEST))
    return visible.remove(digest)?.first
  }

  fun take(token: String, now: Long): Boolean {
    val entry = visible.entries.firstOrNull { it.value.first == token } ?: return false
    val expires = checkNotNull(visible.remove(entry.key)).second
    return enabled && expires > now
  }

  fun clear() = visible.values.map { it.first }.also { visible.clear() }

  companion object {
    const val TTL = 120_000L
    private val DIGEST = Regex("[A-Za-z0-9_-]{43}")
  }
}

/** All notification and service state is owned by the main thread. A network retirement invalidates it immediately. */
internal class PersonalAlerts(private val context: Context, private val current: () -> Boolean) {
  private val notices = PersonalNotices()
  private val manager = context.getSystemService(NotificationManager::class.java)
  private val main = Handler(Looper.getMainLooper())
  private var service: PersonalOnlineService? = null
  private var request: String? = null
  private var completion: ((String) -> Unit)? = null
  @Volatile private var retired = false

  private fun valid() = !retired && current()
  private fun granted() = NotificationManagerCompat.from(context).areNotificationsEnabled() &&
    (Build.VERSION.SDK_INT < 26 || (manager.getNotificationChannel(CHANNEL)?.importance ?: 0) > NotificationManager.IMPORTANCE_NONE)

  fun configure(mode: String, complete: (String) -> Unit) {
    require(mode == "off" || mode == "online" || mode == "background")
    if (mode == "off") { stop(); complete("off"); return }
    if (!valid()) { complete("unavailable"); return }
    if (Build.VERSION.SDK_INT >= 26) {
      manager.createNotificationChannel(NotificationChannel(CHANNEL, "个人连接提醒", NotificationManager.IMPORTANCE_LOW).apply {
        lockscreenVisibility = NotificationCompat.VISIBILITY_SECRET
      })
    }
    if (!granted()) { stop(); complete("denied"); return }
    if (active !== this) active?.stop()
    active = this
    notices.enabled = true
    if (mode == "online") { stopService(); complete("online"); return }
    if (service != null) { complete("background"); return }
    stopService()
    val token = UUID.randomUUID().toString()
    request = token
    completion = complete
    try {
      val intent = Intent(context, PersonalOnlineService::class.java).setAction(token)
      if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
      main.postDelayed({ if (request == token && service == null) stopService() }, 4500)
    } catch (_: Exception) { stopService() }
  }

  fun start(instance: PersonalOnlineService, token: String?): Boolean {
    if (token == null || token != request || !valid() || !granted() || service != null) return false
    return try {
      val notification = base().setContentTitle("Cetus 正在保持个人连接").setOngoing(true)
        .setContentText("返回应用可停止后台保持").setOnlyAlertOnce(true).build()
      ServiceCompat.startForeground(instance, FOREGROUND_ID, notification,
        if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0)
      service = instance
      completion?.invoke("background")
      completion = null
      true
    } catch (_: Exception) { stopService(); false }
  }

  fun serviceEnded(instance: PersonalOnlineService) {
    if (service === instance) service = null
  }

  private fun stopService() {
    request = null
    completion?.invoke("restricted")
    completion = null
    service?.let {
      ServiceCompat.stopForeground(it, ServiceCompat.STOP_FOREGROUND_REMOVE)
      it.stopSelf()
    }
    service = null
  }

  private fun base() = NotificationCompat.Builder(context, CHANNEL)
    .setSmallIcon(R.drawable.ic_cetus_notification).setVisibility(NotificationCompat.VISIBILITY_SECRET)
    .setLocalOnly(true).setSilent(true)

  fun publish(digest: String, action: String, foreground: Boolean) {
    if (active !== this || !notices.enabled) return
    if (!valid() || !granted()) { stop(); return }
    when (action) {
      "clear" -> clear()
      "dismiss" -> notices.dismiss(digest)?.let(::cancel)
      "show" -> {
        if (foreground) return
        val token = UUID.randomUUID().toString()
        if (!notices.show(digest, token, SystemClock.elapsedRealtime())) return
        val intent = Intent(context, PersonalAlertTapActivity::class.java).setAction(token)
        val pending = PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT)
        val notification = base().setContentTitle("Cetus 有新的个人动态").setContentText("打开应用查看当前连接")
          .setContentIntent(pending).setAutoCancel(true).setTimeoutAfter(PersonalNotices.TTL).build()
        if (valid()) manager.notify("cetus-personal:$token", ALERT_ID, notification)
      }
      else -> error("unknown personal alert action")
    }
  }

  fun take(token: String) = valid() && granted() && notices.take(token, SystemClock.elapsedRealtime())

  private fun cancel(token: String) = manager.cancel("cetus-personal:$token", ALERT_ID)
  private fun clear() = notices.clear().forEach(::cancel)
  private fun stop() {
    notices.enabled = false
    stopService()
    clear()
    if (active === this) active = null
  }

  fun retire() {
    retired = true
    main.post { stop() }
  }

  companion object {
    private const val FOREGROUND_ID = 6880
    private const val ALERT_ID = 6881
    private const val CHANNEL = "cetus_personal_online_v1"
    var active: PersonalAlerts? = null
      private set
    fun stopForSwitch() { active?.stop() }
  }
}

class PersonalOnlineService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (PersonalAlerts.active?.start(this, intent?.action) != true) stopSelfResult(startId)
    return START_NOT_STICKY
  }
  override fun onDestroy() {
    PersonalAlerts.active?.serviceEnded(this)
    super.onDestroy()
  }
}

/** No target data or navigation authority enters the Intent. Only the already open, verified page may resume. */
class PersonalAlertTapActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    try {
      val token = intent?.action ?: return
      if (PersonalAlerts.active?.take(token) != true) return
      packageManager.getLaunchIntentForPackage(packageName)?.let { startActivity(it.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)) }
    } finally { finish() }
  }
}
