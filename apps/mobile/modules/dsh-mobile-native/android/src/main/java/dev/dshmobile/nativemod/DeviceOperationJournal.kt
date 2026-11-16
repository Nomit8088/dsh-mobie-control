package dev.dshmobile.nativemod

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import java.security.MessageDigest

/** Only effect metadata and hashes persist. Never stores text, file bytes, screenshots or secrets. */
internal class DeviceOperationJournal(context: Context) : SQLiteOpenHelper(context, "device-control-operations-v2.db", null, 2) {
  init {
    setWriteAheadLoggingEnabled(true)
    writableDatabase.execSQL("UPDATE operations SET phase='settled', effect=CASE WHEN phase='dispatched' THEN 'unknown' ELSE 'not_started' END, verification='not_checked' WHERE phase!='settled'")
  }
  override fun onCreate(db: SQLiteDatabase) {
    db.execSQL("CREATE TABLE operations(source TEXT NOT NULL,task TEXT NOT NULL,operation TEXT NOT NULL,hash TEXT NOT NULL,phase TEXT NOT NULL,effect TEXT NOT NULL,verification TEXT NOT NULL,reason TEXT,created INTEGER NOT NULL,PRIMARY KEY(source,task,operation))")
  }
  override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
    // mobile/v2 deliberately retires all old remote bindings. Local assistant effect fences remain.
    if (oldVersion < 2) db.execSQL("DELETE FROM operations WHERE source LIKE 'host:%'")
  }

  @Synchronized fun accept(source: String, task: String, operation: String, hash: String): Map<String, Any?>? {
    val db = writableDatabase
    db.beginTransaction()
    try {
      val existing = get(source, task, operation)
      if (existing != null) {
        if (existing["requestHash"] != hash) controlFail("device/conflict", "operation ID reused with different input")
        db.setTransactionSuccessful()
        return existing
      }
      db.insertOrThrow("operations", null, ContentValues().apply {
        put("source", source); put("task", task); put("operation", operation); put("hash", hash)
        put("phase", "accepted"); put("effect", "not_started"); put("verification", "not_checked"); put("created", System.currentTimeMillis())
      })
      db.setTransactionSuccessful()
      return null
    } finally { db.endTransaction() }
  }
  @Synchronized fun dispatched(source: String, task: String, operation: String) = update(source, task, operation, "dispatched", "unknown", null)
  @Synchronized fun settle(source: String, task: String, operation: String, effect: String, reason: String?, verification: String = "not_checked") =
    update(source, task, operation, "settled", effect, reason, DeviceActionVerification.verification(mapOf("verification" to verification), effect != "executed"))
  private fun update(source: String, task: String, operation: String, phase: String, effect: String, reason: String?, verification: String = "not_checked") {
    writableDatabase.update("operations", ContentValues().apply { put("phase", phase); put("effect", effect); put("reason", reason); put("verification", verification) },
      "source=? AND task=? AND operation=?", arrayOf(source, task, operation))
  }
  @Synchronized fun get(source: String, task: String, operation: String): Map<String, Any?>? = readableDatabase.query(
    "operations", arrayOf("hash", "phase", "effect", "verification", "reason", "created"), "source=? AND task=? AND operation=?", arrayOf(source, task, operation), null, null, null,
  ).use { c -> if (!c.moveToFirst()) null else mapOf(
    "taskId" to task, "operationId" to operation, "requestHash" to c.getString(0), "phase" to c.getString(1),
    "effect" to c.getString(2), "verification" to c.getString(3), "reason" to c.getString(4), "createdAt" to c.getLong(5), "contentAvailable" to false,
  ) }
}

internal fun controlHash(value: Any?): String {
  fun canonical(v: Any?): String = when(v) {
    null -> "null"
    is Map<*, *> -> v.entries.sortedBy { it.key.toString() }.joinToString(",", "{", "}") { org.json.JSONObject.quote(it.key.toString()) + ":" + canonical(it.value) }
    is List<*> -> v.joinToString(",", "[", "]") { canonical(it) }
    is String -> org.json.JSONObject.quote(v)
    is Boolean -> v.toString()
    is Number -> v.toDouble().toString()
    else -> controlFail("protocol/args-invalid", "unsupported value")
  }
  return MessageDigest.getInstance("SHA-256").digest(canonical(value).toByteArray()).joinToString("") { "%02x".format(it) }
}
