package dev.dshmobile.nativemod

/** Fake monotonic clock/looper exercises the production scheduler and the actual native guard. */
internal object DeviceActionVerificationTest {
  private class Harness(val kind: String = "text_readback", val dispatchedAt: Long = 0) {
    var now = 0L
    var lastEvent = 0L
    var authorize: () -> Unit = {}
    var duringSample: () -> Unit = {}
    var matches: Boolean? = true
    var ready = true
    var changed: Boolean? = true
    var samples = 0
    var disposed = 0
    var completions = 0
    var result: Map<String, Any?>? = null
    var failure: Throwable? = null
    val queue = mutableListOf<Pair<Long, () -> Unit>>()
    val observation = mapOf<String, Any?>("observationId" to "new-observation", "packageName" to "allowed.app", "nodes" to emptyList<Any>())
    val verifier = DeviceActionVerification(kind, { now }, { lastEvent }, { authorize() }, { delay, tick ->
      check(delay in 1..DeviceActionVerification.POLL_MS)
      queue.add((now + delay) to tick)
    }, {
      samples++; duringSample()
      DeviceActionVerification.Sample(observation, matches, changed, ready)
    }, { disposed++ }, { value, error -> completions++; result = value; failure = error }, dispatchedAt)
    fun advance(to: Long) {
      var ticks = 0
      while (true) {
        val next = queue.withIndex().filter { it.value.first <= to }.minByOrNull { it.value.first } ?: break
        queue.removeAt(next.index)
        now = next.value.first
        next.value.second()
        check(++ticks < 1000) { "unbounded scheduler loop" }
      }
      now = maxOf(now, to)
    }
    @Suppress("UNCHECKED_CAST")
    fun details() = result!!["verificationDetails"] as Map<String, Any?>
  }

