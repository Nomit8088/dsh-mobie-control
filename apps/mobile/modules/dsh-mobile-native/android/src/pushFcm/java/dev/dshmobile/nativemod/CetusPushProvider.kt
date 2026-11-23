package dev.dshmobile.nativemod

import android.content.Context
import android.content.Intent
import android.os.Build
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailabilityLight
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

internal object CetusPushProvider {
  fun status(context: Context): String {
    if (Build.VERSION.SDK_INT < 26) return "unsupported"
    if (runCatching { FirebaseApp.getInstance() }.getOrNull() == null) return "notConfigured"
    if (GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(context) != ConnectionResult.SUCCESS)
      return "playServicesUnavailable"
    return "available"
  }

  fun requestToken(context: Context, complete: (String?) -> Unit) {
    val task = runCatching {
      FirebaseMessaging.getInstance().apply { isAutoInitEnabled = true }.token
    }.getOrNull()
    if (task == null) complete(null)
    else task.addOnCompleteListener { complete(if (it.isSuccessful) it.result else null) }
  }

  fun deleteToken(context: Context, complete: (Boolean) -> Unit) {
    val task = runCatching {
      FirebaseMessaging.getInstance().apply { isAutoInitEnabled = false }.deleteToken()
    }.getOrNull()
    if (task == null) complete(false)
    else task.addOnCompleteListener { complete(it.isSuccessful) }
  }

  fun stopAutoInit(context: Context) {
    runCatching { FirebaseMessaging.getInstance().isAutoInitEnabled = false }
  }
}

/** The SDK invokes this service in the application's process, without starting React Native. */
class CetusFcmMessagingService : FirebaseMessagingService() {
  override fun handleIntent(intent: Intent) {
    // Firebase's base class automatically displays notification payloads before calling
    // onMessageReceived. Reject both forms of its notification flag before that dispatch.
    val data = intent.extras
    if (data?.getString("gcm.n.e") == "1" || data?.getString("gcm.notification.e") == "1") return
    super.handleIntent(intent)
  }

  override fun onMessageReceived(message: RemoteMessage) {
    if (message.notification == null) CetusPushNotifications.get(this).receive(message.data)
  }

  override fun onNewToken(token: String) {
    CetusPushNotifications.get(this).tokenRotated(token)
  }
}
