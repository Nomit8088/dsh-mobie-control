package dev.dshmobile.nativemod

import android.content.ContentResolver
import android.net.Uri
import android.provider.DocumentsContract
import java.io.FileNotFoundException
import java.io.IOException

/** Android adapter. Every URI is constructed from a persisted tree and a provider-returned ID. */
internal class SafFileAccess(private val resolver: ContentResolver) : SafDocumentStore {
  private val access = SafTreeAccess(this)
  private val projection = arrayOf(
    DocumentsContract.Document.COLUMN_DOCUMENT_ID,
    DocumentsContract.Document.COLUMN_DISPLAY_NAME,
    DocumentsContract.Document.COLUMN_MIME_TYPE,
    DocumentsContract.Document.COLUMN_SIZE,
  )

  override fun roots(write: Boolean): List<String> = resolver.persistedUriPermissions.filter {
    (if (write) it.isWritePermission else it.isReadPermission) && isTree(it.uri)
  }.map { it.uri.toString() }.distinct()

  fun list(path: String, max: Int): List<Map<String, Any>> = access.list(path, max).map { child ->
    mutableMapOf<String, Any>("name" to child.name, "path" to child.path, "kind" to if (child.directory) "directory" else "file")
      .apply { if (!child.directory && child.bytes != null) put("bytes", child.bytes) }
  }

  fun read(path: String, offset: Long, maxBytes: Int): Map<String, Any> {
    val window = access.read(path, offset, maxBytes)
    return mapOf("data" to android.util.Base64.encodeToString(window.data, android.util.Base64.NO_WRAP),
      "bytes" to window.bytes, "eof" to window.eof)
  }

  fun write(path: String, dataBase64: String, append: Boolean): Map<String, Any> {
    require(dataBase64.length <= ((SafTreeAccess.MAX_BYTES + 2) / 3) * 4) { "SAF write exceeds 180 KiB" }
    val data = android.util.Base64.decode(dataBase64, android.util.Base64.NO_WRAP)
    return mapOf("bytes" to access.write(path, data, append))
  }

  override fun root(tree: String): SafDocument {
    val treeUri = Uri.parse(tree)
    val uri = DocumentsContract.buildDocumentUriUsingTree(treeUri, DocumentsContract.getTreeDocumentId(treeUri))
    return queryDocument(uri)
  }

  override fun children(tree: String, parentId: String, limit: Int): List<SafDocument> {
    val uri = DocumentsContract.buildChildDocumentsUriUsingTree(Uri.parse(tree), parentId)
    return resolver.query(uri, projection, null, null, null)?.use { cursor ->
      val rows = mutableListOf<SafDocument>()
      while (rows.size < limit && cursor.moveToNext()) rows.add(document(cursor))
      rows
    } ?: throw IOException("SAF provider could not list directory")
  }

  override fun findChild(tree: String, parentId: String, name: String): SafDocument? {
    val uri = DocumentsContract.buildChildDocumentsUriUsingTree(Uri.parse(tree), parentId)
    val cursor = resolver.query(uri, projection, null, null, null) ?: throw IOException("SAF provider could not list parent")
    return cursor.use {
      var found: SafDocument? = null
      while (it.moveToNext()) {
        val child = document(it)
        if (child.name == name) {
          if (found != null) throw IOException("ambiguous SAF document name")
          found = child
        }
      }
      found
    }
  }

  override fun createFile(tree: String, parentId: String, name: String): SafDocument {
    val parent = DocumentsContract.buildDocumentUriUsingTree(Uri.parse(tree), parentId)
    val created = DocumentsContract.createDocument(resolver, parent, "application/octet-stream", name)
      ?: throw IOException("SAF provider refused document creation")
    if (created.scheme != "content" || created.authority != parent.authority) throw SecurityException("SAF provider returned an outside-tree URI")
    val id = DocumentsContract.getDocumentId(created)
    // Read it back through the original tree scope, never through an unscoped returned URI.
    val scoped = DocumentsContract.buildDocumentUriUsingTree(Uri.parse(tree), id)
    return queryDocument(scoped)
  }

  override fun openRead(tree: String, id: String) = resolver.openInputStream(
    DocumentsContract.buildDocumentUriUsingTree(Uri.parse(tree), id),
  ) ?: throw FileNotFoundException("SAF provider returned no readable stream")

  override fun openWrite(tree: String, id: String, append: Boolean) = resolver.openOutputStream(
    DocumentsContract.buildDocumentUriUsingTree(Uri.parse(tree), id), if (append) "wa" else "wt",
  ) ?: throw IOException("SAF provider returned no writable stream")

  private fun queryDocument(uri: Uri): SafDocument {
    val cursor = resolver.query(uri, projection, null, null, null) ?: throw FileNotFoundException("SAF document is unavailable")
    return cursor.use {
      if (!it.moveToFirst()) throw FileNotFoundException("SAF document no longer exists")
      document(it)
    }
  }

  private fun document(cursor: android.database.Cursor): SafDocument = SafDocument(
    cursor.getString(0) ?: throw IOException("SAF document ID missing"),
    cursor.getString(1) ?: throw IOException("SAF document name missing"),
    cursor.getString(2) ?: "application/octet-stream",
    if (cursor.isNull(3)) null else cursor.getLong(3).takeIf { it >= 0 },
  )

  private fun isTree(uri: Uri): Boolean = uri.scheme == "content" && uri.authority?.isNotEmpty() == true &&
    uri.query == null && uri.fragment == null && DocumentsContract.isTreeUri(uri) &&
    uri.pathSegments.size == 2 && uri.pathSegments[0] == "tree"
}
