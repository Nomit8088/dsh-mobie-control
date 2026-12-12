package dev.dshmobile.nativemod

import android.app.Activity
import android.os.Build
import android.os.SystemClock
import android.view.HapticFeedbackConstants
import android.view.View
import android.window.BackEvent
import android.window.OnBackAnimationCallback
import android.window.OnBackInvokedDispatcher
import androidx.annotation.RequiresApi

/** UI-thread only. The Activity still owns back dispatch, including nested JS handlers. */
internal class CetusInteraction {
  private var detach: (() -> Unit)? = null
  private var lastTick = 0L

  fun feedback(activity: Activity?, kind: String): Boolean {
    val view = activity?.window?.decorView ?: return false
    val now = SystemClock.elapsedRealtime()
    if (kind == "selection" && now - lastTick < 55) return false
    val effect = when (kind) {
      "selection" -> HapticFeedbackConstants.CLOCK_TICK
      "light" -> HapticFeedbackConstants.VIRTUAL_KEY
      "success" -> if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
      "error" -> if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
      else -> return false
    }
    lastTick = now
    return view.performHapticFeedback(effect)
  }

  fun preview(activity: Activity?) {
    detach?.invoke()
    detach = null
    if (activity != null && !activity.isDestroyed && Build.VERSION.SDK_INT >= 34) detach = attach(activity)
  }

  @RequiresApi(34)
  private fun attach(activity: Activity): () -> Unit {
    val content = activity.findViewById<View>(android.R.id.content)
    val dispatcher = activity.onBackInvokedDispatcher
    fun reset() {
      content.animate().cancel()
      content.translationX = 0f
      content.scaleX = 1f
      content.scaleY = 1f
    }
    val callback = object : OnBackAnimationCallback {
      override fun onBackStarted(backEvent: BackEvent) = reset()
      override fun onBackProgressed(backEvent: BackEvent) {
        val fraction = backEvent.progress.coerceIn(0f, 1f)
        val sign = if (backEvent.swipeEdge == BackEvent.EDGE_LEFT) 1 else -1
        content.translationX = sign * fraction * content.width * 0.055f
        content.scaleX = 1f - fraction * 0.04f
        content.scaleY = content.scaleX
      }
      override fun onBackCancelled() {
        content.animate().translationX(0f).scaleX(1f).scaleY(1f).setDuration(140).start()
      }
      @Suppress("DEPRECATION")
      override fun onBackInvoked() {
        reset()
        activity.onBackPressed()
      }
    }
    dispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback)
    return {
      dispatcher.unregisterOnBackInvokedCallback(callback)
      reset()
    }
  }
}
