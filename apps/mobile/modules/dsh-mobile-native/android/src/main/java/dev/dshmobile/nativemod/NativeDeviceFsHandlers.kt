package dev.dshmobile.nativemod

import android.app.Activity
import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.CalendarContract
import android.provider.MediaStore
import android.util.Base64
import expo.modules.kotlin.Promise
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile

internal class NativeDeviceFsHandlers(
  private val contextProvider: () -> Context,
  private val activityProvider: () -> Activity?,
  private val safFilesProvider: () -> SafFileAccess,
  private val mediaStateProvider: () -> String,
  private val hasPermission: (String) -> Boolean,
  private val fsRootProvider: () -> String,
) {
  companion object {
    /** `MediaStore.DATE_ADDED` is unix **seconds**; the JS contract carries milliseconds. */
    private const val MILLIS_PER_SECOND = 1000L

    // MediaStore column names, taken from the platform declarations rather than from
    // Java interface constants: Images.Media/Video.Media only *declare* their own
    // EXTERNAL_CONTENT_URI and inherit the rest from ImageColumns/VideoColumns ->
    // MediaStore.MediaColumns -> BaseColumns, so re-deriving them here keeps every
    // string verified against android.jar (values in the comment on each line).
    private const val MEDIA_COLUMN_ID = "_id" // BaseColumns._ID
    private const val MEDIA_COLUMN_DISPLAY_NAME = "_display_name" // MediaColumns.DISPLAY_NAME
    private const val MEDIA_COLUMN_DATE_ADDED = "date_added" // MediaColumns.DATE_ADDED
    private const val MEDIA_COLUMN_WIDTH = "width" // MediaColumns.WIDTH
    private const val MEDIA_COLUMN_HEIGHT = "height" // MediaColumns.HEIGHT
    private const val MEDIA_COLUMN_MIME_TYPE = "mime_type" // MediaColumns.MIME_TYPE
    private const val MEDIA_COLUMN_SIZE = "_size" // MediaColumns.SIZE
  }

  fun list(root: String, max: Double, promise: Promise) {
    if (root.startsWith("content:")) {
      try { promise.resolve(safFilesProvider().list(root, max.toInt())) }
      catch (error: Throwable) { promise.rejectNative(error) }
      return
    }
    try {
      val base = File(fsRootProvider())
      val target = File(root)
      if (target != base && !target.canonicalPath.startsWith(base.canonicalPath + "/")) {
        throw IllegalArgumentException("root outside the app's allowed roots")
      }
      if (!target.exists() || !target.isDirectory) {
        throw IllegalArgumentException("root is not a directory")
      }
      val entries = target.listFiles()
        ?.sortedBy { it.name }
        ?.take(max.toInt().coerceAtMost(200))
        ?.map { file ->
          mapOf(
            "name" to file.name,
            "path" to file.absolutePath,
            "kind" to if (file.isDirectory) "directory" else "file",
            *(if (file.isFile) arrayOf("bytes" to file.length()) else emptyArray<Pair<String, Any>>()),
          )
        }
        ?: emptyList<Map<String, Any?>>()
      promise.resolve(entries)
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun read(path: String, offset: Double, maxBytes: Double, promise: Promise) {
    if (path.startsWith("content:")) {
      try { promise.resolve(safFilesProvider().read(path, offset.toLong(), maxBytes.toInt())) }
      catch (error: Throwable) { promise.rejectNative(error) }
      return
    }
    try {
      val base = File(fsRootProvider())
      val file = File(path)
      if (!file.canonicalPath.startsWith(base.canonicalPath + "/") && file != base) {
        throw IllegalArgumentException("path outside the app's allowed roots")
      }
      if (!file.exists() || !file.isFile) throw IllegalArgumentException("not a regular file")
      val size = file.length()
      val start = offset.toLong().coerceIn(0, size)
      val length = maxBytes.toLong().coerceAtMost(180 * 1024).coerceAtMost(size - start)
      RandomAccessFile(file, "r").use { raf ->
        raf.seek(start)
        val buffer = ByteArray(length.toInt())
        raf.readFully(buffer)
        val encoded = Base64.encodeToString(buffer, Base64.NO_WRAP)
        promise.resolve(
          mapOf(
            "data" to encoded,
            "bytes" to size,
            "eof" to (start + length >= size),
          )
        )
      }
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun mediaRecent(limit: Double, days: Double?, promise: Promise) {
    try {
      if (mediaStateProvider() == "denied") throw SecurityException("media read permission not granted")
      val context = contextProvider()
      val now = System.currentTimeMillis()
      val since = if (days != null) now - (days.toLong() * 86_400_000L) else 0L
      val count = limit.toInt().coerceAtMost(100)

      fun queryCollection(collectionUri: Uri, kind: String): List<Map<String, Any?>> {
        val projection = arrayOf(
          MEDIA_COLUMN_ID,
          MEDIA_COLUMN_DISPLAY_NAME,
          MEDIA_COLUMN_DATE_ADDED,
          MEDIA_COLUMN_WIDTH,
          MEDIA_COLUMN_HEIGHT,
          MEDIA_COLUMN_MIME_TYPE,
          MEDIA_COLUMN_SIZE,
        )
        val selection = if (since > 0) "$MEDIA_COLUMN_DATE_ADDED >= ?" else null
        val selectionArgs = if (since > 0) arrayOf((since / MILLIS_PER_SECOND).toString()) else null
        val rows = mutableListOf<Map<String, Any?>>()
        context.contentResolver.query(
          collectionUri,
          projection,
          selection,
          selectionArgs,
          "$MEDIA_COLUMN_DATE_ADDED DESC",
        )?.use { cursor ->
          while (cursor.moveToNext() && rows.size < count) {
            rows.add(
              mapOf(
                "id" to cursor.getLong(0),
                "name" to cursor.getString(1),
                "dateAddedMs" to (cursor.getLong(2) * MILLIS_PER_SECOND),
                "width" to cursor.getInt(3),
                "height" to cursor.getInt(4),
                "mime" to cursor.getString(5),
                "bytes" to cursor.getLong(6),
                "kind" to kind,
              )
            )
          }
        }
        return rows
      }

      val selected = android.os.Build.VERSION.SDK_INT >= 34 &&
        hasPermission(android.Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
      val legacy = android.os.Build.VERSION.SDK_INT < 33 &&
        hasPermission(android.Manifest.permission.READ_EXTERNAL_STORAGE)
      val images = if (legacy || selected || hasPermission(android.Manifest.permission.READ_MEDIA_IMAGES)) queryCollection(
        MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
        "image",
      ) else emptyList()
      val videos = if (legacy || selected || hasPermission(android.Manifest.permission.READ_MEDIA_VIDEO)) queryCollection(
        MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
        "video",
      ) else emptyList()

      val items = (images + videos)
        .sortedByDescending { (it["dateAddedMs"] as? Long) ?: 0L }
        .take(count)

      promise.resolve(items)
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun calendarUpcoming(days: Double, max: Double, promise: Promise) {
    try {
      if (!hasPermission(android.Manifest.permission.READ_CALENDAR)) {
        throw SecurityException("READ_CALENDAR not granted")
      }
      val context = contextProvider()
      val now = System.currentTimeMillis()
      val until = now + (days.toLong().coerceIn(1, 31) * 86_400_000L)
      val builder = CalendarContract.Instances.CONTENT_URI.buildUpon()
      ContentUris.appendId(builder, now)
      ContentUris.appendId(builder, until)
      val projection = arrayOf(
        CalendarContract.Instances.TITLE,
        CalendarContract.Instances.BEGIN,
        CalendarContract.Instances.END,
        CalendarContract.Instances.ALL_DAY,
        CalendarContract.Instances.CALENDAR_DISPLAY_NAME,
      )
      val events = mutableListOf<Map<String, Any?>>()
      context.contentResolver.query(builder.build(), projection, null, null, "${CalendarContract.Instances.BEGIN} ASC")
        ?.use { cursor ->
          while (cursor.moveToNext() && events.size < max.toInt().coerceAtMost(100)) {
            events.add(
              mapOf(
                "title" to cursor.getString(0),
                "beginMs" to cursor.getLong(1),
                "endMs" to cursor.getLong(2),
                "allDay" to (cursor.getInt(3) == 1),
                "calendar" to cursor.getString(4),
              )
            )
          }
        }
      promise.resolve(events)
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun write(path: String, dataBase64: String, append: Boolean, promise: Promise) {
    if (path.startsWith("content:")) {
      try { promise.resolve(safFilesProvider().write(path, dataBase64, append)) }
      catch (error: Throwable) { promise.rejectNative(error) }
      return
    }
    try {
      val base = File(fsRootProvider())
      val file = File(path)
      if (!file.canonicalPath.startsWith(base.canonicalPath + "/") && file != base) {
        throw IllegalArgumentException("path outside the app's allowed roots")
      }
      file.parentFile?.mkdirs()
      val bytes = Base64.decode(dataBase64, Base64.NO_WRAP)
      FileOutputStream(file, append).use { out ->
        out.write(bytes)
        out.flush()
      }
      promise.resolve(mapOf("bytes" to bytes.size.toLong()))
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun openCalendarDraft(title: String, beginMs: Double?, endMs: Double?, note: String?, promise: Promise) {
    try {
      val activity = activityProvider()
        ?: throw IllegalArgumentException("return to the app first")
      val intent = Intent(Intent.ACTION_INSERT)
        .setData(CalendarContract.Events.CONTENT_URI)
        .putExtra(CalendarContract.Events.TITLE, title)
      if (beginMs != null) {
        intent.putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, beginMs.toLong())
      }
      if (endMs != null) {
        intent.putExtra(CalendarContract.EXTRA_EVENT_END_TIME, endMs.toLong())
      }
      if (note != null) intent.putExtra(CalendarContract.Events.DESCRIPTION, note)
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      activity.startActivity(intent)
      promise.resolve(true)
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun openSmsDraft(phoneNumber: String, body: String, promise: Promise) {
    try {
      val activity = activityProvider()
        ?: throw IllegalArgumentException("return to the app first")
      val intent = Intent(Intent.ACTION_SENDTO)
        .setData(Uri.parse("smsto:" + phoneNumber))
        .putExtra("sms_body", body)
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      activity.startActivity(intent)
      promise.resolve(true)
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun openDeepLink(url: String, promise: Promise) {
    try {
      val activity = activityProvider()
        ?: throw IllegalArgumentException("return to the app first")
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      activity.startActivity(intent)
      promise.resolve(true)
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }
}
