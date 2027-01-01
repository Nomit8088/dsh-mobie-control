package dev.dshmobile.nativemod

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.os.Handler
import android.os.Looper
import androidx.core.content.FileProvider
import java.io.File
import java.util.UUID

internal object OutcomeShare {
  private const val RETENTION_MS = 15L * 60 * 1000

  fun open(activity: Activity, token: String, name: String, mime: String) {
    require(UUID.fromString(token).toString() == token && name.length in 1..180 && name != "." && name != ".." &&
      name.none { it.isISOControl() || it == '/' || it == '\\' } && mime.matches(Regex("[a-z0-9.+-]+/[a-z0-9.+-]+")))
    val root = File(activity.cacheDir.canonicalFile, "cetus-share")
    val item = File(root, token)
    require(item.canonicalFile == item && item.isFile && item.length() <= 32L * 1024 * 1024)
    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.FileSystemFileProvider", item, name)
    val send = Intent(Intent.ACTION_SEND).apply {
      type = mime
      putExtra(Intent.EXTRA_STREAM, uri)
      clipData = ClipData.newRawUri(name, uri)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    activity.startActivity(Intent.createChooser(send, "分享文件"))
    Handler(Looper.getMainLooper()).postDelayed({ item.delete() }, RETENTION_MS)
    val cutoff = System.currentTimeMillis() - RETENTION_MS
    root.listFiles()?.filter { it.isFile && it.lastModified() < cutoff }?.forEach { it.delete() }
  }
}