  @JvmStatic fun main(args: Array<String>) {
    var count = 0
    fun test(name: String, run: () -> Unit) { run(); count++; println("PASS $name") }
    fun context() = mapOf<String, Any?>("taskId" to "task", "sourceId" to "local", "sourceKind" to "local",
      "ownerId" to "owner", "ownerEpoch" to 1, "generation" to 1, "policyEpoch" to 1, "settingsRevision" to 1,
      "deadlineAt" to 10_000, "leaseFence" to 1, "leaseExpiresAt" to 5000, "confirmFinalSubmission" to false)

    test("matching input waits for quiet and returns a new observation without echoing input") {
      val h = Harness(); h.verifier.start(); h.advance(179)
      check(h.completions == 0 && h.samples == 0)
      h.advance(180)
      check(h.result!!["verification"] == "passed" && h.result!!["observation"] == h.observation)
      check(h.details()["reason"] == "text_matches" && h.details()["waitedMs"] == 180L)
      check(h.details()["stable"] == true && h.disposed == 1)
      check(h.result!!.keys.none { it == "text" || it == "expectedText" })
    }
    test("stable readback mismatch reports failed without replaying the action") {
      val h = Harness(); h.matches = false; h.verifier.start(); h.advance(1499)
      check(h.completions == 0)
      h.advance(1500)
      check(h.result!!["verification"] == "failed" && h.details()["reason"] == "text_mismatch")
      check(h.samples > 1 && h.completions == 1 && !h.result!!.containsKey("observation"))
    }
    test("a vanished input node remains unverified while returning the granted new observation") {
      val h = Harness(); h.matches = null; h.verifier.start(); h.advance(180)
      check(h.result!!["verification"] == "not_checked" && h.details()["reason"] == "target_unavailable")
      check(h.result!!["observation"] == h.observation)
    }
    test("only the authorized target foreground check passes openApp") {
      val h = Harness("target_foreground"); h.verifier.start(); h.advance(180)
      check(h.result!!["verification"] == "passed" && h.details()["reason"] == "target_foreground")
    }
    test("UI quiet and change do not claim that tap scroll back or long press succeeded") {
      for (changed in listOf(true, false)) {
        val h = Harness("ui_settled"); h.changed = changed; h.verifier.start(); h.advance(180)
        check(h.result!!["verification"] == "not_checked" && h.details()["stable"] == true)
        check(h.details()["changed"] == changed && h.details()["reason"] == "ui_stable")
      }
    }
    test("a later accessibility event restarts only the quiet gap") {
      val h = Harness(); h.verifier.start(); h.advance(100); h.lastEvent = 100
      h.advance(279); check(h.samples == 0)
      h.advance(280); check(h.samples == 1 && h.details()["waitedMs"] == 280L)
    }
    test("continuous events hit the absolute deadline without sampling or returning contents") {
      val h = Harness(); h.authorize = { h.lastEvent = h.now }; h.verifier.start(); h.advance(2000)
      check(h.samples == 0 && h.completions == 1 && h.disposed == 1)
      check(h.result!!["verification"] == "not_checked" && h.details()["reason"] == "timeout")
      check(h.details()["waitedMs"] == DeviceActionVerification.MAX_WAIT_MS)
      check(h.details()["stable"] == false && !h.result!!.containsKey("observation"))
    }
    test("gesture completion uses the original dispatch deadline") {
      val h = Harness("ui_settled"); h.now = 1400; h.lastEvent = 1400; h.verifier.start(); h.advance(1500)
      check(h.samples == 0 && h.details()["reason"] == "timeout" && h.details()["waitedMs"] == 1500L)
    }
    test("an accessibility read that completes after the deadline is discarded") {
      val h = Harness(); h.duringSample = { h.now = 1600 }; h.verifier.start(); h.advance(180)
      check(h.samples == 1 && h.details()["reason"] == "timeout")
      check(!h.result!!.containsKey("observation"))
    }
    test("revocation while waiting prevents sampling and content release") {
      val h = Harness(); val guard = DeviceControlGuard { h.now }; val c = context(); guard.install(c)
      h.authorize = { guard.check(c, true); Unit }; h.verifier.start(); h.advance(100); guard.revokeTask("task"); h.advance(2000)
      check(h.samples == 0 && h.result == null && (h.failure as DeviceControlException).code == "device/cancelled")
      check(h.completions == 1 && h.disposed == 1)
    }
    test("revocation during sampling prevents even the newly captured contents from being released") {
      val h = Harness(); val guard = DeviceControlGuard { h.now }; val c = context(); guard.install(c)
      h.authorize = { guard.check(c, true); Unit }; h.duringSample = { guard.revokeTask("task") }
      h.verifier.start(); h.advance(180)
      check(h.samples == 1 && h.result == null && h.failure is DeviceControlException)
    }
    test("expired UI lease and changed generation cannot publish verification evidence") {
      for (change in listOf("lease", "generation")) {
        val h = Harness(); val guard = DeviceControlGuard { h.now }; val c = context() + ("leaseExpiresAt" to 120)
        guard.install(c); h.authorize = { guard.check(c, true); Unit }; h.verifier.start(); h.advance(100)
        if (change == "generation") guard.install(c + ("generation" to 2))
        h.advance(180)
        check(h.samples == 0 && h.result == null && h.failure is DeviceControlException)
      }
    }
    test("outside-grant window failure returns neither target identity nor new observation") {
      val h = Harness("target_foreground")
      h.duringSample = { controlFail("device/permission-revoked", "active application outside grant") }
      h.verifier.start(); h.advance(180)
      check(h.result == null && (h.failure as DeviceControlException).code == "device/permission-revoked")
    }
    test("duplicated start and stale posted ticks settle and dispose exactly once") {
      val h = Harness(); h.verifier.start(); val staleTick = h.queue.single().second
      h.advance(180); staleTick(); h.verifier.start()
      check(h.samples == 1 && h.completions == 1 && h.disposed == 1)
    }
    test("runtime and journal normalization preserve only completed verification evidence") {
      for (value in listOf("passed", "failed")) {
        check(DeviceActionVerification.verification(mapOf("verification" to value), false) == value)
        check(DeviceActionVerification.verification(mapOf("verification" to value), true) == "not_checked")
      }
      check(DeviceActionVerification.verification(mapOf("verification" to "fabricated"), false) == "not_checked")
      check(DeviceActionVerification.verification(null, false) == "not_checked")
    }
    test("Android null input text is equivalent only to an expected empty value") {
      check(DeviceActionVerification.textMatches(null, ""))
      check(DeviceActionVerification.textMatches("", ""))
      check(DeviceActionVerification.textMatches("输入", "输入"))
      check(!DeviceActionVerification.textMatches(null, "内容"))
      check(!DeviceActionVerification.textMatches(" ", ""))
    }
    test("a delayed input update can match before the overall deadline") {
      val h = Harness(); h.matches = false; h.verifier.start(); h.advance(400)
      check(h.completions == 0 && h.samples > 1)
      h.matches = true; h.advance(450)
      check(h.result!!["verification"] == "passed" && h.result!!["observation"] == h.observation)
    }
    test("later UI changes invalidate mismatch evidence instead of claiming a failed readback") {
      val h = Harness(); h.matches = false; h.verifier.start(); h.advance(1400)
      h.lastEvent = 1400; h.advance(1500)
      check(h.result!!["verification"] == "not_checked" && h.details()["reason"] == "timeout")
    }
    test("launch readiness can wait for a slow target without returning the previous package contents") {
      val h = Harness("target_foreground"); h.ready = false; h.verifier.start(); h.advance(600)
      check(h.completions == 0 && h.samples > 1)
      h.ready = true; h.advance(650)
      check(h.result!!["verification"] == "passed" && h.details()["reason"] == "target_foreground")
    }
    test("a target that never becomes ready times out without an observation") {
      val h = Harness("target_foreground"); h.ready = false; h.verifier.start(); h.advance(1500)
      check(h.samples > 1 && h.result!!["verification"] == "not_checked")
      check(h.details()["reason"] == "timeout" && !h.result!!.containsKey("observation"))
    }
    test("UTF-8 observation budget accounts multibyte text and row separators") {
      val row = "{\"text\":\"汉字🙂\"}"
      val bytes = row.toByteArray(Charsets.UTF_8).size
      val budget = DeviceObservationBudget(50 + bytes + 1, 50)
      check(budget.accept(row))
      check(!budget.accept("{}") && budget.exhausted)
    }
    test("an oversized node is never admitted or assigned a native handle") {
      val budget = DeviceObservationBudget(48 * 1024, 512)
      var nativeHandles = 0
      for (row in listOf("{}", "{\"text\":\"" + "字".repeat(20_000) + "\"}", "{}")) {
        if (budget.accept(row)) nativeHandles++
      }
      check(nativeHandles == 1 && budget.exhausted)
    }
    test("the complete serialized observation remains within its fixed byte budget") {
      val header = "{\"observationId\":\"obs\",\"nodes\":[]}"
      val limit = 48 * 1024
      val budget = DeviceObservationBudget(limit, header.toByteArray().size + 64)
      val admitted = mutableListOf<String>()
      repeat(200) { index ->
        val row = "{\"nodeId\":\"node:$index\",\"text\":\"" + "汉字🙂".repeat(100) + "\"}"
        if (budget.accept(row)) admitted.add(row)
      }
      val json = header.replace("[]", admitted.joinToString(",", "[", "]"))
      check(admitted.isNotEmpty() && admitted.size < 200 && json.toByteArray(Charsets.UTF_8).size <= limit)
    }
    println("Native action verification tests: $count passed")
  }
}
