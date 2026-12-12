package dev.dshmobile.nativemod

import android.os.Build
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsAnimation
import androidx.annotation.RequiresApi
import com.facebook.react.bridge.ReactContext
import com.facebook.react.uimanager.UIManagerHelper

/** Animate only the displacement already applied by adjustResize or the measured JS viewport. */
internal object KeyboardMotion {
  fun bind(context: ReactContext?, tag: Int, enabled: Boolean) {
    if (Build.VERSION.SDK_INT < 30 || context == null) return
    val view = UIManagerHelper.getUIManagerForReactTag(context, tag)?.resolveView(tag) ?: return
    view.translationY = 0f
    view.setWindowInsetsAnimationCallback(if (enabled) FollowKeyboard(view) else null)
  }

  @RequiresApi(30)
  private class FollowKeyboard(private val view: View) : WindowInsetsAnimation.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
    private val position = IntArray(2)
    private var initialBottom = 0f
    private var current: WindowInsetsAnimation? = null

    private fun bottom(): Float {
      view.getLocationInWindow(position)
      return position[1] + view.height - view.translationY
    }

    override fun onPrepare(animation: WindowInsetsAnimation) {
      if (animation.typeMask and WindowInsets.Type.ime() == 0) return
      current = animation
      initialBottom = bottom() + view.translationY
    }

    override fun onProgress(insets: WindowInsets, runningAnimations: MutableList<WindowInsetsAnimation>): WindowInsets {
      val animation = current ?: return insets
      view.translationY = (initialBottom - bottom()) * (1f - animation.interpolatedFraction)
      return insets
    }

    override fun onEnd(animation: WindowInsetsAnimation) {
      if (current !== animation) return
      view.translationY = 0f
      current = null
    }
  }
}
