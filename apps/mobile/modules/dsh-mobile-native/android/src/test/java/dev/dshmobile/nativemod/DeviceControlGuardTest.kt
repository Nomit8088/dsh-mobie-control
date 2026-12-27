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
    test("cleanup follows the revoked tasks including temporarily invalidated contexts") {
      val g = DeviceControlGuard { 1000 }
      val paused = context("paused")
      val remote = context("remote", "hostA", "host")
      g.install(paused); g.install(context("local")); g.install(remote)
      g.invalidateTask("paused")
      check(g.revokeSource("local").toSet() == setOf("paused", "local"))
      rejected("device/cancelled") { g.install(paused + ("generation" to 2)) }
      g.check(remote)
      check("remote" in g.clear())
      rejected("device/cancelled") { g.check(remote) }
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
    test("parallel host sockets and delayed old close stay isolated") {
      val sockets = DeviceControlConnections()
      sockets.open(1); sockets.bind(1, "connection:hostA:old", "hostA"); sockets.attach("old", "connection:hostA:old", "hostA")
      sockets.open(2); sockets.bind(2, "connection:hostB", "hostB"); sockets.attach("other-host", "connection:hostB", "hostB")
      // Merely opening another host never revokes or silently rebinds the first host's tasks.
      sockets.attach("old-second", "connection:hostA:old", "hostA")
      check(sockets.close(1).toSet() == setOf("old", "old-second"))
      sockets.open(3); sockets.bind(3, "connection:hostA:new", "hostA"); sockets.attach("new", "connection:hostA:new", "hostA")
      check(sockets.close(1).toSet() == setOf("old", "old-second"))
      check(sockets.close(999).isEmpty())
      sockets.attach("other-host-second", "connection:hostB", "hostB")
      check(sockets.close(2).toSet() == setOf("other-host", "other-host-second"))
      check(sockets.close(3) == listOf("new"))
      rejected("device/offline") { sockets.attach("after-close", "connection:hostB", "hostB") }
    }
    test("task never rebinds across sockets or source identities") {
      val sockets = DeviceControlConnections()
      sockets.open(1); sockets.bind(1, "c1", "hostA"); sockets.attach("task", "c1", "hostA")
      sockets.open(2); sockets.bind(2, "c2", "hostA")
      rejected("device/cancelled") { sockets.attach("task", "c2", "hostA") }
      rejected("device/permission-revoked") { sockets.attach("attacker", "c1", "hostB") }
    }
    test("unbound socket cannot authorize a host context") {
      val sockets = DeviceControlConnections(); sockets.open(1)
      rejected("device/offline") { sockets.attach("task", "unregistered", "hostA") }
      rejected("device/offline") { sockets.bind(999, "fake", "hostA") }
    }
    test("connection identities cannot change native socket or authenticated source") {
      val sockets = DeviceControlConnections(); sockets.open(1); sockets.open(2)
      sockets.bind(1, "c1", "hostA"); sockets.bind(1, "c1", "hostA")
      rejected("device/permission-revoked") { sockets.bind(2, "c1", "hostA") }
      rejected("device/permission-revoked") { sockets.bind(1, "c1", "hostB") }
      rejected("device/permission-revoked") { sockets.bind(1, "another", "hostB") }
    }
    test("closed connection and socket generations cannot revive") {
      val sockets = DeviceControlConnections(); sockets.open(1); sockets.bind(1, "c1", "hostA"); sockets.close(1); sockets.open(2)
      rejected("device/cancelled") { sockets.bind(2, "c1", "hostA") }
      rejected("device/offline") { sockets.open(1) }
    }
    test("pausing control does not destroy other live socket registrations") {
      val sockets = DeviceControlConnections(); sockets.open(1); sockets.bind(1, "c1", "hostA"); sockets.attach("old", "c1", "hostA")
      sockets.clear(); sockets.attach("new", "c1", "hostA")
      check(sockets.close(1) == listOf("new"))
    }
    test("hashed host-qualified connection identities preserve the native length bound") {
      val id = "conn:" + "a".repeat(64)
      val g = DeviceControlGuard { 1000 }; val c = context("remote", "hostA", "host") + ("connectionId" to id)
      g.install(c); g.check(c)
      check(c.controlString("connectionId") == id)
      rejected("protocol/args-invalid") { g.install(context("too-long", "hostA", "host") + ("connectionId" to "x".repeat(129))) }
    }
    test("close before installation rejects and install before close is revoked") {
      val sockets = DeviceControlConnections(); val guard = DeviceControlGuard { 1000 }
      val c = context("remote", "hostA", "host") + ("connectionId" to "c1")
      sockets.open(1); sockets.bind(1, "c1", "hostA")
      sockets.withAttachment("remote", "c1", "hostA") { guard.install(c) }
      sockets.close(1).forEach(guard::revokeTask)
      rejected("device/cancelled") { guard.check(c) }
      rejected("device/offline") { sockets.withAttachment("after", "c1", "hostA") { error("must not install") } }
    }
    test("socket close cannot race halfway through native context installation") {
      val sockets = DeviceControlConnections(); val guard = DeviceControlGuard { 1000 }
      sockets.open(1); sockets.bind(1, "c1", "hostA")
      val c = context("remote", "hostA", "host") + ("connectionId" to "c1")
      val entered = CountDownLatch(1); val release = CountDownLatch(1); val closed = CountDownLatch(1)
      val installer = Thread {
        sockets.withAttachment("remote", "c1", "hostA") {
          entered.countDown(); check(release.await(3, TimeUnit.SECONDS)); guard.install(c)
        }
      }.apply { start() }
      check(entered.await(3, TimeUnit.SECONDS))
      val closer = Thread { sockets.close(1).forEach(guard::revokeTask); closed.countDown() }.apply { start() }
      check(!closed.await(50, TimeUnit.MILLISECONDS))
      release.countDown(); installer.join(3000); closer.join(3000)
      check(closed.count == 0L)
      rejected("device/cancelled") { guard.check(c) }
    }
    test("module release retires the old socket epoch and isolates reused numeric IDs") {
      val previous = DeviceControlConnections(); previous.open(1); previous.bind(1, "old", "hostA"); previous.attach("oldTask", "old", "hostA")
      // Transport callbacks capture previous, rather than consulting a global new singleton.
      val lateClose: (Int) -> List<String> = previous::close
      previous.release()
      rejected("device/offline") { previous.open(1) }
      rejected("device/offline") { previous.bind(1, "other", "hostA") }
      val current = DeviceControlConnections(); current.open(1); current.bind(1, "new", "hostA"); current.attach("newTask", "new", "hostA")
      check(lateClose(1).isEmpty())
      current.attach("stillLive", "new", "hostA")
      check(current.close(1).toSet() == setOf("newTask", "stillLive"))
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
