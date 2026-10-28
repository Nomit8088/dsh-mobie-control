package dev.dshmobile.nativemod

internal object DevicePermissionPolicyTest {
  @JvmStatic fun main(args: Array<String>) {
    var passed = 0
    fun test(name: String, body: () -> Unit) { body(); passed++; println("PASS $name") }
    val denied = DevicePermissionFact(false, true)
    val blocked = DevicePermissionFact(false, false)
    val granted = DevicePermissionFact(true, true)
    test("pre API 33 media uses external storage while API 33 and 34 use real media permissions") {
      check(DevicePermissionPolicy.mediaPermissions(29).toList() == listOf("android.permission.READ_EXTERNAL_STORAGE"))
      check(DevicePermissionPolicy.mediaPermissions(32).toList() == listOf("android.permission.READ_EXTERNAL_STORAGE"))
      check(DevicePermissionPolicy.mediaPermissions(33).toList() == listOf("android.permission.READ_MEDIA_IMAGES", "android.permission.READ_MEDIA_VIDEO"))
      check(DevicePermissionPolicy.mediaPermissions(34).last() == "android.permission.READ_MEDIA_VISUAL_USER_SELECTED")
    }
    test("already granted permissions never dispatch another request") {
      var calls = 0; var result: Boolean? = null
      val state = DevicePermissionPolicy.summarize("granted", listOf(granted))
      check(!state.canAskAgain)
      DevicePermissionPolicy.ensure(state, { calls++ }, { error("must not recheck through a request") }, { result = it })
      check(calls == 0 && result == true)
    }
    test("permanent refusal never dispatches an empty dialog") {
      var calls = 0; var result: Boolean? = null
      val state = DevicePermissionPolicy.summarize("denied", listOf(blocked))
      check(!state.canAskAgain)
      DevicePermissionPolicy.ensure(state, { calls++ }, { "granted" }, { result = it })
      check(calls == 0 && result == false)
    }
    test("partial access uses only missing permission re-askability") {
      check(!DevicePermissionPolicy.summarize("partial", listOf(granted, blocked)).canAskAgain)
      check(DevicePermissionPolicy.summarize("partial", listOf(granted, denied)).canAskAgain)
      var calls = 0; var result: Boolean? = null
      DevicePermissionPolicy.ensure(DevicePermissionPolicy.summarize("partial", listOf(granted, blocked)), { calls++ }, { "denied" }, { result = it })
      check(calls == 0 && result == true)
    }
    test("re-askable permission waits for callback and reports actual state afterward") {
      var callback: (() -> Unit)? = null; var result: Boolean? = null; var actual = "denied"
      DevicePermissionPolicy.ensure(DevicePermissionPolicy.summarize("denied", listOf(denied)), { callback = it }, { actual }, { result = it })
      check(callback != null && result == null)
      actual = "partial"; callback!!.invoke(); check(result == true)
    }
    test("cancelled or denied request does not claim success") {
      var result: Boolean? = null
      DevicePermissionPolicy.ensure(DevicePermissionPolicy.summarize("denied", listOf(denied)), { it() }, { "denied" }, { result = it })
      check(result == false)
    }
    test("unknown permission metadata never starts a request") {
      var calls = 0; var result: Boolean? = null
      val state = DevicePermissionPolicy.summarize("invalid", listOf(denied))
      check(state.status == "unknown" && !state.canAskAgain)
      DevicePermissionPolicy.ensure(state, { calls++ }, { "granted" }, { result = it })
      check(calls == 0 && result == false)
    }
    test("permission settings always target this app with a public details fallback") {
      for (id in listOf("media", "calendar")) {
        val targets = DevicePermissionPolicy.settingsTargets(id, "dev.dshmobile")
        check(targets[0].packageExtra == "dev.dshmobile")
        check(targets.last().action == "android.settings.APPLICATION_DETAILS_SETTINGS")
        check(targets.last().uri == "package:dev.dshmobile")
        check(targets.none { it.action.contains("ALL_FILES") })
      }
    }
    test("screen settings open accessibility and unknown capabilities cannot navigate") {
      val target = DevicePermissionPolicy.settingsTargets("screen", "dev.dshmobile").single()
      check(target.action == "android.settings.ACCESSIBILITY_SETTINGS" && target.packageExtra == null)
      check(runCatching { DevicePermissionPolicy.settingsTargets("files", "dev.dshmobile") }.exceptionOrNull() is IllegalArgumentException)
    }
    println("Native permission behavior tests: $passed passed")
  }
}
