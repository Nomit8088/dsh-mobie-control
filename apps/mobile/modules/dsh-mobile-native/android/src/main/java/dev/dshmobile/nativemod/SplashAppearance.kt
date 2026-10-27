package dev.dshmobile.nativemod

import android.app.UiModeManager
import android.content.Context
import android.os.Build
import android.util.Log
import androidx.appcompat.app.AppCompatDelegate
import java.io.IOException

/** Native startup cache, independent of JS settings hydration. All callers use the main thread. */
object SplashAppearance {
  private const val PREFERENCES = "dsh_splash_appearance"
  private const val MODE_KEY = "mode"
  private var persistedMode: String? = null
  private var appliedMode: String? = null

  /** Called by MainApplication before React or an Activity is created. */
  @JvmStatic
  fun restore(context: Context) {
    try {
      val mode = savedMode(context)
      persistedMode = mode
      applyMode(context, mode)
    } catch (error: Exception) {
      // A platform/OEM failure must not make the application impossible to launch.
      // A later JS sync retries because appliedMode is updated only after success.
      Log.w("SplashAppearance", "Could not restore saved splash appearance", error)
    }
  }

  /** Returns only after durable cache persistence and the platform update have completed. */
  fun sync(context: Context, mode: String) {
    require(mode == "light" || mode == "dark" || mode == "system") {
      "Splash theme must be light, dark, or system"
    }
    if (persistedMode != mode) {
      val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
      if (!preferences.edit().putString(MODE_KEY, mode).commit()) {
        throw IOException("Could not persist splash appearance")
      }
      // commit() can change the in-memory preferences even when its disk write
      // fails. Track only successful writes so a later sync retries that failure.
      persistedMode = mode
    }
    applyMode(context, mode)
  }

  private fun savedMode(context: Context): String =
    when (context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).getString(MODE_KEY, "system")) {
      "light" -> "light"
      "dark" -> "dark"
      else -> "system"
    }

  private fun applyMode(context: Context, mode: String) {
    if (appliedMode == mode) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val manager = context.getSystemService(Context.UI_MODE_SERVICE) as UiModeManager
      manager.setApplicationNightMode(
        when (mode) {
          "light" -> UiModeManager.MODE_NIGHT_NO
          "dark" -> UiModeManager.MODE_NIGHT_YES
          // In setApplicationNightMode, AUTO clears the package night override.
          // AOSP UiModeManagerService maps it to UI_MODE_NIGHT_UNDEFINED; unlike
          // setNightMode(AUTO), this follows the user's system mode/schedule.
          else -> UiModeManager.MODE_NIGHT_AUTO
        },
      )
    } else {
      // ReactActivity is an AppCompatActivity. Setting the default in Application
      // onCreate lets its attachBaseContext select cached -night resources before
      // Expo installs the splash screen, and keeps system configuration tracking.
      AppCompatDelegate.setDefaultNightMode(
        when (mode) {
          "light" -> AppCompatDelegate.MODE_NIGHT_NO
          "dark" -> AppCompatDelegate.MODE_NIGHT_YES
          else -> AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM
        },
      )
    }
    appliedMode = mode
  }
}
