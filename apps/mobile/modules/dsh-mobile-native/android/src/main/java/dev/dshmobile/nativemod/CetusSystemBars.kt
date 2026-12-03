package dev.dshmobile.nativemod

import android.app.Activity
import android.content.res.Configuration
import android.graphics.Rect
import android.os.Build
import android.view.Window
import android.view.WindowManager.LayoutParams
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.facebook.react.ReactHost
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.interfaces.ExtraWindowEventListener

/** Applies the phone landscape policy to the activity and to React Native Modal windows. */
class CetusSystemBars(private val activity: Activity) : ReactInstanceEventListener, ExtraWindowEventListener {
  private data class WindowAppearance(val cutoutMode: Int?, val barsBehavior: Int)

  private val extraWindows = mutableSetOf<Window>()
  private val savedAppearances = mutableMapOf<Window, WindowAppearance>()
  private var reactHost: ReactHost? = null
  private var reactContext: ReactContext? = null
  private var lastInsets: ScreenInsets? = null

  fun start(host: ReactHost?) {
    reactHost = host
    host?.addReactInstanceEventListener(this)
    host?.currentReactContext?.let(::onReactContextInitialized)
    val decor = activity.window.decorView
    ViewCompat.setOnApplyWindowInsetsListener(decor) { view, insets ->
      // A 180-degree turn can move a cutout to the other side without resizing the view.
      publishInsets(insets)
      ViewCompat.onApplyWindowInsets(view, insets)
    }
    update()
    ViewCompat.requestApplyInsets(decor)
  }

  fun update() {
    val fullscreen = isPhoneLandscape(activity)
    apply(activity.window, fullscreen)
    extraWindows.forEach { apply(it, fullscreen) }
    publishInsets(ViewCompat.getRootWindowInsets(activity.window.decorView))
  }

  fun close() {
    ViewCompat.setOnApplyWindowInsetsListener(activity.window.decorView, null)
    reactHost?.removeReactInstanceEventListener(this)
    reactContext?.removeExtraWindowEventListener(this)
    reactHost = null
    reactContext = null
    extraWindows.clear()
    savedAppearances.clear()
  }

  override fun onReactContextInitialized(context: ReactContext) {
    if (reactContext === context) return
    reactContext?.removeExtraWindowEventListener(this)
    extraWindows.forEach { savedAppearances.remove(it) }
    extraWindows.clear()
    reactContext = context
    lastInsets = null
    context.addExtraWindowEventListener(this)
  }

  override fun onExtraWindowCreate(window: Window) {
    extraWindows.add(window)
    // Let React Native finish copying status bar appearance from its activity first.
    window.decorView.post {
      if (window in extraWindows) apply(window, isPhoneLandscape(activity))
    }
  }

  override fun onExtraWindowDestroy(window: Window) {
    extraWindows.remove(window)
    savedAppearances.remove(window)
  }

