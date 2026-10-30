package dev.dshmobile.nativemod

import java.time.LocalDate

/** Synchronous outbound policy only. Never changes Android nodes or action/readback values. */
internal object ScreenPrivacy {
  const val REDACTED = "[REDACTED]"
  const val MAX_NODES = 2000
  const val MAX_DEPTH = 40
  const val MAX_FIELD_CHARS = 16_384
  const val MAX_TOTAL_CHARS = 128 * 1024
  const val MAX_SCAN_MS = 120L

  data class Bounds(val left: Int, val top: Int, val right: Int, val bottom: Int) {
    val width: Long get() = right.toLong() - left
    val height: Long get() = bottom.toLong() - top
  }
  data class Node(val text: String? = null, val description: String? = null, val role: String? = null,
    val hint: String? = null, val viewId: String? = null, val password: Boolean = false,
    val editable: Boolean = false, val visible: Boolean = true, val bounds: Bounds? = null)
  data class Row(val text: String?, val description: String?, val role: String?)
  data class Plan(val rows: List<Row>, val regions: List<Bounds>, val complete: Boolean) {
    /** Cropped pixels retain screen scale. Reject ambiguous window screenshot geometry. */
    fun cropRegions(window: Bounds, width: Int, height: Int): List<Bounds>? {
      if (!complete || window.width != width.toLong() || window.height != height.toLong() || width <= 0 || height <= 0) return null
      return regions.map { region ->
        if (region.width <= 0 || region.height <= 0 || region.right <= window.left || region.left >= window.right ||
          region.bottom <= window.top || region.top >= window.bottom) return null
        // Cover the complete node plus a small raster/rounding margin before JPEG/scaling.
        Bounds((region.left.toLong() - window.left - 4).coerceIn(0, width.toLong()).toInt(),
          (region.top.toLong() - window.top - 4).coerceIn(0, height.toLong()).toInt(),
          (region.right.toLong() - window.left + 4).coerceIn(0, width.toLong()).toInt(),
          (region.bottom.toLong() - window.top + 4).coerceIn(0, height.toLong()).toInt())
      }
    }
  }

  /** Independent from maxNodes and serialized output budgets; the caller must report missing children. */
  class Scan(private val now: () -> Long) {
    private val started = now()
    private var entered = 0
    private var chars = 0
    private var complete = true
    private val nodes = mutableListOf<Node>()
    fun incomplete() { complete = false }
    fun enter(depth: Int): Boolean {
      if (depth > MAX_DEPTH || entered >= MAX_NODES || now() - started >= MAX_SCAN_MS) { incomplete(); return false }
      entered++
      return true
    }
    fun withinTime(): Boolean {
      if (now() - started >= MAX_SCAN_MS) { incomplete(); return false }
      return true
    }
    fun canReadChild(): Boolean {
      if (entered >= MAX_NODES) { incomplete(); return false }
      return withinTime()
    }
    fun add(node: Node): Int {
      val fields = listOf(node.text, node.description, node.role, node.hint, node.viewId)
      val size = fields.sumOf { it?.length?.toLong() ?: 0L }
      val safe = fields.all { it == null || it.length <= MAX_FIELD_CHARS } && size <= MAX_TOTAL_CHARS - chars
      if (!safe) incomplete() else chars += size.toInt()
      // An oversized value is never partly scanned/truncated and released as if it were safe.
      nodes.add(if (safe) node else node.copy(text = REDACTED, description = REDACTED, role = REDACTED,
        hint = null, viewId = null, password = true))
      return nodes.lastIndex
    }
    fun finish(): Plan {
      if (!withinTime() || !complete)
        return Plan(nodes.map { Row(it.text?.let { REDACTED }, it.description?.let { REDACTED }, it.role?.let { REDACTED }) }, emptyList(), false)
      val otpContext = nodes.any { otp(it) }
      val fragments = fragmentProtection(nodes, ::withinTime)
      val protected = nodes.mapIndexed { index, node -> node.password || otp(node) || otpContext && node.editable || index in fragments }
      val secrets = nodes.indices.filter { protected[it] }.flatMap { listOfNotNull(nodes[it].text, nodes[it].description) }
        .filter { it.isNotEmpty() && it != REDACTED }.distinct()
      val regions = mutableListOf<Bounds>()
      val rows = nodes.mapIndexed { index, node ->
        withinTime()
        fun clean(value: String?): String? {
          if (value == null) return null
          if (!complete || protected[index]) return REDACTED
          var result = maskValidated(value)
          if (otpContext) result = shortCode.replace(result, REDACTED)
          for (secret in secrets) {
            if (!withinTime()) return REDACTED
            result = result.replace(secret, REDACTED)
          }
          return result
        }
        val row = Row(clean(node.text), clean(node.description), clean(node.role))
        val metadataSensitive = listOf(node.hint, node.viewId).any { value -> value != null && clean(value) != value }
        if (node.visible && (protected[index] || metadataSensitive || row.text != node.text || row.description != node.description || row.role != node.role)) {
          val bounds = node.bounds
          if (bounds == null || bounds.width <= 0 || bounds.height <= 0) complete = false else regions.add(bounds)
        }
        row
      }
      // A late missing mapping must also fail closed for all text; this avoids partial OTP context.
      withinTime()
      return Plan(if (complete) rows else nodes.map { Row(it.text?.let { REDACTED }, it.description?.let { REDACTED }, it.role?.let { REDACTED }) }, regions, complete)
    }
  }

