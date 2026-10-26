package dev.dshmobile.nativemod

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream

/** Standalone JVM tests execute the production SAF path/traversal/read/write engine. */
class SafTreeAccessTest {
  companion object {
    @JvmStatic fun main(args: Array<String>) {
      val suite = SafTreeAccessTest()
      val tests = listOf(
        suite::pathsRoundTripEncodedNames,
        suite::permissionDowngradeReleasesOnlyUnrequestedHeldBits,
        suite::rejectsTraversalAndForeignTrees,
        suite::choosesExactLongestPersistedRoot,
        suite::listPathsAreDirectlyReadable,
        suite::windowReadHonoursOffsetAndEof,
        suite::readBeyondEndAndEmptyFiles,
        suite::readsProviderWithUnknownSize,
        suite::skipFallbackStillHonoursOffset,
        suite::readOnlyGrantCannotWrite,
        suite::writesCreateOverwriteAndAppend,
        suite::rejectsMissingParentsAndDirectoryTargets,
        suite::revocationBeforeWritePreventsMutation,
        suite::rejectsProviderRenamingBeforeWriting,
        suite::limitsPayloadBeforeCreatingFile,
        suite::rejectsInvalidProviderNames,
        suite::propagatesProviderErrors,
      )
      tests.forEach { it(); println("PASS ${it.name}") }
      println("SAF engine regression: ${tests.size} passed")
    }
  }

  private val tree = "content://test.documents/tree/primary%3ADownload"
  private class Store(val tree: String) : SafDocumentStore {
    data class Node(val id: String, val parent: String?, var name: String, var data: ByteArray?, val unknownSize: Boolean = false)
    val nodes = linkedMapOf("root" to Node("root", null, "Download", null))
    var readAllowed = true
    var writeAllowed = true
    var skipDisabled = false
    var renamedCreation = false
    var writes = 0
    var afterLookup: (() -> Unit)? = null
    var failRead = false
    fun add(name: String, data: String? = null, parent: String = "root", unknownSize: Boolean = false): Node {
      val id = "opaque-${nodes.size}"
      return Node(id, parent, name, data?.toByteArray(), unknownSize).also { nodes[id] = it }
    }
    private fun doc(node: Node) = SafDocument(node.id, node.name,
      if (node.data == null) SAF_DIRECTORY_MIME else "text/plain",
      if (node.unknownSize) null else node.data?.size?.toLong())
    override fun roots(write: Boolean) = if (if (write) writeAllowed else readAllowed) listOf(tree) else emptyList()
    override fun root(tree: String): SafDocument { check(tree == this.tree); return doc(nodes.getValue("root")) }
    override fun children(tree: String, parentId: String, limit: Int) = nodes.values.filter { it.parent == parentId }.take(limit).map(::doc)
    override fun findChild(tree: String, parentId: String, name: String): SafDocument? {
      val result = nodes.values.singleOrNull { it.parent == parentId && it.name == name }?.let(::doc)
      afterLookup?.invoke()
      return result
    }
    override fun createFile(tree: String, parentId: String, name: String): SafDocument =
      doc(add(if (renamedCreation) "$name (1)" else name, "", parentId))
    override fun openRead(tree: String, id: String): InputStream {
      check(readAllowed)
      if (failRead) throw java.io.IOException("provider unavailable")
      return object : ByteArrayInputStream(nodes.getValue(id).data!!) {
        override fun skip(n: Long): Long = if (skipDisabled) 0 else super.skip(n)
      }
    }
    override fun openWrite(tree: String, id: String, append: Boolean): OutputStream {
      check(writeAllowed)
      writes++
      return object : ByteArrayOutputStream() {
        override fun close() {
          val node = nodes.getValue(id)
          node.data = (if (append) node.data!! else byteArrayOf()) + toByteArray()
          super.close()
        }
      }
    }
  }
  private inline fun rejects(action: () -> Unit) {
    var rejected = false
    try { action() } catch (_: Exception) { rejected = true }
    check(rejected) { "expected rejection" }
  }
  private fun bytes(window: SafTreeAccess.Window) = String(window.data)

