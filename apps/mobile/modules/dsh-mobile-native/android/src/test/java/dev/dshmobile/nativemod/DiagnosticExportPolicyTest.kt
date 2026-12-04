package dev.dshmobile.nativemod

internal object DiagnosticExportPolicyTest {
  @JvmStatic fun main(args: Array<String>) {
    var passed = 0
    fun test(name: String, body: () -> Unit) { body(); passed++; println("PASS $name") }
    fun bundle(event: Map<String, Any?>? = null): Map<String, Any?> = mapOf(
      "schemaVersion" to 2, "elapsedMs" to 123L, "droppedEvents" to 0,
      "sources" to mapOf("runtime" to "available", "system" to "available", "notifications" to "timeout", "control" to "unavailable"),
      "facts" to mapOf("app" to mapOf("version" to "0.5.3", "platform" to "android"), "connection" to mapOf("phase" to "ready", "generation" to 3),
        "system" to mapOf("apiLevel" to 35, "manufacturer" to "xiaomi", "deviceLocked" to false), "notifications" to emptyMap<String, Any?>(), "control" to emptyMap<String, Any?>()),
      "events" to listOfNotNull(event),
    )
    val event = mapOf<String, Any?>("sequence" to 1, "elapsedMs" to 12, "category" to "rpc", "code" to "settled", "resultCode" to "timeout", "stage" to "awaiting-response", "queueCount" to 2, "dispatchState" to "unknown")
    test("bounded scalar-only diagnostic bundle is accepted") { check(DiagnosticExportPolicy.validate(bundle(event))) }
    test("JSONObject Int Long and integral Double numeric representations agree") {
      val base = bundle(event)
      check(DiagnosticExportPolicy.validate(base + ("schemaVersion" to 2L)))
      check(DiagnosticExportPolicy.validate(base + ("elapsedMs" to 123.0)))
      check(DiagnosticExportPolicy.validate(bundle(event + ("generation" to 9007199254740991L))))
      check(DiagnosticExportPolicy.validate(bundle(event + ("generation" to 9007199254740991.0))))
      for (phase in listOf("waiting_authorization", "waiting_system_permission", "waiting_unlock", "waiting_confirmation", "waiting_continuation", "paused_user", "succeeded", "expired", "accepted", "waiting", "settled")) {
        check(DiagnosticExportPolicy.validate(bundle(event + ("phase" to phase))))
      }
    }
    test("identifiers and arbitrary root content are rejected") {
      for (key in listOf("hostname", "hostId", "id", "ip", "url", "token", "history", "logs", "nodes", "result", "input")) {
        check(!DiagnosticExportPolicy.validate(bundle() + (key to "PRIVATE")))
        check(!DiagnosticExportPolicy.validate(bundle(event + (key to "PRIVATE"))))
      }
    }
    test("fixed event categories, codes, stages and result codes cannot carry arbitrary text") {
      for (key in listOf("category", "code", "stage", "resultCode", "phase", "scope", "effect", "verification", "dispatchState", "outcome")) {
        check(!DiagnosticExportPolicy.validate(bundle(event + (key to "PRIVATE-token-url"))))
      }
      for (code in listOf("ok", "timeout", "cancelled", "queue_full", "not_ready", "closed", "invalid", "remote_error")) {
        check(DiagnosticExportPolicy.validate(bundle(event + ("resultCode" to code))))
      }
    }
    test("numeric and type bounds reject nonfinite, negative, fractional or string counts") {
      for (value in listOf(-1, 0.5, Double.NaN, Double.POSITIVE_INFINITY, "1", true, 1_000_001)) {
        check(!DiagnosticExportPolicy.validate(bundle(event + ("queueCount" to value))))
      }
      check(!DiagnosticExportPolicy.validate(bundle(event + ("durationMs" to 86_400_001))))
      check(!DiagnosticExportPolicy.validate(bundle(event + ("generation" to 9007199254740992L))))
    }
    test("version text and manufacturer are validated independently of callers") {
      val base = bundle()
      @Suppress("UNCHECKED_CAST") val facts = base["facts"] as Map<String, Any?>
      val badVersion = facts + ("app" to mapOf("version" to "0.5.3-private-token"))
      val badManufacturer = facts + ("system" to mapOf("manufacturer" to "PRIVATE"))
      val badControl = facts + ("control" to mapOf("result" to mapOf("input" to "PRIVATE")))
      for (invalid in listOf(badVersion, badManufacturer, badControl)) {
        check(!DiagnosticExportPolicy.validate(base + ("facts" to invalid)))
      }
    }
    test("missing required sections and excessive event counts fail closed") {
      check(!DiagnosticExportPolicy.validate(bundle() - "facts"))
      check(!DiagnosticExportPolicy.validate(bundle() + ("sources" to mapOf("runtime" to "available"))))
      for (schema in listOf(1, 3, "2", true)) check(!DiagnosticExportPolicy.validate(bundle() + ("schemaVersion" to schema)))
      check(DiagnosticExportPolicy.validate(bundle() + ("events" to List(200) { event })))
      check(!DiagnosticExportPolicy.validate(bundle() + ("events" to List(201) { event })))
    }
    @Suppress("UNCHECKED_CAST")
    fun withFact(section: String, fields: Map<String, Any?>): Map<String, Any?> {
      val base = bundle()
      val facts = base["facts"] as Map<String, Any?>
      return base + ("facts" to (facts + (section to fields)))
    }
    test("schema 2 connection and event transport facts accept only fixed enums") {
      check(DiagnosticExportPolicy.SCHEMA_VERSION == 2)
      for (transport in listOf("lan", "relay", "tailnet")) {
        for (reason in listOf("lan_timeout", "lan_failed", "relay_timeout", "relay_failed")) {
          val fields = mapOf("transport" to transport, "fallbackReason" to reason)
          check(DiagnosticExportPolicy.validate(withFact("connection", fields)))
          check(DiagnosticExportPolicy.validate(bundle(event + fields + ("code" to "network"))))
        }
      }
      for (key in listOf("transport", "fallbackReason")) {
        for (invalid in listOf("PRIVATE-url-token", "", false, 0, null)) {
          check(!DiagnosticExportPolicy.validate(withFact("connection", mapOf(key to invalid))))
          check(!DiagnosticExportPolicy.validate(bundle(event + (key to invalid))))
        }
      }
    }
    test("schema 2 connection and event timing facts enforce the same one day bound") {
      for (key in listOf("connectDurationMs", "roundTripMs")) {
        for (valid in listOf(0, 86_400_000, 86_400_000L, 86_400_000.0)) {
          check(DiagnosticExportPolicy.validate(withFact("connection", mapOf(key to valid))))
          check(DiagnosticExportPolicy.validate(bundle(event + (key to valid))))
        }
        for (invalid in listOf(-1, 86_400_001, 0.5, Double.NaN, Double.POSITIVE_INFINITY, "12", true, null)) {
          check(!DiagnosticExportPolicy.validate(withFact("connection", mapOf(key to invalid))))
          check(!DiagnosticExportPolicy.validate(bundle(event + (key to invalid))))
        }
      }
    }
    test("system network facts are optional booleans and cannot expose network metadata") {
      for (available in listOf(true, false)) for (blocked in listOf(true, false)) {
        check(DiagnosticExportPolicy.validate(withFact("system", mapOf("networkAvailable" to available, "networkBlocked" to blocked))))
      }
      for (key in listOf("networkAvailable", "networkBlocked")) {
        for (invalid in listOf("true", 1, null, mapOf("ssid" to "PRIVATE"))) {
          check(!DiagnosticExportPolicy.validate(withFact("system", mapOf(key to invalid))))
        }
        check(!DiagnosticExportPolicy.validate(bundle(event + (key to true))))
      }
      for (section in listOf("connection", "system")) for (key in listOf("network", "ssid", "ip", "url", "hostname", "error")) {
        check(!DiagnosticExportPolicy.validate(withFact(section, mapOf(key to "PRIVATE"))))
      }
    }
    test("destination permits only a clean content authority from the system picker") {
      check(DiagnosticExportPolicy.safeDestination("content", "com.android.externalstorage.documents", null, null))
      check(!DiagnosticExportPolicy.safeDestination("file", null, null, null))
      check(!DiagnosticExportPolicy.safeDestination("https", "example.test", null, null))
      check(!DiagnosticExportPolicy.safeDestination("content", "user@provider", null, null))
      check(!DiagnosticExportPolicy.safeDestination("content", "provider", "query", null))
      check(!DiagnosticExportPolicy.safeDestination("content", "provider", null, "fragment"))
      check(!DiagnosticExportPolicy.safeDestination("content", "", null, null))
    }
    println("Native diagnostic export policy tests: $passed passed")
  }
}
