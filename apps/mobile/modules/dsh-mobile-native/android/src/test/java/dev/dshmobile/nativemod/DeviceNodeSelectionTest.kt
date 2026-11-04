package dev.dshmobile.nativemod

/** Exercises the production selector with owned fake handles, without Android or live screen data. */
internal object DeviceNodeSelectionTest {
  private val area = DeviceNodeSelection.Bounds(0, 0, 100, 100)
  private val label = DeviceNodeSelection.Bounds(10, 20, 30, 40)
  private fun descriptor(click: Boolean = false, longClick: Boolean = false) =
    DeviceNodeSelection.Node(7, "allowed.app", label, clickable = click, longClickable = longClick)
  private class Handle(var descriptor: DeviceNodeSelection.Node? = descriptor()) {
    var parent: Handle? = null
    var inspections = 0
    var parentReads = 0
    var recycled = 0
    var inspectFailure = false
    var parentFailure = false
  }
  private fun chain(ancestors: Int, clickableDepth: Int): List<Handle> {
    val nodes = (0..ancestors).map { Handle(descriptor(click = it == clickableDepth)) }
    nodes.zipWithNext().forEach { (child, parent) -> child.parent = parent }
    return nodes
  }
  private fun select(target: Handle, action: DeviceNodeSelection.Action = DeviceNodeSelection.Action.CLICK,
    window: DeviceNodeSelection.Bounds = area, protected: DeviceNodeSelection.Bounds? = null) =
    DeviceNodeSelection.select(target, action, 7, "allowed.app", window, protected, {
      check(it.recycled == 0) { "use after recycle" }
      it.inspections++
      if (it.inspectFailure) error("inspect failed")
      it.descriptor
    }, {
      check(it.recycled == 0)
      it.parentReads++
      if (it.parentFailure) error("parent failed")
      it.parent
    }, { it.recycled++; check(it.recycled == 1) { "double recycle" } })

