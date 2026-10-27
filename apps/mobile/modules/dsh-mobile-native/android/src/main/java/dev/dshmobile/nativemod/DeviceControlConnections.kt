package dev.dshmobile.nativemod

/** Native transport generations: a delayed old socket callback never stops a new socket's tasks. */
internal class DeviceControlConnections {
  private val taskSockets = java.util.concurrent.ConcurrentHashMap<String, Int>()
  @Volatile private var current: Int? = null
  @Synchronized fun open(socketId: Int): List<String> {
    require(socketId > 0)
    val previous = current
    current = socketId
    return if (previous == null || previous == socketId) emptyList() else taskSockets.filterValues { it == previous }.keys.toList()
  }
  @Synchronized fun attach(taskId: String) {
    val socket = current ?: controlFail("device/offline", "host socket unavailable")
    val previous = taskSockets.putIfAbsent(taskId, socket)
    if(previous != null && previous != socket) controlFail("device/cancelled", "old task cannot move to a new socket")
  }
  @Synchronized fun close(socketId: Int): List<String> {
    if(current == socketId) current = null
    return taskSockets.filterValues { it == socketId }.keys.toList()
  }
  @Synchronized fun clear() { current = null; taskSockets.clear() }
}
