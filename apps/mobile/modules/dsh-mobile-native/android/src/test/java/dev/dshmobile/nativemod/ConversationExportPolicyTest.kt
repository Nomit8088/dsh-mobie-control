package dev.dshmobile.nativemod

internal object ConversationExportPolicyTest {
  @JvmStatic fun main(args: Array<String>) {
    var passed = 0
    fun test(name: String, body: () -> Unit) { body(); passed++; println("PASS $name") }
    test("Markdown UTF-8 is saved byte-for-byte including CJK, emoji and line breaks") {
      val text = "# 会话文字消息\n\n## 用户\n\n中文😀\n\n## 助手\n\n> quote\n```js\nconst a = 1;\n```\n"
      check(ConversationExportPolicy.prepareText(text)!!.contentEquals(text.toByteArray(Charsets.UTF_8)))
      check(ConversationExportPolicy.prepareText("secret token in user content") != null)
    }
    test("exact native byte cap and multibyte overflow are enforced before storage") {
      check(ConversationExportPolicy.prepareText("a".repeat(ConversationExportPolicy.MAX_BYTES))!!.size == ConversationExportPolicy.MAX_BYTES)
      check(ConversationExportPolicy.prepareText("a".repeat(ConversationExportPolicy.MAX_BYTES + 1)) == null)
      check(ConversationExportPolicy.prepareText("中".repeat(ConversationExportPolicy.MAX_BYTES / 2)) == null)
      check(ConversationExportPolicy.prepareText("😀".repeat(ConversationExportPolicy.MAX_BYTES / 4))!!.size == ConversationExportPolicy.MAX_BYTES)
      check(ConversationExportPolicy.prepareText("😀".repeat(ConversationExportPolicy.MAX_BYTES / 4 + 1)) == null)
    }
    test("empty, NUL or malformed UTF-16 cannot become a different saved document") {
      for (text in listOf("", " \n\t", "a\u0000b", "a\uD800", "\uDC00", "\uD800x", "\uD800\uD800")) {
        check(ConversationExportPolicy.prepareText(text) == null)
      }
    }
    test("only a clean content document authority is eligible for the picker result") {
      check(ConversationExportPolicy.safeDestination("content", "com.android.externalstorage.documents", null, null))
      for (scheme in listOf(null, "file", "https", "CONTENT")) {
        check(!ConversationExportPolicy.safeDestination(scheme, "provider", null, null))
      }
      for (authority in listOf(null, "", " ", "user@provider")) {
        check(!ConversationExportPolicy.safeDestination("content", authority, null, null))
      }
      check(!ConversationExportPolicy.safeDestination("content", "provider", "query", null))
      check(!ConversationExportPolicy.safeDestination("content", "provider", null, "fragment"))
    }
    test("export request codes never overlap other module picker ranges or recycle after exhaustion") {
      val allocator = ConversationExportRequestCodes()
      val allocated = (28001..28999).map { expected ->
        val code = allocator.next()
        check(code == expected)
        check(code != 4712 && code !in 18001..28000 && code !in 29001..31000)
        code
      }
      check(allocated.distinct().size == 999)
      // Every earlier code may still belong to an active or late callback. Never reuse any.
      repeat(10000) { check(allocator.next() == null) }
    }
    test("concurrent module instances sharing an allocator cannot issue the same active code") {
      val allocator = ConversationExportRequestCodes()
      val codes = java.util.concurrent.ConcurrentLinkedQueue<Int>()
      val workers = List(8) { Thread { repeat(250) { allocator.next()?.let(codes::add) } } }
      workers.forEach(Thread::start)
      workers.forEach(Thread::join)
      check(codes.size == 999)
      check(codes.toSet() == (28001..28999).toSet())
      check(allocator.next() == null)
    }
    println("Native conversation export policy tests: $passed passed")
  }
}
