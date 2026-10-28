package dev.dshmobile.nativemod

/** Explicit authenticated identities, isolated by the actual native socket; no ambient current host. */
internal class DeviceControlConnections {
  private data class Binding(val socketId: Int, val connectionId: String, val sourceId: String)
  private val openSockets = mutableSetOf<Int>()
  private val closedSockets = mutableSetOf<Int>()
  private val socketSources = mutableMapOf<Int, String>()
  private val identities = mutableMapOf<String, Binding>()
  private val retiredIdentities = mutableSetOf<String>()
  private val taskBindings = mutableMapOf<String, Binding>()
  private var released = false

  @Synchronized fun open(socketId: Int) {
    if (released) controlFail("device/offline", "native socket authority was released")
    require(socketId > 0)
    if (socketId in closedSockets) controlFail("device/offline", "closed socket generation cannot reopen")
    openSockets.add(socketId)
  }

  /** Called only through the trusted transport's real socket handle after the protocol handshake. */
  @Synchronized fun bind(socketId: Int, connectionId: String, sourceId: String) {
    if (released) controlFail("device/offline", "native socket authority was released")
    if (socketId !in openSockets) controlFail("device/offline", "host socket unavailable")
    require(connectionId.isNotBlank() && connectionId.length <= 128 && sourceId.isNotBlank() && sourceId.length <= 128)
    if (connectionId in retiredIdentities) controlFail("device/cancelled", "closed connection identity cannot be revived")
    val binding = Binding(socketId, connectionId, sourceId)
    val previous = identities[connectionId]
    if (previous != null && previous != binding) controlFail("device/permission-revoked", "connection identity cannot change source or socket")
    val socketSource = socketSources[socketId]
    if (socketSource != null && socketSource != sourceId) controlFail("device/permission-revoked", "host socket cannot change source")
    identities[connectionId] = binding
    socketSources[socketId] = sourceId
  }

  @Synchronized fun attach(taskId: String, connectionId: String, sourceId: String) {
    if (released) controlFail("device/offline", "native socket authority was released")
    val binding = identities[connectionId] ?: controlFail("device/offline", "authenticated connection identity unavailable")
    if (binding.socketId !in openSockets) controlFail("device/offline", "host socket closed")
    if (binding.sourceId != sourceId) controlFail("device/permission-revoked", "task source does not match its authenticated socket")
    val previous = taskBindings[taskId]
    if (previous != null && previous != binding) controlFail("device/cancelled", "old task cannot move to another connection or socket")
    taskBindings[taskId] = binding
  }

  /** Installation and close use the same lock; closed sockets cannot install a fresh context. */
  @Synchronized fun <T> withAttachment(taskId: String, connectionId: String, sourceId: String, install: () -> T): T {
    attach(taskId, connectionId, sourceId)
    return install()
  }

  @Synchronized fun close(socketId: Int): List<String> {
    if (openSockets.remove(socketId)) closedSockets.add(socketId)
    socketSources.remove(socketId)
    identities.filterValues { it.socketId == socketId }.keys.toList().forEach {
      identities.remove(it); retiredIdentities.add(it)
    }
    return taskBindings.filterValues { it.socketId == socketId }.keys.toList()
  }

  /** Revocation stops tasks, while a live socket can authenticate a new task after user resume. */
  @Synchronized fun clear() { taskBindings.clear() }

  /** Module teardown retires this authority forever; a new runtime owns a separate socket epoch. */
  @Synchronized fun release() {
    released = true
    openSockets.clear(); closedSockets.clear(); socketSources.clear()
    identities.clear(); retiredIdentities.clear(); taskBindings.clear()
  }
}
