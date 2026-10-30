package dev.dshmobile.nativemod

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import java.util.Locale

/** Settings navigation only. No persisted grant, toggle inference, or service startup. */
internal class VendorBackgroundSettings(private val context: Context) {
  fun getGuide(): Map<String, String> = mapOf("manufacturer" to Build.MANUFACTURER, "brand" to Build.BRAND)

  fun openStep(step: String) {
    require(step in setOf("autostart", "battery", "app_details")) { "Unknown background guide step" }
    val names = "${Build.MANUFACTURER} ${Build.BRAND}".lowercase(Locale.ROOT)
    val xiaomi = listOf("xiaomi", "redmi", "poco").any { names.contains(it) }
    val candidates = mutableListOf<Intent>()
    if (xiaomi && step == "autostart") {
      candidates += Intent().setComponent(ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"))
    }
    if (xiaomi && step == "battery") {
      candidates += Intent().setComponent(ComponentName("com.miui.powerkeeper", "com.miui.powerkeeper.ui.HiddenAppsConfigActivity"))
        .putExtra("package_name", context.packageName)
        .putExtra("package_label", context.applicationInfo.loadLabel(context.packageManager).toString())
    }
    // Other ROMs use the accompanying manual paths instead of assuming private activities.
    candidates += Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
    if (step == "battery") candidates += Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
    candidates += Intent(Settings.ACTION_SETTINGS)
    for (candidate in candidates) {
      if (launchIfAvailable(candidate)) return
    }
    throw IllegalStateException("No accessible system settings page is available")
  }

  private fun launchIfAvailable(intent: Intent): Boolean {
    return runCatching {
      val info = context.packageManager.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo
        ?: return false
      if (!info.exported || !info.enabled || !info.applicationInfo.enabled) return false
      val requiredPermission = info.permission
      if (!requiredPermission.isNullOrBlank() && context.checkSelfPermission(requiredPermission) != PackageManager.PERMISSION_GRANTED) return false
      // Pin an implicit resolution to the exact component that passed the checks.
      intent.component = ComponentName(info.packageName, info.name)
      context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      true
    }.getOrDefault(false)
  }
}
