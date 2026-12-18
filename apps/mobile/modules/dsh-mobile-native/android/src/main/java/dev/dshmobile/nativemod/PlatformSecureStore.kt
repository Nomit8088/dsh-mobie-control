package dev.dshmobile.nativemod

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.system.Os
import android.system.OsConstants
import java.io.RandomAccessFile
import java.security.MessageDigest
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Stable failure codes for the platform secure store. Storage errors are never swallowed. */
internal class PlatformSecureStoreException(val code: String, message: String) : Exception(message) {
  companion object {
    const val INVALID_KEY = "storage/invalid-key"
    const val READ_FAILED = "storage/read"
    const val WRITE_FAILED = "storage/write"
    const val DELETE_FAILED = "storage/delete"
    const val DECRYPT_FAILED = "storage/decrypt"
  }
}

/**
 * Durable, encrypted store for the App's platform credentials (phase C, item 16).
 *
 * The single platform login/refresh record and the platform scope must survive a process death but
 * never leave the device in cleartext. Values are AES-GCM encrypted with a non-exportable key held in
 * the AndroidKeyStore and committed to an [AtomicFile] under `noBackupFilesDir` (device-transfer /
 * backup excluded because the key never leaves this device).
 *
 * Failure semantics (design §9 C01): a write returns normally ONLY after `finishWrite` commits, and a
 * delete surfaces its real failure. Callers must therefore treat any thrown error as "not persisted /
 * not safely retired" and keep a recoverable state — they may never claim a safe logout by only
 * clearing memory. Verification here is compile-only; Keystore + AtomicFile behaviour is device/A-04
 * work.
 */
