package dev.dshmobile.nativemod

import android.app.Activity
import android.content.res.Configuration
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
      val bars = windowInsets?.getInsets(barTypes or WindowInsetsCompat.Type.displayCutout())
      val density = activity.resources.displayMetrics.density.coerceAtLeast(1f)
      fun dp(px: Int) = (px / density).toDouble()
      return ScreenInsets(dp(bars?.top ?: 0), dp(bars?.bottom ?: 0), dp(bars?.left ?: 0), dp(bars?.right ?: 0), fullscreen)
    }
  }
}

internal data class ScreenInsets(
  val top: Double = 0.0,
  val bottom: Double = 0.0,
  val left: Double = 0.0,
  val right: Double = 0.0,
  val landscapeFullscreen: Boolean = false,
) {
  fun toMap(): Map<String, Any> = mapOf(
    "top" to top,
    "bottom" to bottom,
    "left" to left,
    "right" to right,
    "landscapeFullscreen" to landscapeFullscreen,
  )
}
