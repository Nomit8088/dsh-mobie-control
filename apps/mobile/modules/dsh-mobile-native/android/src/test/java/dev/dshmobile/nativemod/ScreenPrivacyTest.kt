package dev.dshmobile.nativemod

/** Standalone JVM checks; no Android runtime, dependency downloads, or live screen data. */
internal object ScreenPrivacyTest {
  private val bounds = ScreenPrivacy.Bounds(20, 30, 120, 70)
  private fun node(text: String? = "ordinary", description: String? = null, role: String? = "TextView",
    hint: String? = null, viewId: String? = null, password: Boolean = false, editable: Boolean = false,
    visible: Boolean = true, area: ScreenPrivacy.Bounds? = bounds) =
    ScreenPrivacy.Node(text, description, role, hint, viewId, password, editable, visible, area)
  private fun plan(vararg nodes: ScreenPrivacy.Node): ScreenPrivacy.Plan {
    val scan = ScreenPrivacy.Scan { 0L }
    nodes.forEach { check(scan.enter(0)); scan.add(it) }
    return scan.finish()
  }

  @JvmStatic fun main(args: Array<String>) {
    var count = 0
    fun test(name: String, run: () -> Unit) { run(); count++; println("PASS $name") }
    test("ordinary labels and nonvalidated short identifiers remain readable") {
      val p = plan(node("余额 12345678", description = "ordinary description"))
      check(p.complete && p.regions.isEmpty())
      check(p.rows.single().text == "余额 12345678" && p.rows.single().description == "ordinary description")
    }
    test("password controls mask all outbound fields and preserve their input snapshot") {
      val input = node("secret value", description = "secret description", role = "secret role", password = true)
      val p = plan(input)
      check(p.complete && p.rows.single() == ScreenPrivacy.Row(ScreenPrivacy.REDACTED, ScreenPrivacy.REDACTED, ScreenPrivacy.REDACTED))
      check(p.regions == listOf(bounds) && input.text == "secret value")
    }
    test("OTP hints and resource IDs protect controls without exporting those metadata") {
      for (field in listOf("sms_code", "input_otp", "otpInput", "verification_code", "验证码")) {
        val p = plan(node("A1b2C3", hint = field, viewId = "example:id/$field"))
        check(p.rows.single().text == ScreenPrivacy.REDACTED && p.regions == listOf(bounds))
      }
    }
    test("validated identifiers in non-exported hints and view metadata still mask pixels") {
      for (input in listOf(node(null, hint = "4111111111111111"), node("ordinary", viewId = "example:id/11010519491231002X"))) {
        val p = plan(input)
        check(p.complete && p.regions == listOf(bounds))
      }
    }
    test("OTP labels protect separate editable sibling controls") {
      val p = plan(node("验证码"), node("A1b2C3", editable = true))
      check(p.rows.all { it.text == ScreenPrivacy.REDACTED } && p.regions.size == 2)
    }
    test("OTP context masks split and fullwidth numeric boxes") {
      val p = plan(node("One time code"), node("1"), node("２"), node("123 456"))
      check(p.rows.drop(1).all { it.text?.none { char -> char in '0'..'9' || char in '０'..'９' } == true })
      check(p.regions.size == 4)
    }
    test("password aliases in descriptions and role cannot bypass masking") {
      val p = plan(node("hunter2", password = true), node("copied hunter2", description = "hunter2", role = "Class_hunter2"))
      check(p.rows.none { it.toString().contains("hunter2") } && p.regions.size == 2)
    }
    test("adjacent numeric node fragments mask a validated card or identity in full") {
      for (parts in listOf(listOf("4111", "1111", "1111", "1111"), listOf("110105", "19491231", "002X"))) {
        val p = plan(*parts.map { node(it) }.toTypedArray())
        check(p.complete && p.rows.all { it.text == ScreenPrivacy.REDACTED } && p.regions.size == parts.size)
      }
    }
    test("unrelated labels interrupt fragment aggregation") {
      val p = plan(node("4111"), node("next field"), node("111111111111"))
      check(p.complete && p.regions.isEmpty() && p.rows.first().text == "4111")
    }
    test("checksum valid identity is masked with surrounding label retained") {
      check(ScreenPrivacy.validIdentity("11010519491231002X"))
      check(ScreenPrivacy.maskValidated("身份证：11010519491231002X。") == "身份证：[REDACTED]。")
      check(ScreenPrivacy.maskValidated("身份证：110105 19491231 002X。") == "身份证：[REDACTED]。")
    }
    test("identity checksum region date and sequence validation reject false matches") {
      for (value in listOf("110105194912310021", "99010519491231002X", "11010519490230002X", "11010519491231000X"))
        check(!ScreenPrivacy.validIdentity(value))
      check(ScreenPrivacy.maskValidated("110105194912310021") == "110105194912310021")
    }
    test("Luhn cards including grouped and fullwidth forms are masked") {
      for (value in listOf("4111111111111111", "4111 1111 1111 1111", "4111-1111-1111-1111", "４１１１１１１１１１１１１１１１"))
        check(ScreenPrivacy.maskValidated("card=$value") == "card=[REDACTED]")
      check(!ScreenPrivacy.validCard("4111111111111112") && !ScreenPrivacy.validCard("0000000000000000"))
    }
    test("a separate short number does not hide the preceding validated card from scanning") {
      check(ScreenPrivacy.maskValidated("4111111111111111 123") == "[REDACTED] 123")
    }
    test("multiple identifiers and sensitive role fields are all masked") {
      val p = plan(node("4111111111111111 + 11010519491231002X", description = "4111-1111-1111-1111", role = "4111111111111111"))
      check(p.complete && p.regions.size == 1)
      check(p.rows.single() == ScreenPrivacy.Row("[REDACTED] + [REDACTED]", "[REDACTED]", "[REDACTED]"))
    }
    test("masking precedes the 1024 character output cap") {
      val p = plan(node("a".repeat(1020) + "4111111111111111"))
      check(p.rows.single().text!!.take(1024).none { it in '0'..'9' })
    }
    test("zero selected output rows still scan and mask every sensitive pixel region") {
      val p = plan(node("ordinary"), node("secret", password = true))
      check(p.rows.take(0).isEmpty() && p.regions == listOf(bounds) && p.complete)
    }
    test("sensitive nodes beyond output count and byte budgets still contribute regions") {
      val many = Array(500) { node("ordinary $it") }.toList() + node("secret", password = true)
      val p = plan(*many.toTypedArray())
      val output = p.rows.take(1)
      check(output.single().text == "ordinary 0" && p.regions == listOf(bounds))
      val budget = DeviceObservationBudget(1, 0)
      check(!budget.accept(output.single().text!!))
      check(p.regions == listOf(bounds))
    }
    test("serialized output budget accounts for redaction expansion") {
      val p = plan(node("1", password = true))
      check(DeviceObservationBudget(8, 0).accept("1"))
      check(!DeviceObservationBudget(8, 0).accept(p.rows.single().text!!))
    }
    test("node visit exhaustion suppresses image and all partial textual evidence") {
      val scan = ScreenPrivacy.Scan { 0L }
      repeat(ScreenPrivacy.MAX_NODES) { check(scan.enter(0)); scan.add(node("possibly sensitive")) }
      check(!scan.canReadChild() && !scan.enter(0))
      val p = scan.finish()
      check(!p.complete && p.rows.all { it.text == ScreenPrivacy.REDACTED })
      check(p.cropRegions(ScreenPrivacy.Bounds(0, 0, 200, 100), 200, 100) == null)
    }
    test("depth bounds and a missing child fail closed") {
      for (missing in listOf(true, false)) {
        val scan = ScreenPrivacy.Scan { 0L }; check(scan.enter(0)); scan.add(node("ordinary"))
        if (missing) scan.incomplete() else check(!scan.enter(ScreenPrivacy.MAX_DEPTH + 1))
        check(!scan.finish().complete && scan.finish().rows.single().text == ScreenPrivacy.REDACTED)
      }
    }
    test("elapsed scan deadline suppresses screenshots without an asynchronous path") {
      var now = 0L
      val scan = ScreenPrivacy.Scan { now }; check(scan.enter(0)); scan.add(node("ordinary"))
      now = ScreenPrivacy.MAX_SCAN_MS
      check(!scan.canReadChild() && !scan.finish().complete)
    }
    test("oversized fields cannot be truncated into apparently safe text") {
      val scan = ScreenPrivacy.Scan { 0L }; check(scan.enter(0))
      scan.add(node("a".repeat(ScreenPrivacy.MAX_FIELD_CHARS) + "4111111111111111"))
      val p = scan.finish()
      check(!p.complete && p.rows.single().text == ScreenPrivacy.REDACTED)
    }
    test("total text scan budget exhaustion suppresses screenshot and all text") {
      val scan = ScreenPrivacy.Scan { 0L }
      repeat(9) { check(scan.enter(0)); scan.add(node("a".repeat(ScreenPrivacy.MAX_FIELD_CHARS))) }
      check(!scan.finish().complete && scan.finish().rows.all { it.text == ScreenPrivacy.REDACTED })
    }
    test("missing empty or outside sensitive bounds suppress screenshots") {
      for (area in listOf(null, ScreenPrivacy.Bounds(0, 0, 0, 0), ScreenPrivacy.Bounds(500, 500, 600, 600))) {
        val p = plan(node("secret", password = true, area = area))
        check(p.cropRegions(ScreenPrivacy.Bounds(0, 0, 200, 100), 200, 100) == null)
      }
    }
    test("invisible sensitive nodes mask text without requiring visible pixel bounds") {
      val p = plan(node("secret", password = true, visible = false, area = null))
      check(p.complete && p.regions.isEmpty() && p.rows.single().text == ScreenPrivacy.REDACTED)
    }
    test("API30 crop and API34 window image use identical local mask coordinates") {
      val p = plan(node("secret", password = true))
      val window = ScreenPrivacy.Bounds(10, 20, 210, 120)
      check(p.cropRegions(window, 200, 100) == listOf(ScreenPrivacy.Bounds(6, 6, 114, 54)))
      check(p.cropRegions(window, 100, 50) == null)
    }
    test("partially clipped sensitive regions cover the full crop edge without overflow") {
      val p = plan(node("secret", password = true, area = ScreenPrivacy.Bounds(Int.MIN_VALUE, 0, 50, Int.MAX_VALUE)))
      check(p.cropRegions(ScreenPrivacy.Bounds(0, 0, 200, 100), 200, 100) == listOf(ScreenPrivacy.Bounds(0, 0, 54, 100)))
    }
    println("$count screen privacy checks passed")
  }
}
