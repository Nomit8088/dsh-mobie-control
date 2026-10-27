package dev.dshmobile.nativemod

import java.security.MessageDigest

internal data class DeviceListingEntry(val identity: String, val fingerprint: String, val value: Map<String,Any?>)
internal object DeviceControlPaging {
  fun page(entries: List<DeviceListingEntry>, cursor: String?, max: Int): Map<String,Any?> {
    if(entries.size > 5000) controlFail("device/too-large", "directory exceeds bounded enumeration of 5000 entries")
    val sorted = entries.sortedBy { it.identity }
    if(sorted.zipWithNext().any { it.first.identity == it.second.identity }) controlFail("device/conflict", "provider returned duplicate document identities")
    val md = MessageDigest.getInstance("SHA-256")
    for(entry in sorted) { val value = "${entry.identity.length}:${entry.identity}${entry.fingerprint.length}:${entry.fingerprint}"; md.update(value.toByteArray(Charsets.UTF_8)) }
    val hash = md.digest().joinToString("") { "%02x".format(it) }
    val offset = if(cursor == null) 0 else {
      val match = Regex("^([a-f0-9]{64}):([0-9]{1,8})$").matchEntire(cursor) ?: controlFail("protocol/args-invalid", "invalid directory cursor")
      if(match.groupValues[1] != hash) controlFail("device/conflict", "directory changed; restart listing")
      match.groupValues[2].toInt()
    }
    if(offset !in 0..sorted.size) controlFail("protocol/args-invalid", "directory cursor offset invalid")
    val end = minOf(sorted.size,offset + max.coerceIn(1,200))
    return mutableMapOf<String,Any?>("entries" to sorted.subList(offset,end).map { it.value },"hasMore" to (end < sorted.size),"recursive" to false).apply {
      if(end < sorted.size) put("nextCursor", "$hash:$end")
    }
  }
}
