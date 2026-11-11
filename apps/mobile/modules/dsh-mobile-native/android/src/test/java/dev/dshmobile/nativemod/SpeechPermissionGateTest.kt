package dev.dshmobile.nativemod

object SpeechPermissionGateTest {
  @JvmStatic fun main(args: Array<String>) {
    var passed = 0
    fun test(name: String, run: () -> Unit) { run(); passed++; println("PASS $name") }
    test("creation does not imply resumed or request authorization") {
      val values = mutableListOf<String>(); val gate = SpeechPermissionGate()
      check(!gate.begin("a", values::add)); check(values == listOf("cancelled"))
    }
    for (grantFirst in listOf(true, false)) test("permission pause resumes once; grantFirst=$grantFirst") {
      val values = mutableListOf<String>(); val gate = SpeechPermissionGate()
      gate.setForeground(true); check(gate.begin("a", values::add)); gate.setForeground(false)
      if (grantFirst) { gate.settle("a", "granted"); check(values.isEmpty()); gate.setForeground(true) }
      else { gate.setForeground(true); check(values.isEmpty()); gate.settle("a", "granted") }
      gate.setForeground(true); gate.settle("a", "denied")
      check(values == listOf("granted")); check(gate.consume("a")); check(!gate.consume("a"))
    }
    for (grantFirst in listOf(true, false)) test("real stop retires pending grant; grantFirst=$grantFirst") {
      val values = mutableListOf<String>(); val gate = SpeechPermissionGate()
      gate.setForeground(true); gate.begin("a", values::add); gate.setForeground(false)
      if (grantFirst) gate.settle("a", "granted")
      gate.stopped(); gate.settle("a", "granted"); gate.setForeground(true)
      check(values == listOf("cancelled")); check(!gate.consume("a"))
    }
    test("stop after native grant still cancels authorization awaiting JS resume") {
      val values = mutableListOf<String>(); val cancellations = mutableListOf<String>(); val gate = SpeechPermissionGate(cancellations::add)
      gate.setForeground(true); gate.begin("a", values::add); gate.settle("a", "granted")
      check(values == listOf("granted")); gate.setForeground(false); gate.stopped(); gate.setForeground(true)
      check(cancellations == listOf("a")); check(!gate.consume("a"))
    }
    test("consumed authorization is not cancelled by a later Activity stop") {
      val gate = SpeechPermissionGate { error("recording lifecycle owns consumed authorization") }
      gate.setForeground(true); gate.begin("a") {}; gate.settle("a", "granted"); check(gate.consume("a")); gate.stopped()
    }
    for (result in listOf("denied", "blocked")) test("$result settles during pause and never becomes a grant") {
      val values = mutableListOf<String>(); val gate = SpeechPermissionGate()
      gate.setForeground(true); gate.begin("a", values::add); gate.setForeground(false); gate.settle("a", result)
      gate.setForeground(true); gate.settle("a", "granted"); check(values == listOf(result)); check(!gate.consume("a"))
    }
    test("wrong request cancellation and response cannot retire the current permission") {
      val values = mutableListOf<String>(); val gate = SpeechPermissionGate()
      gate.setForeground(true); gate.begin("b", values::add); gate.cancel("a"); gate.settle("a", "granted")
      check(values.isEmpty()); gate.settle("b", "granted"); check(values == listOf("granted")); check(!gate.consume("a")); check(gate.consume("b"))
    }
    test("rejected duplicate prepare leaves the first permission and callback intact") {
      val first = mutableListOf<String>(); val second = mutableListOf<String>(); val gate = SpeechPermissionGate()
      gate.setForeground(true); gate.begin("a", first::add); check(!gate.begin("b", second::add))
      gate.settle("a", "granted"); check(first == listOf("granted")); check(second == listOf("cancelled")); check(gate.consume("a"))
    }
    test("cancel or timeout retires pending permission before a fresh request") {
      val first = mutableListOf<String>(); val second = mutableListOf<String>(); val gate = SpeechPermissionGate()
      gate.setForeground(true); gate.begin("a", first::add); gate.cancel("a"); gate.begin("b", second::add)
      gate.settle("a", "granted"); check(second.isEmpty()); gate.settle("b", "granted")
      check(first == listOf("cancelled")); check(second == listOf("granted")); check(gate.consume("b"))
    }
    for (granted in listOf(true, false)) test("destroy fences responses and future requests; granted=$granted") {
      val values = mutableListOf<String>(); val cancelled = mutableListOf<String>(); val gate = SpeechPermissionGate(cancelled::add)
      gate.setForeground(true); gate.begin("a", values::add); if (granted) gate.settle("a", "granted")
      gate.destroy(); gate.setForeground(true); gate.settle("a", "granted"); check(!gate.consume("a"))
      check(values == listOf(if (granted) "granted" else "cancelled")); check(cancelled == if (granted) listOf("a") else emptyList<String>())
      check(!gate.begin("b") { check(it == "cancelled") })
    }
    test("pending is retired before denial callback can begin a new gesture") {
      val gate = SpeechPermissionGate(); gate.setForeground(true)
      gate.begin("a") { check(it == "denied"); check(gate.begin("b") {}) }
      gate.settle("a", "denied"); gate.settle("b", "granted"); check(gate.consume("b"))
    }
    println("Speech permission lifecycle: $passed tests passed")
  }
}
