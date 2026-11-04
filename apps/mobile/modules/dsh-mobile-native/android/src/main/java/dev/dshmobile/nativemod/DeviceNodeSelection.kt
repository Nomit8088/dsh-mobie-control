package dev.dshmobile.nativemod

/** Pre-dispatch policy only. No Android dependency, action dispatch, retry or coordinate fallback. */
internal object DeviceNodeSelection {
  const val MAX_ANCESTORS = 4
  enum class Action { CLICK, LONG_CLICK }
  data class Bounds(val left: Int, val top: Int, val right: Int, val bottom: Int) {
    val valid: Boolean get() = left < right && top < bottom
    val centerX: Long get() = (left.toLong() + right) / 2
    val centerY: Long get() = (top.toLong() + bottom) / 2
    fun contains(x: Long, y: Long): Boolean = valid && x >= left && x < right && y >= top && y < bottom
    fun intersects(other: Bounds): Boolean = valid && other.valid && left < other.right && right > other.left && top < other.bottom && bottom > other.top
  }
  data class Node(val windowId: Int, val packageName: String?, val bounds: Bounds,
    val visible: Boolean = true, val enabled: Boolean = true, val protected: Boolean = false,
    val editable: Boolean = false, val clickable: Boolean = false, val longClickable: Boolean = false)
  /** The target is borrowed; an ancestor is owned and must be released after its single use. */
  data class Selection<T>(val node: T, val ancestorDepth: Int)

  fun <T : Any> select(target: T, action: Action, windowId: Int, packageName: String,
    windowBounds: Bounds, protectedBounds: Bounds?, inspect: (T) -> Node?, parent: (T) -> T?, recycle: (T) -> Unit): Selection<T>? {
    var current = target
    var owned = false
    var selected = false
    try {
      val original = inspect(target) ?: return null
      val x = original.bounds.centerX; val y = original.bounds.centerY
      if (!original.bounds.valid || !windowBounds.contains(x, y) || protectedBounds?.contains(x, y) == true) return null
      for (depth in 0..MAX_ANCESTORS) {
        val node = if (depth == 0) original else inspect(current) ?: return null
        // Any unsafe intermediate node terminates the walk; do not jump across a boundary.
        if (node.windowId != windowId || node.packageName != packageName || !node.visible || !node.enabled || node.protected ||
          !node.bounds.contains(x, y) || protectedBounds?.let { node.bounds.intersects(it) } == true || depth > 0 && node.editable) return null
        if (if (action == Action.CLICK) node.clickable else node.longClickable) {
          selected = true
          return Selection(current, depth)
        }
        if (node.editable || depth == MAX_ANCESTORS) return null
        val next = parent(current) ?: return null
        if (owned) { owned = false; recycle(current) }
        current = next; owned = true
      }
      return null
    } finally {
      if (owned && !selected) recycle(current)
    }
  }
}