  private fun permissionDowngradeReleasesOnlyUnrequestedHeldBits() {
    check(safPermissionBitsToRelease(3, 1) == 2) // rw -> ro drops WRITE
    check(safPermissionBitsToRelease(3, 2) == 1) // rw -> write-only drops READ
    check(safPermissionBitsToRelease(1, 1) == 0)
    check(safPermissionBitsToRelease(2, 2) == 0)
    check(safPermissionBitsToRelease(1, 3) == 0)
    check(safPermissionBitsToRelease(0, 1) == 0)
    check(safPermissionBitsToRelease(3 or 64, 1) == 2) // never release unrelated flags
  }

  private fun pathsRoundTripEncodedNames() {
    for (name in listOf("发票 10月.pdf", "a+b%23.txt", "!'()*~.txt", "100%.txt", "emoji😀.png", "a#b?c.txt")) {
      val path = SafPaths.child(tree, name)
      check(SafPaths.parse(path, listOf(tree)).names == listOf(name))
    }
    check(SafPaths.child(tree, "a b+c") == "$tree/a%20b%2Bc")
  }
  private fun rejectsTraversalAndForeignTrees() {
    for (suffix in listOf("/..", "/.", "/%2E%2E", "/%2e%2e", "/a/../b", "//a", "/a/", "/a%2Fb", "/a%5Cb", "/%00", "/%ZZ", "/%FF", "/a+b")) {
      rejects { SafPaths.parse(tree + suffix, listOf(tree)) }
    }
    for (path in listOf("$tree-evil/a", "content://other/tree/x/a", "file:///tmp/a", "content://test.documents/document/outside")) {
      rejects { SafPaths.parse(path, listOf(tree)) }
    }
    rejects { SafPaths.child(tree, "../x") }
    rejects { SafPaths.child(tree, "..") }
  }
  private fun choosesExactLongestPersistedRoot() {
    val nested = "$tree/nested"
    val parsed = SafPaths.parse("$nested/a.txt", listOf(tree, nested))
    check(parsed.tree == nested && parsed.names == listOf("a.txt"))
  }
  private fun listPathsAreDirectlyReadable() {
    val store = Store(tree)
    val folder = store.add("中文 目录")
    store.add("file #1.txt", "hello", folder.id)
    val access = SafTreeAccess(store)
    val directory = access.list(tree, 10).single()
    val file = access.list(directory.path, 10).single()
    check(file.path == "$tree/%E4%B8%AD%E6%96%87%20%E7%9B%AE%E5%BD%95/file%20%231.txt")
    check(bytes(access.read(file.path, 0, 10)) == "hello")
    check(access.list(tree, 0).size == 1)
  }
  private fun windowReadHonoursOffsetAndEof() {
    val store = Store(tree); store.add("a", "abcdef")
    val access = SafTreeAccess(store)
    val first = access.read("$tree/a", 1, 3)
    check(bytes(first) == "bcd" && !first.eof && first.bytes == 6L)
    val tail = access.read("$tree/a", 4, 2)
    check(bytes(tail) == "ef" && tail.eof)
    rejects { access.read("$tree/a", -1, 3) }
  }
  private fun readBeyondEndAndEmptyFiles() {
    val store = Store(tree); store.add("a", "abc"); store.add("empty", "")
    val access = SafTreeAccess(store)
    check(access.read("$tree/a", 100, 3).let { it.eof && it.data.isEmpty() && it.bytes == 3L })
    check(access.read("$tree/empty", 0, 3).let { it.eof && it.data.isEmpty() && it.bytes == 0L })
    rejects { access.read(tree, 0, 3) }
  }
  private fun readsProviderWithUnknownSize() {
    val store = Store(tree); store.add("a", "abcdef", unknownSize = true)
    val access = SafTreeAccess(store)
    check(access.read("$tree/a", 0, 2).bytes == -1L)
    check(access.read("$tree/a", 4, 2).let { bytes(it) == "ef" && it.eof && it.bytes == 6L })
    check(access.read("$tree/a", 100, 2).let { it.data.isEmpty() && it.bytes == 6L })
  }
  private fun skipFallbackStillHonoursOffset() {
    val store = Store(tree); store.add("a", "abcdef"); store.skipDisabled = true
    check(bytes(SafTreeAccess(store).read("$tree/a", 3, 2)) == "de")
  }
  private fun readOnlyGrantCannotWrite() {
    val store = Store(tree); store.add("a", "abc"); store.writeAllowed = false
    val access = SafTreeAccess(store)
    check(bytes(access.read("$tree/a", 0, 3)) == "abc")
    rejects { access.write("$tree/a", "x".toByteArray(), false) }
    rejects { access.write("$tree/new", "x".toByteArray(), false) }
    check(store.writes == 0 && store.nodes.size == 2)
    store.readAllowed = false
    rejects { access.list(tree, 10) }
    rejects { access.read("$tree/a", 0, 3) }
  }
  private fun writesCreateOverwriteAndAppend() {
    val store = Store(tree); val folder = store.add("dir")
    val access = SafTreeAccess(store)
    check(access.write("$tree/dir/a", "abcdef".toByteArray(), false) == 6L)
    access.write("$tree/dir/a", "x".toByteArray(), false)
    access.write("$tree/dir/a", "yz".toByteArray(), true)
    val node = store.nodes.values.single { it.name == "a" && it.parent == folder.id }
    check(String(node.data!!) == "xyz" && store.writes == 3)
    check(bytes(access.read(access.list("$tree/dir", 10).single().path, 0, 10)) == "xyz")
  }
  private fun rejectsMissingParentsAndDirectoryTargets() {
    val store = Store(tree); store.add("dir"); store.add("file", "abc")
    val access = SafTreeAccess(store)
    rejects { access.write("$tree/missing/file", byteArrayOf(1), false) }
    rejects { access.write(tree, byteArrayOf(1), false) }
    rejects { access.write("$tree/dir", byteArrayOf(1), false) }
    rejects { access.list("$tree/file", 10) }
    rejects { access.read("$tree/file/subfile", 0, 10) }
    check(store.writes == 0 && store.nodes.size == 3)
  }
  private fun revocationBeforeWritePreventsMutation() {
    val store = Store(tree); val file = store.add("a", "old")
    store.afterLookup = { store.writeAllowed = false }
    rejects { SafTreeAccess(store).write("$tree/a", "new".toByteArray(), false) }
    check(store.writes == 0 && String(file.data!!) == "old")
  }
  private fun rejectsProviderRenamingBeforeWriting() {
    val store = Store(tree); store.renamedCreation = true
    rejects { SafTreeAccess(store).write("$tree/a", byteArrayOf(1), false) }
    check(store.writes == 0)
  }
  private fun limitsPayloadBeforeCreatingFile() {
    val store = Store(tree)
    rejects { SafTreeAccess(store).write("$tree/a", ByteArray(SafTreeAccess.MAX_BYTES + 1), false) }
    check(store.nodes.size == 1 && store.writes == 0)
    store.add("large", "x".repeat(SafTreeAccess.MAX_BYTES + 10))
    check(SafTreeAccess(store).read("$tree/large", 0, Int.MAX_VALUE).data.size == SafTreeAccess.MAX_BYTES)
  }
  private fun rejectsInvalidProviderNames() {
    val store = Store(tree); store.add("../outside", "x")
    rejects { SafTreeAccess(store).list(tree, 10) }
  }
  private fun propagatesProviderErrors() {
    val store = Store(tree); store.add("a", "x"); store.failRead = true
    rejects { SafTreeAccess(store).read("$tree/a", 0, 10) }
  }
}
