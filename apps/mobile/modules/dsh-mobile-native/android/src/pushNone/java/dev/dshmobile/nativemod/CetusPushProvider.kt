package dev.dshmobile.nativemod

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.IBinder

@Suppress("UNUSED_PARAMETER")
internal object CetusPushProvider {
  @Suppress("DEPRECATION")
  fun status(context: Context): String = if (runCatching {
    context.packageManager.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
      .metaData?.getBoolean("dev.dshmobile.nativemod.PUSH_REQUESTED") == true
  }.getOrDefault(false)) "notConfigured" else "unsupported"
  fun requestToken(context: Context, complete: (String?) -> Unit) = complete(null)
  fun deleteToken(context: Context, complete: (Boolean) -> Unit) = complete(false)
  fun stopAutoInit(context: Context) = Unit
}

/** The manifest entry is disabled in SDK-free builds. */
class CetusFcmMessagingService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null
}
