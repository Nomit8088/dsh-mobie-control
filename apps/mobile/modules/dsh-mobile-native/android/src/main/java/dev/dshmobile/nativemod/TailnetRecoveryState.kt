package dev.dshmobile.nativemod

/** A persisted active session is unclean until explicitly stopped. Never replay it on process restart. */
internal class TailnetRecoveryState(enabled: Boolean, active: Boolean, currentFormat: Boolean) {
  val interrupted = enabled && (active || !currentFormat)
  val resume = enabled && !interrupted
}