internal class PlatformSecureStore(
  context: Context,
  fileName: String = "dsh-mobile-platform-secrets.json",
) {
  private val file = AtomicFile(File(context.applicationContext.noBackupFilesDir, fileName))
  private val mutexFile = File(file.baseFile.path + ".lock")
  private val witness = AtomicFile(File(file.baseFile.path + ".dispatch"))

  // All users of this encrypted map participate, including credential and notification writes.
  private inline fun <T> exclusive(block: () -> T): T = synchronized(processLock) {
    RandomAccessFile(mutexFile, "rw").use { handle ->
      handle.channel.lock().use { block() }
    }
  }

  private fun sha256(raw: String): String = MessageDigest.getInstance("SHA-256")
    .digest(raw.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

  private fun syncDirectory() {
    // Android's public SDK omits O_DIRECTORY. Validate the opened descriptor before syncing.
    val fd = Os.open(file.baseFile.parent!!, OsConstants.O_RDONLY or OsConstants.O_NONBLOCK, 0)
    try {
      check(OsConstants.S_ISDIR(Os.fstat(fd).st_mode))
      Os.fsync(fd)
    } finally { Os.close(fd) }
  }

  private fun checkWitness(records: Map<String,String>) {
    val raw = records[LOCKS]?.let(::decrypt)
    val guard = records[GUARD]?.let(::decrypt)
    check((raw == null && guard == null) || (raw != null && sha256(raw) == guard))
    if (records.containsKey(WITNESS) || witness.baseFile.exists() || File(witness.baseFile.path + ".bak").exists()) {
      check(guard != null && witness.openRead().use { it.readBytes().decodeToString() } == guard)
    }
  }

  fun commitDispatchLocks(oldRaw: String?, oldGuard: String?, raw: String, digest: String) = exclusive {
    val records = readRecords()
    checkWitness(records)
    check(records[LOCKS]?.let(::decrypt) == oldRaw && records[GUARD]?.let(::decrypt) == oldGuard)
    check(raw.length <= 8192 * 192 && sha256(raw) == digest)
    records[LOCKS] = encrypt(raw)
    records[GUARD] = encrypt(digest)
    records[WITNESS] = encrypt("v1")
    // A crash between the independent witness and the atomic pair freezes the next open.
    val stream = witness.startWrite()
    try {
      stream.write(digest.toByteArray(Charsets.UTF_8))
      stream.fd.sync()
      witness.finishWrite(stream)
    } catch (error: Throwable) {
      witness.failWrite(stream)
      throw error
    }
    syncDirectory()
    check(witness.openRead().use { it.readBytes().decodeToString() } == digest)
    writeRecords(records)
    syncDirectory()
    val committed = readRecords()
    check(committed == records)
    checkWitness(committed)
  }
  private val random = SecureRandom()

  fun get(logicalKey: String): String? = exclusive {
    validateKey(logicalKey)
    val records = readRecords()
    if (logicalKey == LOCKS || logicalKey == GUARD) checkWitness(records)
    val record = records[logicalKey] ?: return@exclusive null
    decrypt(record)
  }

  fun set(logicalKey: String, value: String) = exclusive {
    validateKey(logicalKey)
    val records = readRecords()
    check(logicalKey != LOCKS && logicalKey != GUARD)
    records[logicalKey] = encrypt(value)
    writeRecords(records)
  }

  fun delete(logicalKey: String) = exclusive {
    validateKey(logicalKey)
    val records = readRecords()
    check(logicalKey != LOCKS && logicalKey != GUARD)
    if (records.remove(logicalKey) == null) return@exclusive
    writeRecords(records)
  }

  fun keys(prefix: String = ""): List<String> = exclusive {
    readRecords().keys.filter { it.startsWith(prefix) }.sorted()
  }

  private fun validateKey(logicalKey: String) {
    if (logicalKey == WITNESS || logicalKey.isBlank() || logicalKey.length > 200) {
      throw PlatformSecureStoreException(PlatformSecureStoreException.INVALID_KEY, "invalid platform storage key")
    }
  }

  private fun secretKey(): SecretKey {
    val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
    (keyStore.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
    generator.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setRandomizedEncryptionRequired(true)
        .build(),
    )
    return generator.generateKey()
  }

  private fun encrypt(value: String): String {
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, secretKey())
    val iv = cipher.iv
    val ciphertext = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
    val packed = ByteArray(iv.size + ciphertext.size)
    iv.copyInto(packed, 0)
    ciphertext.copyInto(packed, iv.size)
    return Base64Url.encode(packed)
  }

  private fun decrypt(record: String): String {
    val packed = try {
      Base64Url.decode(record)
    } catch (_: Throwable) {
      throw PlatformSecureStoreException(PlatformSecureStoreException.DECRYPT_FAILED, "corrupt platform secret")
    }
    if (packed.size <= IV_BYTES) {
      throw PlatformSecureStoreException(PlatformSecureStoreException.DECRYPT_FAILED, "corrupt platform secret")
    }
    return try {
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(TAG_BITS, packed, 0, IV_BYTES))
      String(cipher.doFinal(packed, IV_BYTES, packed.size - IV_BYTES), Charsets.UTF_8)
    } catch (_: Throwable) {
      throw PlatformSecureStoreException(PlatformSecureStoreException.DECRYPT_FAILED, "cannot decrypt platform secret")
    }
  }

  private fun readRecords(): LinkedHashMap<String, String> {
    if (!file.baseFile.exists() && !File(file.baseFile.path + ".bak").exists()) return LinkedHashMap()
    val bytes = try {
      file.openRead().use { it.readBytes() }
    } catch (_: Throwable) {
      throw PlatformSecureStoreException(PlatformSecureStoreException.READ_FAILED, "cannot read platform store")
    }
    if (bytes.isEmpty()) throw PlatformSecureStoreException(PlatformSecureStoreException.READ_FAILED, "empty platform store")
    val json = try {
      JSONObject(String(bytes, Charsets.UTF_8))
    } catch (_: Throwable) {
      throw PlatformSecureStoreException(PlatformSecureStoreException.READ_FAILED, "corrupt platform store")
    }
    val records = LinkedHashMap<String, String>()
    val names = json.names() ?: return records
    for (index in 0 until names.length()) {
      val name = names.getString(index)
      records[name] = json.getString(name)
    }
    return records
  }

  private fun writeRecords(records: Map<String, String>) {
    val json = JSONObject()
    records.forEach { (name, value) -> json.put(name, value) }
    val stream = file.startWrite()
    try {
      stream.write(json.toString().toByteArray(Charsets.UTF_8))
      stream.fd.sync()
      // Commit point: only after this returns is the value truly durable.
      file.finishWrite(stream)
    } catch (error: Throwable) {
      file.failWrite(stream)
      throw PlatformSecureStoreException(PlatformSecureStoreException.WRITE_FAILED, "cannot persist platform store")
    }
  }

  companion object {
    private val processLock = Any()
    private const val WITNESS = "bot.dispatch.locks.witness.v1"
    private const val LOCKS = "bot.dispatch.locks.v1"
    private const val GUARD = "bot.dispatch.locks.guard.v1"
    @Volatile private var instance: PlatformSecureStore? = null

    fun get(context: Context): PlatformSecureStore = instance ?: synchronized(this) {
      instance ?: PlatformSecureStore(context.applicationContext).also { instance = it }
    }

    private const val KEYSTORE = "AndroidKeyStore"
    const val ALIAS = "dsh-mobile-platform-v1"
    const val TRANSFORMATION = "AES/GCM/NoPadding"
    const val IV_BYTES = 12
    const val TAG_BITS = 128
  }
}
