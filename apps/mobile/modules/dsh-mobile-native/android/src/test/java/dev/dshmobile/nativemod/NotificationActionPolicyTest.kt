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
    test("interaction, approval, question, and bot confirm kinds route to interactions channel") {
      listOf(
        "approval",
        "question",
        "authorization",
        "device-authorization",
        "control-authorization",
        "control",
        "bot/confirm-request",
        "bot/group-confirm-request",
        "bot/task-attention",
        "aggregate",
      ).all { NotificationActionPolicy.resolveChannelId(it) == "cetus-interactions" }
    }
    test("connection and offline kinds route to connection channel") {
      NotificationActionPolicy.resolveChannelId("connection") == "cetus-background-connection" &&
        NotificationActionPolicy.resolveChannelId("offline") == "cetus-background-connection"
    }
    test("bot and group message kinds route to bot messages channel") {
      listOf(
        "bot/turn-ended",
        "bot/schedule-fired",
        "bot/task-result",
        "bot/group-message",
        "bot/group-mention",
        "bot-message",
      ).all { NotificationActionPolicy.resolveChannelId(it) == "cetus-bot-messages" }
    }
    test("other kinds such as DSH turn results route to tasks channel") {
      listOf("session/turn-ended", "turn-ended", "result", "").all {
        NotificationActionPolicy.resolveChannelId(it) == "cetus-session-results"
      }
    }
    test("conceal mode hides source title and body completely") {
      val expected = "Cetus" to "有一条新通知，打开应用查看"
      NotificationActionPolicy.resolveDisplayContent(true, "Mac mini · 待审批", "代码助手请求确认") == expected &&
        NotificationActionPolicy.resolveDisplayContent(true, null, null) == expected &&
        NotificationActionPolicy.resolveDisplayContent(true, "   ", "") == expected
    }
    test("source mode keeps non-blank source title and body") {
      NotificationActionPolicy.resolveDisplayContent(false, "Mac mini · 待审批", "打开应用处理审批") ==
        ("Mac mini · 待审批" to "打开应用处理审批") &&
        NotificationActionPolicy.resolveDisplayContent(false, "代码助手 · 回复已完成", "点击查看回复") ==
        ("代码助手 · 回复已完成" to "点击查看回复")
    }
    test("source mode safely falls back when title or body is blank or null") {
      NotificationActionPolicy.resolveDisplayContent(false, null, "有新消息") == ("Cetus" to "有新消息") &&
        NotificationActionPolicy.resolveDisplayContent(false, "   ", "有新消息") == ("Cetus" to "有新消息") &&
        NotificationActionPolicy.resolveDisplayContent(false, "前端协作群 · 有新消息", "") ==
        ("前端协作群 · 有新消息" to "有一条新通知，打开应用查看") &&
        NotificationActionPolicy.resolveDisplayContent(false, "", "  \t ") ==
        ("Cetus" to "有一条新通知，打开应用查看")
    }
    test("lockscreen public constants stay generic and decoupled from source display") {
      NotificationActionPolicy.LOCKSCREEN_PUBLIC_TITLE == "Cetus" &&
        NotificationActionPolicy.LOCKSCREEN_PUBLIC_BODY == "有一条新通知" &&
        NotificationActionPolicy.CONCEALED_TITLE == "Cetus" &&
        NotificationActionPolicy.CONCEALED_BODY == "有一条新通知，打开应用查看"
    }
    println("Native notification policy: $passed passed")
  }
}