  @JvmStatic fun main(args: Array<String>) {
    var count = 0
    fun test(name: String, run: () -> Unit) { run(); count++; println("PASS $name") }
    test("clickable target is borrowed and does not read its parent") {
      val target = Handle(descriptor(click = true))
      val result = select(target)!!
      check(result.node === target && result.ancestorDepth == 0)
      check(target.parentReads == 0 && target.inspections == 1 && target.recycled == 0)
    }
    test("nearest clickable ancestor is chosen before any action can be dispatched") {
      val nodes = chain(3, 1); nodes[2].descriptor = descriptor(click = true)
      val result = select(nodes[0])!!
      check(result.node === nodes[1] && result.ancestorDepth == 1)
      check(nodes[1].recycled == 0 && nodes[1].parentReads == 0 && nodes[2].inspections == 0)
    }
    test("intermediate owned handles are released while selected ancestor stays alive") {
      val nodes = chain(4, 3); val result = select(nodes[0])!!
      check(result.node === nodes[3] && result.ancestorDepth == 3)
      check(nodes.map { it.recycled } == listOf(0, 1, 1, 0, 0))
    }
    test("fourth ancestor is eligible") {
      val nodes = chain(5, 4); val result = select(nodes[0])!!
      check(result.node === nodes[4] && result.ancestorDepth == 4 && nodes[5].inspections == 0)
    }
    test("fifth ancestor is never obtained or inspected") {
      val nodes = chain(5, 5)
      check(select(nodes[0]) == null)
      check(nodes[4].parentReads == 0 && nodes[5].inspections == 0)
      check(nodes.map { it.recycled } == listOf(0, 1, 1, 1, 1, 0))
    }
    test("missing parent returns no selection and releases visited ancestors") {
      val nodes = chain(2, -1)
      check(select(nodes[0]) == null && nodes.map { it.recycled } == listOf(0, 1, 1))
    }
    test("long press ignores a merely clickable target") {
      val nodes = chain(1, 0); nodes[1].descriptor = descriptor(longClick = true)
      val result = select(nodes[0], DeviceNodeSelection.Action.LONG_CLICK)!!
      check(result.node === nodes[1] && result.ancestorDepth == 1)
    }
    test("long clickable target is selected directly") {
      val target = Handle(descriptor(longClick = true))
      check(select(target, DeviceNodeSelection.Action.LONG_CLICK)!!.node === target && target.parentReads == 0)
    }
    test("tap does not use a merely long clickable ancestor") {
      val nodes = chain(1, -1); nodes[1].descriptor = descriptor(longClick = true)
      check(select(nodes[0]) == null && nodes[1].recycled == 1)
    }
    val unsafe = listOf<Pair<String, (DeviceNodeSelection.Node) -> DeviceNodeSelection.Node>>(
      "different window" to { it.copy(windowId = 8) },
      "different package" to { it.copy(packageName = "other.app") },
      "unknown package" to { it.copy(packageName = null) },
      "invisible" to { it.copy(visible = false) },
      "disabled" to { it.copy(enabled = false) },
      "protected password boundary" to { it.copy(protected = true) },
      "empty bounds" to { it.copy(bounds = DeviceNodeSelection.Bounds(10, 10, 10, 20)) },
      "bounds excluding original centre" to { it.copy(bounds = DeviceNodeSelection.Bounds(40, 40, 60, 60)) })
    for ((name, change) in unsafe) {
      test("unsafe ancestor stops traversal: $name") {
        val nodes = chain(2, 2); nodes[1].descriptor = change(nodes[1].descriptor!!)
        check(select(nodes[0]) == null && nodes[1].recycled == 1)
        check(nodes[1].parentReads == 0 && nodes[2].inspections == 0)
      }
    }
    for ((name, change) in unsafe.filter { it.first != "bounds excluding original centre" }) {
      test("unsafe target cannot trigger promotion: $name") {
        val nodes = chain(1, 1); nodes[0].descriptor = change(nodes[0].descriptor!!)
        check(select(nodes[0]) == null && nodes[0].recycled == 0 && nodes[0].parentReads == 0)
      }
    }
    test("non clickable editable target cannot promote into an outer row") {
      val nodes = chain(1, 1); nodes[0].descriptor = descriptor().copy(editable = true)
      check(select(nodes[0]) == null && nodes[0].parentReads == 0)
    }
    test("direct clickable editable target keeps the explicit target") {
      val target = Handle(descriptor(click = true).copy(editable = true))
      check(select(target)!!.node === target)
    }
    test("editable ancestor is a boundary even when clickable") {
      val nodes = chain(2, 1); nodes[1].descriptor = nodes[1].descriptor!!.copy(editable = true)
      check(select(nodes[0]) == null && nodes[1].parentReads == 0 && nodes[1].recycled == 1)
    }
    test("failed target refresh does not read a parent") {
      val nodes = chain(1, 1); nodes[0].descriptor = null
      check(select(nodes[0]) == null && nodes[0].parentReads == 0)
    }
    test("failed ancestor refresh releases handle and cannot skip to an outer ancestor") {
      val nodes = chain(2, 2); nodes[1].descriptor = null
      check(select(nodes[0]) == null && nodes[1].recycled == 1 && nodes[1].parentReads == 0)
    }
    test("ancestor inspection exception releases handle without selecting an alternative") {
      val nodes = chain(2, 2); nodes[1].inspectFailure = true
      check(runCatching { select(nodes[0]) }.exceptionOrNull()?.message == "inspect failed")
      check(nodes[1].recycled == 1 && nodes[2].inspections == 0)
    }
    test("parent read exception releases current owned ancestor") {
      val nodes = chain(2, 2); nodes[1].parentFailure = true
      check(runCatching { select(nodes[0]) }.exceptionOrNull()?.message == "parent failed")
      check(nodes[0].recycled == 0 && nodes[1].recycled == 1 && nodes[2].inspections == 0)
    }
    test("target centre outside current window is rejected") {
      val nodes = chain(1, 1)
      check(select(nodes[0], window = DeviceNodeSelection.Bounds(21, 0, 100, 100)) == null)
      check(nodes[0].parentReads == 0)
    }
    test("exclusive window right and bottom edges are rejected") {
      for (window in listOf(DeviceNodeSelection.Bounds(0, 0, 20, 100), DeviceNodeSelection.Bounds(0, 0, 100, 30)))
        check(select(Handle(descriptor(click = true)), window = window) == null)
    }
    test("target centre in control indicator is protected") {
      val nodes = chain(1, 1)
      check(select(nodes[0], protected = label) == null && nodes[0].parentReads == 0)
    }
    test("ancestor overlapping control indicator is not chosen") {
      val nodes = chain(2, 1); nodes[1].descriptor = nodes[1].descriptor!!.copy(bounds = area)
      check(select(nodes[0], protected = DeviceNodeSelection.Bounds(70, 0, 100, 10)) == null)
      check(nodes[1].recycled == 1 && nodes[1].parentReads == 0)
    }
    test("large coordinate bounds use overflow safe centre arithmetic") {
      val bounds = DeviceNodeSelection.Bounds(Int.MAX_VALUE - 10, Int.MAX_VALUE - 10, Int.MAX_VALUE, Int.MAX_VALUE)
      check(bounds.centerX == Int.MAX_VALUE.toLong() - 5 && bounds.centerY == Int.MAX_VALUE.toLong() - 5)
      val target = Handle(descriptor(click = true).copy(bounds = bounds))
      check(select(target, window = bounds)!!.node === target)
    }
    println("Native node selection tests: $count passed")
  }
}
