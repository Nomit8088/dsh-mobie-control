package dev.dshmobile.nativemod

/** Commands are fenced at bridge receipt, before an executor can reorder their work. */
internal class TailnetIntentGate {
  private val lock = Any()
  @Volatile var revision = 0L; private set
  @Volatile var retirement = 0L; private set
  @Volatile var paused = false; private set

  fun issue(pause: Boolean): Long = synchronized(lock) {
    revision += 1
    if (pause) { paused = true; retirement += 1 }
    revision
  }
  /** Capture when native work is received, before it waits for an executor or node lock. */
  fun captureOperation(): () -> Boolean = synchronized(lock) {
    val ticket = revision
    val accepted = !paused
    val check: () -> Boolean = { accepted && !paused && revision == ticket }
    check
  }
  fun latest(ticket: Long): Boolean = revision == ticket
  fun resume(ticket: Long): Boolean = synchronized(lock) {
    if (revision != ticket) return@synchronized false
    paused = false
    true
  }
}
