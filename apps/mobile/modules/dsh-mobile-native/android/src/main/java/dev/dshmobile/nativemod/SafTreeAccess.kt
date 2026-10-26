package dev.dshmobile.nativemod

import java.io.ByteArrayOutputStream
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream

internal data class SafDocument(val id: String, val name: String, val mime: String, val bytes: Long?) {
  val directory: Boolean get() = mime == SAF_DIRECTORY_MIME
}
internal const val SAF_DIRECTORY_MIME = "vnd.android.document/directory"

/** Provider seam makes the same traversal and window/write implementation testable on the JVM. */
internal interface SafDocumentStore {
  fun roots(write: Boolean): List<String>
  fun root(tree: String): SafDocument
  fun children(tree: String, parentId: String, limit: Int): List<SafDocument>
  fun findChild(tree: String, parentId: String, name: String): SafDocument?
  fun createFile(tree: String, parentId: String, name: String): SafDocument
  fun openRead(tree: String, id: String): InputStream
  fun openWrite(tree: String, id: String, append: Boolean): OutputStream
}

internal class SafTreeAccess(private val store: SafDocumentStore) {
  data class Entry(val name: String, val path: String, val directory: Boolean, val bytes: Long?)
  data class Window(val data: ByteArray, val bytes: Long, val eof: Boolean)

  fun roots(write: Boolean): List<String> = store.roots(write)

  fun list(path: String, max: Int): List<Entry> {
    val target = target(path, false)
    val parent = resolve(target.tree, target.names)
    if (!parent.directory) throw IOException("SAF target is not a directory")
    return store.children(target.tree, parent.id, max.coerceIn(1, 200)).sortedBy { it.name }.map { child ->
      Entry(child.name, SafPaths.child(path, child.name), child.directory, child.bytes)
    }
  }

  fun read(path: String, offset: Long, maxBytes: Int): Window {
    require(offset >= 0) { "offset must be nonnegative" }
    val target = target(path, false)
    val document = resolve(target.tree, target.names)
    if (document.directory) throw IOException("SAF target is not a regular file")
    val limit = maxBytes.coerceIn(1, MAX_BYTES)
    val wantedOffset = document.bytes?.let { offset.coerceAtMost(it) } ?: offset
    target(path, false)
    return store.openRead(target.tree, document.id).use { stream ->
      var remaining = wantedOffset
      while (remaining > 0) {
        val skipped = stream.skip(remaining)
        if (skipped > 0) remaining -= skipped
        else if (stream.read() == -1) break
        else remaining--
      }
      val output = ByteArrayOutputStream(limit)
      val buffer = ByteArray(minOf(8192, limit))
      while (output.size() < limit) {
        val count = stream.read(buffer, 0, minOf(buffer.size, limit - output.size()))
        if (count == -1) break
        if (count == 0) throw IOException("SAF provider stalled while reading")
        output.write(buffer, 0, count)
      }
      val data = output.toByteArray()
      val eof = stream.read() == -1
      // Cloud providers may not expose a total size. -1 explicitly means unknown until EOF.
      Window(data, document.bytes ?: if (eof) wantedOffset - remaining + data.size else -1L, eof)
    }
  }

  fun write(path: String, data: ByteArray, append: Boolean): Long {
    require(data.size <= MAX_BYTES) { "SAF write exceeds 180 KiB" }
    val target = target(path, true)
    require(target.names.isNotEmpty()) { "cannot write a SAF tree root" }
    val parent = resolve(target.tree, target.names.dropLast(1))
    if (!parent.directory) throw IOException("SAF parent is not a directory")
    val name = target.names.last()
    val existing = store.findChild(target.tree, parent.id, name)
    if (existing?.directory == true) throw IOException("SAF target is a directory")
    target(path, true)
    val document = existing ?: store.createFile(target.tree, parent.id, name)
    if (document.name != name || document.directory) throw IOException("SAF provider created an unexpected document")
    target(path, true)
    store.openWrite(target.tree, document.id, append).use {
      it.write(data)
      it.flush()
    }
    return data.size.toLong()
  }

  private fun target(path: String, write: Boolean): SafPaths.Target = SafPaths.parse(path, store.roots(write))

  private fun resolve(tree: String, names: List<String>): SafDocument {
    var document = store.root(tree)
    for (name in names) {
      if (!document.directory) throw IOException("SAF path traverses a regular file")
      document = store.findChild(tree, document.id, name) ?: throw FileNotFoundException("SAF document not found")
    }
    return document
  }

  companion object { const val MAX_BYTES = 180 * 1024 }
}