  private fun apply(window: Window, fullscreen: Boolean) {
    val priorAppearance = savedAppearances[window]
    if (!fullscreen && priorAppearance == null) return
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    if (fullscreen) {
      savedAppearances.getOrPut(window) {
        val cutoutMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
          window.attributes.layoutInDisplayCutoutMode
        } else null
        WindowAppearance(cutoutMode, controller.systemBarsBehavior)
      }
      when {
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.R -> setCutoutMode(window, LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS)
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.P -> setCutoutMode(window, LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES)
      }
      controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      // Keep adjustResize available for the IME, including before Android 11.
      controller.hide(WindowInsetsCompat.Type.statusBars())
    } else if (priorAppearance != null) {
      savedAppearances.remove(window)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        priorAppearance.cutoutMode?.let { setCutoutMode(window, it) }
      }
      controller.systemBarsBehavior = priorAppearance.barsBehavior
      controller.show(WindowInsetsCompat.Type.statusBars())
    }
  }

  @androidx.annotation.RequiresApi(Build.VERSION_CODES.P)
  private fun setCutoutMode(window: Window, cutoutMode: Int) {
    val attributes = window.attributes
    if (attributes.layoutInDisplayCutoutMode == cutoutMode) return
    attributes.layoutInDisplayCutoutMode = cutoutMode
    window.attributes = attributes
  }

  private fun publishInsets(windowInsets: WindowInsetsCompat?) {
    val context = reactContext?.takeIf { it.hasActiveReactInstance() } ?: return
    val insets = readInsets(activity, windowInsets)
    if (lastInsets == insets) return
    lastInsets = insets
    context.emitDeviceEvent("cetusSystemBarInsetsChanged", Arguments.makeNativeMap(insets.toMap()))
  }

  companion object {
    private fun isPhoneLandscape(activity: Activity): Boolean {
      val configuration = activity.resources.configuration
      return configuration.orientation == Configuration.ORIENTATION_LANDSCAPE &&
        configuration.smallestScreenWidthDp in 1 until 600 && !activity.isInMultiWindowMode
    }

    internal fun readInsets(
      activity: Activity,
      windowInsets: WindowInsetsCompat? = ViewCompat.getRootWindowInsets(activity.window.decorView),
    ): ScreenInsets {
      val fullscreen = isPhoneLandscape(activity)
      val barTypes = if (fullscreen) WindowInsetsCompat.Type.navigationBars() else WindowInsetsCompat.Type.systemBars()
      val barsOnly = windowInsets?.getInsets(barTypes)
      val cutoutOnly = windowInsets?.getInsets(WindowInsetsCompat.Type.displayCutout())
      val bars = windowInsets?.getInsets(barTypes or WindowInsetsCompat.Type.displayCutout())
      val density = activity.resources.displayMetrics.density.coerceAtLeast(1f)
      fun dp(px: Int) = (px / density).toDouble()
      val widthPx = activity.window.decorView.width.takeIf { it > 0 }
        ?: activity.resources.displayMetrics.widthPixels
      val rects = windowInsets?.displayCutout?.boundingRects.orEmpty()
      val leftSpan = edgeSpan(rects, leftEdge = true, widthPx = widthPx, safeInsetPx = cutoutOnly?.left ?: 0)
      val rightSpan = edgeSpan(rects, leftEdge = false, widthPx = widthPx, safeInsetPx = cutoutOnly?.right ?: 0)
      return ScreenInsets(
        top = dp(bars?.top ?: 0),
        bottom = dp(bars?.bottom ?: 0),
        left = dp(bars?.left ?: 0),
        right = dp(bars?.right ?: 0),
        landscapeFullscreen = fullscreen,
        barLeft = dp(barsOnly?.left ?: 0),
        barRight = dp(barsOnly?.right ?: 0),
        cutoutLeft = dp(cutoutOnly?.left ?: 0),
        cutoutRight = dp(cutoutOnly?.right ?: 0),
        cutoutLeftSpanTop = leftSpan?.let { dp(it.first) },
        cutoutLeftSpanBottom = leftSpan?.let { dp(it.second) },
        cutoutRightSpanTop = rightSpan?.let { dp(it.first) },
        cutoutRightSpanBottom = rightSpan?.let { dp(it.second) },
      )
    }

    /**
     * Vertical pixel span of cutout rects that touch one side. Null when the rects are missing,
     * so callers keep avoiding that whole edge.
     */
    private fun edgeSpan(rects: List<Rect>, leftEdge: Boolean, widthPx: Int, safeInsetPx: Int): Pair<Int, Int>? {
      if (safeInsetPx <= 0 || rects.isEmpty() || widthPx <= 0) return null
      val touching = rects.filter { rect ->
        if (leftEdge) rect.left < safeInsetPx && rect.right > 0 && rect.left < widthPx / 2
        else rect.right > widthPx - safeInsetPx && rect.left < widthPx && rect.right > widthPx / 2
      }
      if (touching.isEmpty()) return null
      return touching.minOf { it.top } to touching.maxOf { it.bottom }
    }
  }
}

internal data class ScreenInsets(
  val top: Double = 0.0,
  val bottom: Double = 0.0,
  val left: Double = 0.0,
  val right: Double = 0.0,
  val landscapeFullscreen: Boolean = false,
  val barLeft: Double = 0.0,
  val barRight: Double = 0.0,
  val cutoutLeft: Double = 0.0,
  val cutoutRight: Double = 0.0,
  val cutoutLeftSpanTop: Double? = null,
  val cutoutLeftSpanBottom: Double? = null,
  val cutoutRightSpanTop: Double? = null,
  val cutoutRightSpanBottom: Double? = null,
) {
  fun toMap(): Map<String, Any> = buildMap {
    put("top", top)
    put("bottom", bottom)
    put("left", left)
    put("right", right)
    put("landscapeFullscreen", landscapeFullscreen)
    put("barLeft", barLeft)
    put("barRight", barRight)
    put("cutoutLeft", cutoutLeft)
    put("cutoutRight", cutoutRight)
    cutoutLeftSpanTop?.let { put("cutoutLeftSpanTop", it) }
    cutoutLeftSpanBottom?.let { put("cutoutLeftSpanBottom", it) }
    cutoutRightSpanTop?.let { put("cutoutRightSpanTop", it) }
    cutoutRightSpanBottom?.let { put("cutoutRightSpanBottom", it) }
  }
}
