package dev.dshmobile.nativemod

/** Security gates exercised without Android framework mocks or real permission grants. */
object NotificationActionPolicyTest {
  @JvmStatic fun main(args: Array<String>) {
    val token = "gLMYE3ucDOA8JGdCVUvOlBi_QdsymdvtBr7faIZG-Kw"
    var passed = 0
    fun test(name: String, assertion: () -> Boolean) {
      check(assertion()) { name }
      passed++
      println("PASS $name")
    }
    test("a live generated-size notification capability is accepted") {
      NotificationActionPolicy.valid(token, token, 2000, 1000)
    }
    test("knowing notification identity does not substitute for its capability") {
      !NotificationActionPolicy.valid(token, "approval:host:binding:pending", 2000, 1000)
    }
    test("one changed capability byte is rejected") {
      !NotificationActionPolicy.valid(token, token.dropLast(1) + "x", 2000, 1000)
    }
    test("expiry boundary rejects a previously valid action") {
      !NotificationActionPolicy.valid(token, token, 2000, 2000)
    }
    test("an empty/corrupt stored capability cannot authorize an action") {
      !NotificationActionPolicy.valid("", "", 2000, 1000)
    }
    test("lock screen blocks approval and question choices") {
      !NotificationActionPolicy.isQuickActionAllowed("allow", true) &&
        !NotificationActionPolicy.isQuickActionAllowed("reject", true) &&
        !NotificationActionPolicy.isQuickActionAllowed("choice:0", true)
    }
    test("local emergency stop remains possible while locked") {
      NotificationActionPolicy.isQuickActionAllowed("stop", true)
    }
    test("content click may launch the Activity for normal system unlock") {
      NotificationActionPolicy.isQuickActionAllowed("open", true)
    }
    test("unlock allows the live action to reach JS revalidation") {
      NotificationActionPolicy.isQuickActionAllowed("allow", false)
    }
    test("actionable notifications require an explicit bounded content revision") {
      !NotificationActionPolicy.validRevision(null) && !NotificationActionPolicy.validRevision("") &&
        !NotificationActionPolicy.validRevision(" ") && !NotificationActionPolicy.validRevision("a".repeat(129)) &&
        NotificationActionPolicy.validRevision("abc123".repeat(10))
    }
    println("Native notification policy: $passed passed")
  }
}
