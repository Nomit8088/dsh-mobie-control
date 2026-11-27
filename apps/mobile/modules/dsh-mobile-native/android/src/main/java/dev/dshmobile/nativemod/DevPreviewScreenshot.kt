package dev.dshmobile.nativemod

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Rect
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import java.util.concurrent.Executor
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Captures the currently displayed Dev Preview [WebView] inside the foreground Activity
 * into a bounded JPEG file inside `context.cacheDir` (`Paths.cache`), suitable for
 * feeding straight into the standard chat attachment pipeline.
 *
 * Uses `PixelCopy` (API 26+) when available so WebGL / hardware-accelerated Canvas /
 * CSS layers are preserved accurately, and falls back to `WebView.draw(Canvas)`.
 */
internal object DevPreviewScreenshot {
  private const val MAX_LONG_EDGE_PX = 2048
  private const val JPEG_QUALITY = 88

  fun capture(
    activity: Activity,
    cacheDir: File,
    ioExecutor: Executor,
    onResult: (Map<String, Any?>?, Throwable?) -> Unit,
  ) {
    if (activity.isFinishing || activity.isDestroyed) {
      onResult(null, IllegalStateException("请先返回前台再截屏"))
      return
    }
    val decorView = activity.window?.decorView
    if (decorView == null || !decorView.isShown) {
      onResult(null, IllegalStateException("当前预览画面不可见"))
      return
    }
    val webView = findVisibleWebView(decorView)
    if (webView == null || webView.width <= 0 || webView.height <= 0) {
      onResult(null, IllegalStateException("未找到正在显示的预览页面"))
      return
    }

    val width = webView.width
    val height = webView.height
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && activity.window != null) {
      val location = IntArray(2)
      webView.getLocationInWindow(location)
      val rect = Rect(
        location[0].coerceAtLeast(0),
        location[1].coerceAtLeast(0),
        (location[0] + width).coerceAtLeast(1),
        (location[1] + height).coerceAtLeast(1),
      )
      val rawBitmap = try {
        Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
      } catch (error: Throwable) {
        onResult(null, error)
        return
      }
      try {
        PixelCopy.request(
          activity.window,
          rect,
          rawBitmap,
          { copyResult ->
            if (copyResult == PixelCopy.SUCCESS) {
              persistBitmap(rawBitmap, cacheDir, ioExecutor, onResult)
            } else {
              rawBitmap.recycle()
              captureViaCanvas(webView, cacheDir, ioExecutor, onResult)
            }
          },
          Handler(Looper.getMainLooper()),
        )
        return
      } catch (_: Throwable) {
        rawBitmap.recycle()
      }
    }

    captureViaCanvas(webView, cacheDir, ioExecutor, onResult)
  }

  private fun captureViaCanvas(
    webView: WebView,
    cacheDir: File,
    ioExecutor: Executor,
    onResult: (Map<String, Any?>?, Throwable?) -> Unit,
  ) {
    val width = webView.width
    val height = webView.height
    if (width <= 0 || height <= 0) {
      onResult(null, IllegalStateException("预览画面尺寸无效"))
      return
    }
    val bitmap = try {
      Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    } catch (error: Throwable) {
      onResult(null, error)
      return
    }
    try {
      val canvas = Canvas(bitmap)
      canvas.translate(-webView.scrollX.toFloat(), -webView.scrollY.toFloat())
      webView.draw(canvas)
    } catch (error: Throwable) {
      bitmap.recycle()
      onResult(null, error)
      return
    }
    persistBitmap(bitmap, cacheDir, ioExecutor, onResult)
  }

  private fun persistBitmap(
    source: Bitmap,
    cacheDir: File,
    ioExecutor: Executor,
    onResult: (Map<String, Any?>?, Throwable?) -> Unit,
  ) {
    ioExecutor.execute {
      var scaled: Bitmap? = null
      try {
        val target = downscaleIfNeeded(source)
        if (target !== source) scaled = target
        cacheDir.mkdirs()
        val file = File(cacheDir, "dev-preview-shot-${UUID.randomUUID().toString().replace("-", "")}.jpg")
        FileOutputStream(file).use { stream ->
          val ok = target.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, stream)
          if (!ok) throw IllegalStateException("无法编码预览截图")
          stream.flush()
        }
        val length = file.length()
        if (length <= 0L) {
          runCatching { file.delete() }
          throw IllegalStateException("生成的截图文件为空")
        }
        onResult(
          mapOf(
            "uri" to Uri.fromFile(file).toString(),
            "width" to target.width,
            "height" to target.height,
            "byteLength" to length,
            "mediaType" to "image/jpeg",
          ),
          null,
        )
      } catch (error: Throwable) {
        onResult(null, error)
      } finally {
        if (scaled != null && !scaled.isRecycled) scaled.recycle()
        if (!source.isRecycled) source.recycle()
      }
    }
  }

  private fun downscaleIfNeeded(bitmap: Bitmap): Bitmap {
    val longest = max(bitmap.width, bitmap.height)
    if (longest <= MAX_LONG_EDGE_PX) return bitmap
    val ratio = MAX_LONG_EDGE_PX.toFloat() / longest.toFloat()
    val nextW = (bitmap.width * ratio).roundToInt().coerceAtLeast(1)
    val nextH = (bitmap.height * ratio).roundToInt().coerceAtLeast(1)
    return Bitmap.createScaledBitmap(bitmap, nextW, nextH, true)
  }

  private fun findVisibleWebView(root: View): WebView? {
    if (!root.isShown) return null
    var best: WebView? = null
    fun walk(view: View) {
      if (!view.isShown) return
      if (view is WebView && view.width > 0 && view.height > 0) {
        // Later children in z-order (e.g. full-screen overlay) take precedence over earlier views.
        best = view
        return
      }
      if (view is ViewGroup) {
        for (i in 0 until view.childCount) {
          walk(view.getChildAt(i))
        }
      }
    }
    walk(root)
    return best
  }
}
