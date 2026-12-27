package dev.dshmobile.nativemod

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import okhttp3.Call
import java.util.concurrent.Executors

/** Android owns this service; neither an Activity nor an Expo runtime owns the transfer. */
class UpdateDownloadService : Service() {
  private val executor = Executors.newSingleThreadExecutor()
  private val main = Handler(Looper.getMainLooper())
  private lateinit var updater: ApkUpdater
  private lateinit var notifications: NotificationManager
  @Volatile internal var activeCall: Call? = null
  @Volatile private var stopping = false
  private var wakeLock: PowerManager.WakeLock? = null
  private var wakeRenewedAt = 0L
  private var acceptedTaskId: String? = null

  override fun onCreate() {
    super.onCreate()
    updater = ApkUpdater.get(applicationContext)
    notifications = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= 26) {
      notifications.createNotificationChannel(NotificationChannel(CHANNEL_ID, "应用更新", NotificationManager.IMPORTANCE_LOW).apply {
        description = "安装包下载进度与完成提醒"
      })
    }
    updater.addListener(this) { snapshot ->
      main.post {
        if (!stopping && snapshot["status"] in listOf("downloading", "verifying")) {
          runCatching { notifications.notify(NOTIFICATION_ID, notification(snapshot)) }
          renewWakeLock()
        }
      }
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    acceptedTaskId = updater.currentSnapshot()?.get("taskId") as? String
    try {
      ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(updater.currentSnapshot()),
        if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0)
      renewWakeLock()
    } catch (error: Exception) {
      // Start restrictions/security errors must reject any waiting promise and leave recovery state.
      updater.serviceFailed(error)
      stopSelfResult(startId)
      return START_NOT_STICKY
    }
    executor.execute {
      try {
        updater.runDownload(this)
      } finally {
        main.post {
          if (!updater.hasActiveTask()) {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH)
            updater.currentSnapshot()?.let { state ->
              runCatching { notifications.notify(NOTIFICATION_ID, notification(state)) }
            }
            stopSelfResult(startId)
          }
        }
      }
    }
    // OS reclamation may recreate the service without an Intent; the manifest is persisted.
    return START_STICKY
  }

  internal fun checkRunning() {
    if (stopping || Thread.currentThread().isInterrupted || !updater.hasActiveTask()) {
      throw PinnedTransportException("ERR_UPDATE_INTERRUPTED", "Android stopped the update service; retry to resume")
    }
  }

  /** Android 15+ limits a dataSync service to six hours per day while in background. */
  override fun onTimeout(startId: Int, fgsType: Int) {
    stopping = true
    activeCall?.cancel()
    updater.serviceFailed(PinnedTransportException("ERR_UPDATE_TIMEOUT", "Android reached the background dataSync time limit; retry from the app"))
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    stopping = true
    updater.removeListener(this)
    activeCall?.cancel()
    executor.shutdownNow()
    acceptedTaskId?.let { taskId ->
      updater.serviceFailed(PinnedTransportException("ERR_UPDATE_INTERRUPTED", "Android stopped the update service; retry to resume"), taskId)
    }
    if (wakeLock?.isHeld == true) wakeLock?.release()
    wakeLock = null
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun renewWakeLock() {
    val now = SystemClock.elapsedRealtime()
    if (wakeLock == null) {
      wakeLock = (getSystemService(POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$packageName:apk-update").apply {
        setReferenceCounted(false)
      }
    }
    if (now - wakeRenewedAt >= 60_000 || wakeLock?.isHeld != true) {
      wakeLock?.acquire(10 * 60_000L)
      wakeRenewedAt = now
    }
  }

  private fun notification(snapshot: Map<String, Any?>?): Notification {
    val status = snapshot?.get("status") as? String ?: "downloading"
    val received = (snapshot?.get("receivedBytes") as? Number)?.toLong() ?: 0L
    val total = (snapshot?.get("totalBytes") as? Number)?.toLong() ?: 0L
    val (icon, title) = when (status) {
      "ready" -> R.drawable.ic_cetus_ready to "更新已下载，可安装"
      "failed" -> R.drawable.ic_cetus_failed to "更新下载未完成"
      "verifying" -> R.drawable.ic_cetus_verifying to "正在校验更新"
      else -> R.drawable.ic_cetus_download to "正在下载更新"
    }
    val text = when (status) {
      "ready" -> "点击返回应用安装更新"
      "failed" -> "点击返回应用重试下载"
      "verifying" -> "正在检查安装包完整性"
      else -> if (total > 0) "${received * 100 / total}% · ${received / 1024} / ${total / 1024} KiB" else "正在准备下载"
    }
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(icon)
      .setContentTitle(title)
      .setContentText(text)
      .setOnlyAlertOnce(true)
      .setOngoing(status == "downloading" || status == "verifying")
      .setAutoCancel(status == "ready" || status == "failed")
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .apply {
        packageManager.getLaunchIntentForPackage(packageName)?.let { launch ->
          launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
          setContentIntent(PendingIntent.getActivity(this@UpdateDownloadService, 0, launch,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
        }
        if (status == "downloading" && total > 0) setProgress(1000, (received * 1000 / total).toInt().coerceIn(0, 1000), false)
      }
      .build()
  }

  private companion object {
    const val CHANNEL_ID = "dsh-apk-updates"
    const val NOTIFICATION_ID = 6843
  }
}
