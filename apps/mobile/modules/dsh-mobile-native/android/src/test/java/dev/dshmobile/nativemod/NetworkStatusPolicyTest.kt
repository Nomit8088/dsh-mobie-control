package dev.dshmobile.nativemod

internal object NetworkStatusPolicyTest {
  @JvmStatic fun main(args: Array<String>) {
    var passed = 0
    fun test(name: String, body: () -> Unit) { body(); passed++; println("PASS $name") }
    test("unknown before a successful initial read stays absent") {
      val policy = NetworkStatusPolicy<String>()
      check(policy.facts().isEmpty())
      policy.start()
      check(policy.facts().isEmpty())
    }
    test("initial default absence is available false with blocked unknown") {
      val policy = NetworkStatusPolicy<String>()
      val token = policy.start()
      policy.seed(token, null)
      check(policy.facts() == mapOf("networkAvailable" to false))
    }
    test("initial default presence never assumes unblocked before callback") {
      val policy = NetworkStatusPolicy<String>()
      val token = policy.start()
      policy.seed(token, "wifi")
      check(policy.facts() == mapOf("networkAvailable" to true))
      policy.onAvailable(token, "wifi")
      check(policy.facts() == mapOf("networkAvailable" to true))
      policy.onBlocked(token, "wifi", false)
      check(policy.facts() == mapOf("networkAvailable" to true, "networkBlocked" to false))
    }
    test("network replacement clears blocked and rejects old lost and blocked callbacks") {
      val policy = NetworkStatusPolicy<String>()
      val token = policy.start()
      policy.onAvailable(token, "wifi")
      policy.onBlocked(token, "wifi", true)
      policy.onAvailable(token, "cellular")
      check(policy.facts() == mapOf("networkAvailable" to true))
      policy.onLost(token, "wifi")
      policy.onBlocked(token, "wifi", true)
      check(policy.facts() == mapOf("networkAvailable" to true))
      policy.onBlocked(token, "cellular", false)
      check(policy.facts() == mapOf("networkAvailable" to true, "networkBlocked" to false))
    }
    test("a live handover notifies once even when the public booleans do not change") {
      val policy = NetworkStatusPolicy<String>()
      val token = policy.start()
      policy.seed(token, "wifi")
      val before = policy.facts()
      check(!policy.onAvailable(token, "wifi"))
      check(policy.onAvailable(token, "cellular"))
      check(policy.facts() == before)
      check(!policy.onAvailable(token, "cellular") && !policy.onLost(token, "wifi"))
      check(policy.onBlocked(token, "cellular", false) && !policy.onBlocked(token, "cellular", false))
      check(policy.onLost(token, "cellular") && !policy.onLost(token, "cellular"))
      policy.stop()
      check(!policy.onAvailable(token, "wifi"))
    }
    test("current lost clears blocked and late blocked cannot revive a lost network") {
      val policy = NetworkStatusPolicy<String>()
      val token = policy.start()
      policy.onAvailable(token, "wifi")
      policy.onBlocked(token, "wifi", true)
      policy.onLost(token, "wifi")
      policy.onBlocked(token, "wifi", false)
      check(policy.facts() == mapOf("networkAvailable" to false))
    }
    test("callbacks for unobserved networks cannot change known state") {
      val policy = NetworkStatusPolicy<String>()
      val token = policy.start()
      policy.onBlocked(token, "wifi", false)
      policy.onLost(token, "wifi")
      check(policy.facts().isEmpty())
    }
    test("an initial read cannot overwrite a delivered callback") {
      val policy = NetworkStatusPolicy<String>()
      val token = policy.start()
      policy.onAvailable(token, "cellular")
      policy.onBlocked(token, "cellular", true)
      policy.seed(token, "wifi")
      check(policy.facts() == mapOf("networkAvailable" to true, "networkBlocked" to true))
    }
    test("stopped registration ignores late callbacks and clears every fact") {
      val policy = NetworkStatusPolicy<String>()
      val token = policy.start()
      policy.onAvailable(token, "wifi")
      policy.stop()
      policy.onAvailable(token, "cellular")
      policy.onBlocked(token, "wifi", false)
      policy.onLost(token, "wifi")
      policy.seed(token, "wifi")
      check(policy.facts().isEmpty())
    }
    test("replacement registration rejects every callback and seed from its predecessor") {
      val policy = NetworkStatusPolicy<String>()
      val old = policy.start()
      policy.onAvailable(old, "wifi")
      val current = policy.start()
      policy.onAvailable(current, "cellular")
      policy.onBlocked(current, "cellular", true)
      policy.onAvailable(old, "wifi")
      policy.onLost(old, "cellular")
      policy.onBlocked(old, "cellular", false)
      policy.seed(old, null)
      check(policy.facts() == mapOf("networkAvailable" to true, "networkBlocked" to true))
    }
    test("duplicate availability for the same network retains a real blocked callback") {
      val policy = NetworkStatusPolicy<String>()
      val token = policy.start()
      policy.onAvailable(token, "wifi")
      policy.onBlocked(token, "wifi", true)
      policy.onAvailable(token, "wifi")
      check(policy.facts() == mapOf("networkAvailable" to true, "networkBlocked" to true))
    }
    println("Native network status policy tests: $passed passed")
  }
}
