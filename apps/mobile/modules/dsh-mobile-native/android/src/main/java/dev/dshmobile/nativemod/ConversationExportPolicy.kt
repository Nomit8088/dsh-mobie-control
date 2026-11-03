package dev.dshmobile.nativemod

/** No recycling: a timed-out picker or retired module may still deliver a late callback. */
internal class ConversationExportRequestCodes {
  private var last = FIRST - 1
  @Synchronized fun next(): Int? {
    if (last >= LAST) return null
    return ++last
  }
  companion object {
    // Module callback peers: SAF tree 4712; documents 18001..28000; diagnostics 29001..31000.
    const val FIRST = 28001
    const val LAST = 28999
  }
}

/** Text is intentionally user content. Native enforces the write budget and picker destination. */
internal object ConversationExportPolicy {
  const val SCHEMA_VERSION = 1
  const val MAX_BYTES = 512 * 1024
  fun prepareText(markdown: String): ByteArray? {
    if (markdown.isBlank() || markdown.length > MAX_BYTES || markdown.indexOf('\u0000') >= 0) return null
    // Reject malformed UTF-16 instead of silently changing reviewed text when encoding it.
    var index = 0
    while (index < markdown.length) {
      val unit = markdown[index++]
      if (Character.isHighSurrogate(unit)) {
        if (index >= markdown.length || !Character.isLowSurrogate(markdown[index++])) return null
      } else if (Character.isLowSurrogate(unit)) return null
    }
    return markdown.toByteArray(Charsets.UTF_8).takeIf { it.size <= MAX_BYTES }
  }
  fun safeDestination(scheme: String?, authority: String?, query: String?, fragment: String?): Boolean =
    scheme == "content" && !authority.isNullOrBlank() && !authority.contains('@') && query == null && fragment == null
}
