package dev.dshmobile.nativemod

import java.net.URLDecoder
import java.net.URLEncoder

/** Android persistable READ/WRITE are bits 1/2; release only held bits omitted by the new mode. */
internal fun safPermissionBitsToRelease(existing: Int, requested: Int): Int = existing and requested.inv() and 3

/** A logical SAF path contains a persisted tree URI followed by encoded display-name segments. */
internal object SafPaths {
  data class Target(val tree: String, val names: List<String>)

  fun parse(path: String, roots: Collection<String>): Target {
    val tree = roots.filter { path == it || path.startsWith(it + "/") }.maxByOrNull { it.length }
      ?: throw SecurityException("SAF tree permission not granted")
    if (path == tree) return Target(tree, emptyList())
    val tail = path.substring(tree.length + 1)
    require(tail.isNotEmpty()) { "empty SAF path segment" }
    return Target(tree, tail.split('/').map { encoded ->
      require(encoded.isNotEmpty()) { "empty SAF path segment" }
      val name = try { URLDecoder.decode(encoded, "UTF-8") } catch (_: IllegalArgumentException) {
        throw IllegalArgumentException("invalid SAF path encoding")
      }
      validateName(name)
      require(encode(name) == encoded) { "non-canonical SAF path segment" }
      name
    })
  }

  fun child(parent: String, name: String): String {
    validateName(name)
    return parent + "/" + encode(name)
  }

  private fun validateName(name: String) {
    require(name.isNotEmpty() && name != "." && name != ".." && name.none { it == '/' || it == '\\' || it.code < 32 || it.code == 127 }) {
      "invalid SAF document name"
    }
  }

  private fun encode(name: String): String = URLEncoder.encode(name, "UTF-8")
    .replace("+", "%20").replace("%21", "!").replace("%27", "'")
    .replace("%28", "(").replace("%29", ")").replace("%7E", "~")
}