  fun otp(node: Node): Boolean = listOf(node.text, node.description, node.hint, node.viewId).any { value ->
    value != null && otpMarker.containsMatchIn(value)
  }

  private val otpMarker = Regex("(?i)(?:otp|one[ _-]?time[ _-]?(?:password|passcode|code)|verification[ _-]?code|verify[ _-]?code|sms[ _-]?(?:code|otp)|security[ _-]?code|auth(?:entication)?[ _-]?code|验证码|驗證碼|校验码|校驗碼|动态码|動態碼|短信码|短信碼|一次性密码|認証コード)")
  private val shortCode = Regex("(?<![0-9０-９])[0-9０-９]{1,8}(?![0-9０-９])")
  private val identity = Regex("(?<![0-9])[1-9](?:[ \\u00a0\\u2007\\u202f-]?[0-9]){16}[ \\u00a0\\u2007\\u202f-]?[0-9Xx](?![0-9])")
  private val card = Regex("(?<![0-9])[0-9](?:[ \\u00a0\\u2007\\u202f-]?[0-9]){12,18}(?![0-9])")
  private val provinces = setOf("11", "12", "13", "14", "15", "21", "22", "23", "31", "32", "33", "34", "35", "36", "37", "41", "42", "43", "44", "45", "46", "50", "51", "52", "53", "54", "61", "62", "63", "64", "65", "71", "81", "82", "91")

  private fun fragmentProtection(nodes: List<Node>, withinTime: () -> Boolean): Set<Int> {
    val protected = mutableSetOf<Int>()
    for (field in listOf<(Node) -> String?>({ it.text }, { it.description })) {
      val parts = nodes.mapIndexedNotNull { index, node -> field(node)?.let { raw ->
        val value = normalizeDigits(raw).filterNot { it == ' ' || it == '-' || it == '\u00a0' || it == '\u2007' || it == '\u202f' }
        index to value.takeIf { it.length in 1..19 && it.all { char -> char in '0'..'9' || char == 'X' || char == 'x' } }
      } }
      for (start in parts.indices) {
        if (!withinTime()) return protected
        val value = StringBuilder()
        for (end in start until minOf(parts.size, start + 19)) {
          val part = parts[end].second ?: break
          if (value.length + part.length > 19) break
          value.append(part)
          // A single field that already validates is masked in place by maskValidated;
          // whole-node protection is only needed when the identifier spans fragments.
          if (end > start && (validIdentity(value.toString()) || validCard(value.toString())))
            for (index in start..end) protected.add(parts[index].first)
        }
      }
    }
    return protected
  }

  private fun normalizeDigits(value: String): String = value.map { when (it) {
    in '０'..'９' -> '0' + (it - '０'); 'Ｘ' -> 'X'; 'ｘ' -> 'x'; else -> it
  } }.joinToString("")

  /** Fullwidth digits preserve offsets; only checksum-valid identifiers are masked in ordinary text. */
  fun maskValidated(value: String): String {
    val normalized = normalizeDigits(value)
    val ranges = mutableListOf<IntRange>()
    identity.findAll(normalized).filter { validIdentity(it.value.filter { char -> char in '0'..'9' || char == 'X' || char == 'x' }) }.forEach { ranges.add(it.range) }
    card.findAll(normalized).forEach { match ->
      // A card followed by a separate short number can be greedily matched as 19 digits.
      // Check each separated valid prefix instead of losing the original valid card.
      var digits = 0
      for (index in match.value.indices) {
        if (match.value[index] !in '0'..'9') continue
        digits++
        if (digits >= 13 && (index == match.value.lastIndex || match.value[index + 1] !in '0'..'9') && validCard(match.value.substring(0, index + 1)))
          ranges.add(match.range.first..match.range.first + index)
      }
    }
    if (ranges.isEmpty()) return value
    val ordered = ranges.sortedBy { it.first }
    val merged = mutableListOf<IntRange>()
    for (range in ordered) {
      val previous = merged.lastOrNull()
      if (previous != null && range.first <= previous.last) merged[merged.lastIndex] = previous.first..maxOf(previous.last, range.last)
      else merged.add(range)
    }
    val out = StringBuilder(); var end = 0
    for (range in merged) {
      out.append(value, end, range.first).append(REDACTED); end = range.last + 1
    }
    return out.append(value, end, value.length).toString()
  }

  fun validCard(value: String): Boolean {
    if (value.any { it !in '0'..'9' && it != ' ' && it != '-' && it != '\u00a0' && it != '\u2007' && it != '\u202f' }) return false
    val digits = value.filter { it in '0'..'9' }
    if (digits.length !in 13..19 || digits.toSet().size == 1) return false
    var sum = 0
    for (i in digits.indices) {
      var digit = digits[digits.lastIndex - i] - '0'
      if (i % 2 == 1) { digit *= 2; if (digit > 9) digit -= 9 }
      sum += digit
    }
    return sum % 10 == 0
  }

  fun validIdentity(value: String): Boolean {
    if (value.length != 18 || value.take(17).any { it !in '0'..'9' } || value.take(2) !in provinces || value.substring(14, 17) == "000") return false
    val year = value.substring(6, 10).toInt()
    if (year !in 1800..2099 || runCatching { LocalDate.of(year, value.substring(10, 12).toInt(), value.substring(12, 14).toInt()) }.isFailure) return false
    val weights = intArrayOf(7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2)
    val sum = (0..16).sumOf { (value[it] - '0') * weights[it] }
    return value.last().uppercaseChar() == "10X98765432"[sum % 11]
  }
}
