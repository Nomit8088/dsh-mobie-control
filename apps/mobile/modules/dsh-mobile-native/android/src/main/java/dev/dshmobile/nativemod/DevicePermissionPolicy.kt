package dev.dshmobile.nativemod

/** Runtime permission facts only; no source grants or resource authority live here. */
internal data class DevicePermissionFact(val granted: Boolean, val canAskAgain: Boolean)
internal data class DeviceSystemPermission(val status: String, val canAskAgain: Boolean) {
  fun value(id: String): Map<String, Any> = mapOf("id" to id, "status" to status, "canAskAgain" to canAskAgain)
}
internal data class DevicePermissionSettingsTarget(val action: String, val packageExtra: String? = null, val uri: String? = null)

/** Kept Android-free so request decisions and navigation targets have executable JVM coverage. */
internal object DevicePermissionPolicy {
  fun mediaPermissions(apiLevel: Int): Array<String> = when {
    apiLevel < 33 -> arrayOf("android.permission.READ_EXTERNAL_STORAGE")
    apiLevel < 34 -> arrayOf("android.permission.READ_MEDIA_IMAGES", "android.permission.READ_MEDIA_VIDEO")
    else -> arrayOf("android.permission.READ_MEDIA_IMAGES", "android.permission.READ_MEDIA_VIDEO", "android.permission.READ_MEDIA_VISUAL_USER_SELECTED")
  }

  fun summarize(status: String, facts: List<DevicePermissionFact>): DeviceSystemPermission {
    val actual = status.takeIf { it in setOf("granted", "partial", "denied") } ?: "unknown"
    return DeviceSystemPermission(actual, actual in setOf("denied", "partial") && facts.any { !it.granted && it.canAskAgain })
  }

  fun ensure(current: DeviceSystemPermission, request: (done: () -> Unit) -> Unit, actualStatus: () -> String, complete: (Boolean) -> Unit) {
    if (current.status !in setOf("denied", "partial") || !current.canAskAgain) {
      complete(current.status == "granted" || current.status == "partial")
      return
    }
    request { val actual = actualStatus(); complete(actual == "granted" || actual == "partial") }
  }

  fun settingsTargets(capabilityId: String, packageName: String): List<DevicePermissionSettingsTarget> = when (capabilityId) {
    "screen" -> listOf(DevicePermissionSettingsTarget("android.settings.ACCESSIBILITY_SETTINGS"))
    "media", "calendar" -> listOf(
      // OEMs may expose this permission-controller action; a resolver/security failure uses the public fallback.
      DevicePermissionSettingsTarget("android.intent.action.MANAGE_APP_PERMISSIONS", packageExtra = packageName),
      DevicePermissionSettingsTarget("android.settings.APPLICATION_DETAILS_SETTINGS", uri = "package:$packageName"),
    )
    else -> throw IllegalArgumentException("unsupported device permission settings")
  }
}
