package dev.dshmobile.nativemod

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** JVM tests exercise the same native fence implementation without Android mocks. */
internal object DeviceControlGuardTest {
  @JvmStatic fun main(args: Array<String>) {
    var count = 0
    fun test(name: String, run: () -> Unit) { run(); count++; println("PASS $name") }
    fun context(task: String = "t1", source: String = "local", kind: String = "local") = mapOf<String,Any?>(
      "taskId" to task, "sourceId" to source, "sourceKind" to kind, "ownerId" to "owner:$task", "ownerEpoch" to 1,
      "generation" to 1, "policyEpoch" to 1, "settingsRevision" to 1, "connectionId" to "c:$source",
      "deadlineAt" to 10_000, "leaseFence" to 1, "leaseExpiresAt" to 5000, "confirmFinalSubmission" to false,
    )
    fun rejected(code: String, run: () -> Unit) {
      try { run(); error("expected $code") } catch(e: DeviceControlException) { check(e.code == code) { "expected $code got ${e.code}" } }
    }
    test("cross-source and stale generation rejected") {
      val g = DeviceControlGuard { 1000 }; val c = context(); g.install(c)
      rejected("device/permission-revoked") { g.check(c + ("sourceId" to "other")) }
      rejected("device/permission-revoked") { g.check(c + ("generation" to 0)) }
      g.check(c)
    }
    test("source and settings revisions checked") {
      val g = DeviceControlGuard { 1000 }; val c = context(); g.install(c)
      rejected("device/permission-revoked") { g.check(c + ("policyEpoch" to 0)) }
      rejected("device/permission-revoked") { g.check(c + ("settingsRevision" to 0)) }
    }
    test("expired task cannot be reinstalled") {
      var now = 1000L; val g = DeviceControlGuard { now }; val c = context(); g.install(c); now = 10_001
      rejected("device/permission-expired") { g.check(c) }
      rejected("device/cancelled") { g.install(c + ("deadlineAt" to 20000)) }
    }
    test("exclusive lease and stale fence") {
      val g = DeviceControlGuard { 1000 }; val c = context(); val d = context("t2"); g.install(c); g.install(d); g.check(c,true)
      rejected("device/control-busy") { g.check(d,true) }
      rejected("protocol/args-invalid") { g.check(c - "leaseFence",true) }
    }
    test("invalidation only permits new generation or fence") {
      val g = DeviceControlGuard { 1000 }; val c = context(); g.install(c); g.invalidateTask("t1")
      rejected("device/cancelled") { g.check(c) }
      rejected("device/conflict") { g.install(c) }
      val next = c + ("generation" to 2); g.install(next); g.check(next)
      rejected("device/permission-revoked") { g.check(c) }
    }
    test("terminal task cannot be revived by higher generation") {
      val g = DeviceControlGuard { 1000 }; val c = context(); g.install(c); g.revokeTask("t1")
      rejected("device/cancelled") { g.install(c + ("generation" to 100)) }
    }
    test("owner cannot change during continuation") {
      val g = DeviceControlGuard { 1000 }; val c = context(); g.install(c); g.invalidateTask("t1")
      rejected("device/conflict") { g.install(c + mapOf("generation" to 2, "ownerId" to "attacker")) }
    }
    test("remote disconnect leaves local task alive") {
      val g = DeviceControlGuard { 1000 }; val local = context(); val remote = context("t2", "hostA", "host")
      g.install(local); g.install(remote); g.revokeRemote(); g.check(local)
      rejected("device/cancelled") { g.check(remote) }
    }
    test("source revoke does not revoke other sources") {
      val g = DeviceControlGuard { 1000 }; val a = context(); val b = context("t2", "other"); g.install(a); g.install(b)
      g.revokeSource("local"); g.check(b); rejected("device/cancelled") { g.check(a) }
    }
    test("pause rejects content release") {
      val g = DeviceControlGuard { 1000 }; val c = context(); g.install(c); g.pause(true)
      rejected("device/permission-revoked") { g.check(c) }; g.pause(false); g.check(c)
    }
    test("stop returns while a dispatched effect is blocked and prevents next dispatch") {
      val g = DeviceControlGuard { 1000 }; val c = context(); g.install(c)
      val started = CountDownLatch(1); val release = CountDownLatch(1); val stopped = CountDownLatch(1)
      val worker = Thread { g.dispatch(c) { started.countDown(); check(release.await(3,TimeUnit.SECONDS)) } }.apply { start() }
      check(started.await(3,TimeUnit.SECONDS))
      val stop = Thread { g.revokeTask("t1"); stopped.countDown() }.apply { start() }
      check(stopped.await(1,TimeUnit.SECONDS)) { "stop blocked behind dispatched file effect" }
      release.countDown(); worker.join(3000); stop.join(3000)
      rejected("device/cancelled") { g.dispatch(c) { error("must not dispatch") } }
    }
    test("late old socket close cannot terminate new task") {
      val sockets = DeviceControlConnections(); sockets.open(1); sockets.attach("old")
      check(sockets.open(2) == listOf("old")); sockets.attach("new")
      check(sockets.close(1) == listOf("old")); sockets.attach("new2")
      check(sockets.close(999).isEmpty()); sockets.attach("new3")
      check(sockets.close(2).toSet() == setOf("new", "new2", "new3"))
      rejected("device/offline") { sockets.attach("after-close") }
    }
    test("task never rebinds across sockets") {
      val sockets = DeviceControlConnections(); sockets.open(1); sockets.attach("task"); sockets.open(2)
      rejected("device/cancelled") { sockets.attach("task") }
    }
    fun entries(count: Int) = (0 until count).map { DeviceListingEntry(it.toString().padStart(5,'0'), "name:$it",mapOf("name" to "file:$it")) }
    test("directory pagination covers all entries without truncation") {
      val all = entries(301).reversed(); val names = mutableSetOf<String>(); var cursor: String? = null; var pages = 0
      do {
        val page = DeviceControlPaging.page(all,cursor,100)
        @Suppress("UNCHECKED_CAST")
        for(row in page["entries"] as List<Map<String,Any?>>) check(names.add(row["name"] as String))
        cursor = page["nextCursor"] as? String; pages++
        check(page["hasMore"] == (cursor != null))
      } while(cursor != null)
      check(names.size == 301 && pages == 4)
    }
    test("directory cursor rejects changed identity set") {
      val original = entries(250); val first = DeviceControlPaging.page(original,null,100)
      rejected("device/conflict") { DeviceControlPaging.page(original.dropLast(1),first["nextCursor"] as String,100) }
    }
    test("directory enumeration bound is explicit") {
      rejected("device/too-large") { DeviceControlPaging.page(entries(5001),null,100) }
      rejected("protocol/args-invalid") { DeviceControlPaging.page(entries(10),"bad",100) }
    }
    println("Native control fence tests: $count passed")
  }
}
