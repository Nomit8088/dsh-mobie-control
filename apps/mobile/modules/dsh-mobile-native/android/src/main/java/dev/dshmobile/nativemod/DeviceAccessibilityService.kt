package dev.dshmobile.nativemod

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.app.KeyguardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.UserManager
import android.view.Display
import android.view.Gravity
import android.view.WindowManager
import android.view.View
import android.view.ViewTreeObserver
import android.graphics.Color
import android.graphics.PixelFormat
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Button
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import java.io.ByteArrayOutputStream
import java.util.UUID

/** No accessibility event text is forwarded. Events invalidate snapshots; queries inspect live windows. */
class DeviceAccessibilityService : AccessibilityService() {
  private val main = Handler(Looper.getMainLooper())
  private var windowEpoch = 0L
  private var controlBanner: LinearLayout? = null
  private var controlBannerLabel: TextView? = null
  private var controlBannerCaller: Map<String, Any?>? = null
  private val bannerExpiry = object : Runnable {
    override fun run() {
      val caller = controlBannerCaller ?: return
      val runtime = DeviceControlRuntime.existing()
      if (runtime == null || runCatching { runtime.guard.check(caller, true) }.isFailure) {
        hideControlIndicator(caller["taskId"] as? String)
      } else main.postDelayed(this, 250)
    }
  }

  /** Only this exact service-owned window is exempted from the unknown-overlay rejection. */
  private fun isControlIndicator(window: AccessibilityWindowInfo): Boolean {
    val view = controlBanner ?: return false
    if (window.type != AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY) return false
    val own = view.createAccessibilityNodeInfo()
    val root = window.root
    return try { own.windowId == window.id && root?.packageName?.toString() == packageName }
      finally { own.recycle(); root?.recycle() }
  }

  private fun bannerBounds(): Rect? = controlBanner?.let { view ->
    if (!view.isAttachedToWindow) null else {
      val position = IntArray(2); view.getLocationOnScreen(position)
      Rect(position[0], position[1], position[0] + view.width, position[1] + view.height)
    }
  }

  internal fun hideControlIndicator(taskId: String? = null) {
    if (Looper.myLooper() != Looper.getMainLooper()) { main.post { hideControlIndicator(taskId) }; return }
    val caller = controlBannerCaller ?: return
    if (taskId != null && caller["taskId"] != taskId) return
    val task = caller.controlString("taskId")
    controlBannerCaller = null
    main.removeCallbacks(bannerExpiry)
    controlBanner?.let { runCatching { (getSystemService(Context.WINDOW_SERVICE) as WindowManager).removeViewImmediate(it) } }
    controlBanner = null; controlBannerLabel = null
    CetusNotifications.get(this).cancel("control:$task")
  }

  private fun showControlIndicator(runtime: DeviceControlRuntime, supplied: Map<String, Any?>, operation: String, ready: () -> Unit) {
    runtime.guard.check(supplied, true)
    if ((getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked)
      controlFail("device/locked", "unlock on the phone before using screen control")
    val task = supplied.controlString("taskId")
    val source = supplied.controlString("sourceId")
    val mode = if (operation == "ui.observe") "observe" else "act"
    val title = if (mode == "act") "Cetus 正在操作手机" else "Cetus 正在查看屏幕"
    if (controlBannerCaller?.get("taskId") != task) hideControlIndicator()
    controlBannerCaller = supplied.toMap()
    if (controlBanner == null) {
      val density = resources.displayMetrics.density
      val layout = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding((10 * density).toInt(), (5 * density).toInt(), (5 * density).toInt(), (5 * density).toInt())
        setBackgroundColor(Color.rgb(30, 35, 43))
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
      }
      val label = TextView(this).apply { setTextColor(Color.WHITE); textSize = 12f; text = title }
      val stop = Button(this).apply {
        text = "立即停止"; textSize = 12f
        setOnClickListener {
          val current = controlBannerCaller ?: return@setOnClickListener
          val stoppedTask = current.controlString("taskId")
          val stoppedSource = current.controlString("sourceId")
          runtime.stopTask(stoppedTask)
          hideControlIndicator(stoppedTask)
          CetusNotifications.get(this@DeviceAccessibilityService).controlStopped(stoppedTask, stoppedSource)
        }
      }
      layout.addView(label); layout.addView(stop)
      controlBanner = layout; controlBannerLabel = label
      try {
        (getSystemService(Context.WINDOW_SERVICE) as WindowManager).addView(layout,
          WindowManager.LayoutParams(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT).apply { gravity = Gravity.TOP or Gravity.END; y = (36 * density).toInt() })
      } catch (error: Throwable) { hideControlIndicator(task); throw error }
    }
    val labelChanged = controlBannerLabel?.text?.toString() != title
    controlBannerLabel?.text = title
    CetusNotifications.get(this).showControl(task, source, mode)
    main.removeCallbacks(bannerExpiry); main.postDelayed(bannerExpiry, 250)
    val banner = controlBanner ?: controlFail("device/capture-unavailable", "Control indicator is unavailable")
    // Do not read the screen or dispatch an action until the indicator has a visible layout.
    if (banner.isLaidOut && !labelChanged) ready()
    else banner.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener {
      override fun onPreDraw(): Boolean {
        banner.viewTreeObserver.removeOnPreDrawListener(this)
        main.post { ready() }
        return true
      }
    })
  }
  private val observations = mutableMapOf<String, Observation>()
  private data class Observation(val task: String, val generation: Long, val policy: Long, val epoch: Long,
    val window: Int, val rotation: Int, val resource: String, val expires: Long, val nodes: Map<String, AccessibilityNodeInfo>,
    var transformId: String? = null, var imageWidth: Int = 0, var imageHeight: Int = 0,
    var scaleX: Double = 1.0, var scaleY: Double = 1.0, var offsetX: Int = 0, var offsetY: Int = 0)

  override fun onServiceConnected() { instance = this; invalidate() }
  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    if (event != null) {
      val ownWindow = controlBanner?.createAccessibilityNodeInfo()
      val own = ownWindow != null && ownWindow.windowId == event.windowId
      ownWindow?.recycle()
      if (!own) invalidate()
    }
  }
  override fun onInterrupt() { invalidate(); DeviceControlRuntime.existing()?.stopAll() }
  override fun onDestroy() { hideControlIndicator(); invalidate(); if (instance === this) instance = null; DeviceControlRuntime.existing()?.stopAll(); super.onDestroy() }
  private fun invalidate() { windowEpoch++; observations.values.forEach { o -> o.nodes.values.forEach { it.recycle() } }; observations.clear() }

  private fun userId(): String {
    val users = getSystemService(Context.USER_SERVICE) as UserManager
    if (users.userProfiles.size != 1 || users.userProfiles.single() != Process.myUserHandle())
      controlFail("device/profile-unsupported", "window user identity cannot be verified with multiple Android profiles")
    val serial = users.getSerialNumberForUser(Process.myUserHandle())
    if (serial < 0) controlFail("device/profile-unsupported", "Android user identity unavailable")
    return "serial:$serial"
  }
  private fun rotation(): Int = (getSystemService(Context.DISPLAY_SERVICE) as DisplayManager).getDisplay(Display.DEFAULT_DISPLAY)?.rotation
    ?: controlFail("device/capture-unavailable", "display unavailable")

  private fun checkedWindow(runtime: DeviceControlRuntime, supplied: Map<String, Any?>, resourceId: String, action: String): AccessibilityWindowInfo {
    val actual = runtime.guard.check(supplied, true)
    if ((getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked)
      controlFail("device/locked", "unlock on the phone before using screen control")
    val identity = userId()
    val resource = runtime.resource(actual, resourceId, action)
    val packageName = resource["packageName"] as? String ?: controlFail("device/permission-revoked", "application identity missing")
    if (resource["userId"] != identity || packageName == this.packageName || packageName in blockedPackages || packageName.contains("permissioncontroller"))
      controlFail("device/permission-revoked", "protected application or different Android profile")
    val app = packageManager.getApplicationInfo(packageName, 0)
    if (android.os.UserHandle.getUserHandleForUid(app.uid) != Process.myUserHandle()) controlFail("device/profile-unsupported", "application user mismatch")
    val all = windows
    val target = all.singleOrNull { it.isActive && it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
      ?: controlFail("device/capture-unavailable", "active application window cannot be determined")
    val root = target.root ?: controlFail("device/capture-unavailable", "active window is protected or unavailable")
    try {
      if (root.packageName?.toString() != packageName) controlFail("device/permission-revoked", "active application outside grant")
      if (Build.VERSION.SDK_INT >= 30 && target.displayId != Display.DEFAULT_DISPLAY) controlFail("device/capture-unavailable", "secondary display unsupported")
      val bounds = Rect(); target.getBoundsInScreen(bounds)
      // No verified auxiliary-window adapters yet: keyboards, dialogs and overlays require handoff.
      if (all.any { w ->
        if (w.id == target.id || isControlIndicator(w)) false else { val other = Rect(); w.getBoundsInScreen(other)
          Rect.intersects(bounds, other) && (w.layer >= target.layer || w.type == AccessibilityWindowInfo.TYPE_APPLICATION) }
      }) controlFail("device/capture-unavailable", "overlapping or auxiliary window requires user handoff")
      if (target.isInPictureInPictureMode) controlFail("device/capture-unavailable", "picture in picture unsupported")
      return target
    } finally { root.recycle() }
  }

  internal fun invalidateTask(taskId: String) {
    main.post {
      hideControlIndicator(taskId)
      val ids = observations.filterValues { it.task == taskId }.keys.toList()
      ids.forEach { id -> observations.remove(id)?.nodes?.values?.forEach { it.recycle() } }
    }
  }

  internal fun snapshotStamp(): String = "$windowEpoch:${rotation()}"
  internal fun validateArtifact(runtime: DeviceControlRuntime, supplied: Map<String, Any?>, resourceId: String) {
    checkedWindow(runtime, supplied, resourceId, "observe")
  }

  internal fun execute(runtime: DeviceControlRuntime, supplied: Map<String, Any?>, operation: String, input: Map<String, Any?>,
    beforeDispatch: () -> Unit, complete: (Map<String, Any?>?, Throwable?) -> Unit) {
    main.post {
      var started = false
      val renderTimeout = Runnable {
        if (!started) {
          started = true
          runtime.invalidateTask(supplied.controlString("taskId"))
          complete(null, DeviceControlException("device/capture-unavailable", "Control indicator could not be displayed"))
        }
      }
      try {
        val resourceId = input.controlString("resourceId")
        runtime.resource(runtime.guard.check(supplied, true), resourceId, if (operation == "ui.observe") "observe" else "act")
        main.postDelayed(renderTimeout, 2_000)
        showControlIndicator(runtime, supplied, operation) {
          if (!started) {
            started = true; main.removeCallbacks(renderTimeout)
            try {
              runtime.guard.check(supplied, true)
              if (operation == "ui.observe") observe(runtime, supplied, resourceId, input, complete)
              else act(runtime, supplied, resourceId, operation, input, beforeDispatch, complete)
            } catch (e: Throwable) { complete(null, e) }
          }
        }
      } catch (e: Throwable) { started = true; main.removeCallbacks(renderTimeout); complete(null, e) }
    }
  }

  private fun observe(runtime: DeviceControlRuntime, supplied: Map<String, Any?>, resourceId: String, input: Map<String, Any?>,
    complete: (Map<String, Any?>?, Throwable?) -> Unit) {
    val window = checkedWindow(runtime, supplied, resourceId, "observe")
    val epoch = windowEpoch; val screenRotation = rotation(); val id = "obs:" + UUID.randomUUID()
    val nodes = mutableMapOf<String, AccessibilityNodeInfo>(); val rows = mutableListOf<Map<String, Any?>>()
    val max = ((input["maxNodes"] as? Number)?.toInt() ?: 200).coerceIn(0, 500)
    val expectedPackage = runtime.resource(runtime.guard.check(supplied), resourceId, "observe")["packageName"] as String
    fun collect(node: AccessibilityNodeInfo, depth: Int) {
      if (rows.size >= max || depth > 40) return
      if (node.packageName?.toString() != expectedPackage) controlFail("device/capture-unavailable", "mixed package node tree")
      if (node.isVisibleToUser) {
        val nodeId = "node:${rows.size}"; val bounds = Rect(); node.getBoundsInScreen(bounds)
        nodes[nodeId] = AccessibilityNodeInfo.obtain(node)
        rows.add(mapOf("nodeId" to nodeId, "role" to node.className?.toString(), "text" to if (node.isPassword) null else node.text?.take(1024)?.toString(),
          "description" to if (node.isPassword) null else node.contentDescription?.take(1024)?.toString(), "editable" to node.isEditable,
          "clickable" to node.isClickable, "scrollable" to node.isScrollable, "bounds" to listOf(bounds.left, bounds.top, bounds.right, bounds.bottom)))
      }
      for (i in 0 until node.childCount) { val child = node.getChild(i) ?: continue; try { collect(child, depth + 1) } finally { child.recycle() } }
    }
    val root = window.root ?: controlFail("device/capture-unavailable", "window root unavailable")
    val packageName = root.packageName?.toString()
    try { collect(root, 0) } catch (e: Throwable) { nodes.values.forEach { it.recycle() }; throw e } finally { root.recycle() }
    val observation = Observation(supplied.controlString("taskId"), supplied.controlLong("generation"), supplied.controlLong("policyEpoch"), epoch,
      window.id, screenRotation, resourceId, System.currentTimeMillis() + 30_000, nodes)
    val result = mutableMapOf<String, Any?>("observationId" to id, "packageName" to packageName, "userId" to userId(), "windowId" to window.id,
      "rotation" to screenRotation, "capturedAt" to java.time.Instant.now().toString(), "expiresAt" to java.time.Instant.ofEpochMilli(observation.expires).toString(), "nodes" to rows)
    fun release(image: Map<String, Any?>?) {
      try {
        checkedWindow(runtime, supplied, resourceId, "observe")
        if (epoch != windowEpoch || screenRotation != rotation()) controlFail("device/stale-observation", "window changed while observing")
        runtime.guard.dispatch(supplied, true) { observations[id] = observation; if (image != null) result["image"] = image; complete(result, null) }
      } catch (e: Throwable) { nodes.values.forEach { it.recycle() }; complete(null, e) }
    }
    if (input["includeImage"] != true) { release(null); return }
    if (Build.VERSION.SDK_INT < 30) { nodes.values.forEach { it.recycle() }; controlFail("device/capture-unavailable", "screenshots require Android 11 or newer") }
    val callback = object : TakeScreenshotCallback {
      override fun onSuccess(screenshot: ScreenshotResult) {
        try {
          val hardware = screenshot.hardwareBuffer
          val bitmap = try { Bitmap.wrapHardwareBuffer(hardware, screenshot.colorSpace)?.copy(Bitmap.Config.ARGB_8888, false) }
            finally { hardware.close() }
            ?: controlFail("device/capture-unavailable", "screenshot buffer unavailable")
          try {
            val bounds = Rect(); window.getBoundsInScreen(bounds)
            val cropped = if (Build.VERSION.SDK_INT < 34) {
              if (bounds.left < 0 || bounds.top < 0 || bounds.right > bitmap.width || bounds.bottom > bitmap.height || bounds.isEmpty)
                controlFail("device/capture-unavailable", "invalid screenshot crop")
              Bitmap.createBitmap(bitmap, bounds.left, bounds.top, bounds.width(), bounds.height())
            } else bitmap
            try {
              val scale = minOf(1.0, 1600.0 / maxOf(cropped.width, cropped.height))
              val scaled = if (scale < 1) Bitmap.createScaledBitmap(cropped, (cropped.width * scale).toInt(), (cropped.height * scale).toInt(), true) else cropped
              try {
                val out = ByteArrayOutputStream(); scaled.compress(Bitmap.CompressFormat.JPEG, 75, out)
                checkedWindow(runtime, supplied, resourceId, "observe")
                if (windowEpoch != epoch) controlFail("device/stale-observation", "screenshot no longer matches nodes")
                val bytes = out.toByteArray()
                val artifact = runtime.storeArtifact(supplied, resourceId, bytes, scaled.width, scaled.height)
                observation.transformId = artifact["artifactId"] as String
                observation.imageWidth = scaled.width; observation.imageHeight = scaled.height
                observation.scaleX = cropped.width.toDouble() / scaled.width; observation.scaleY = cropped.height.toDouble() / scaled.height
                observation.offsetX = bounds.left; observation.offsetY = bounds.top
                release(artifact + mapOf("imageToScreen" to mapOf("scaleX" to observation.scaleX, "scaleY" to observation.scaleY, "offsetX" to bounds.left, "offsetY" to bounds.top)))
              } finally { if (scaled !== cropped) scaled.recycle() }
            } finally { if (cropped !== bitmap) cropped.recycle() }
          } finally { bitmap.recycle() }
        } catch (e: Throwable) { nodes.values.forEach { it.recycle() }; complete(null, e) }
      }
      override fun onFailure(errorCode: Int) { nodes.values.forEach { it.recycle() }; complete(null, DeviceControlException("device/capture-unavailable", "Android screenshot error $errorCode")) }
    }
    runtime.guard.dispatch(supplied, true) {
      if (Build.VERSION.SDK_INT >= 34) takeScreenshotOfWindow(window.id, mainExecutor, callback)
      else takeScreenshot(Display.DEFAULT_DISPLAY, mainExecutor, callback)
    }
  }

  private fun act(runtime: DeviceControlRuntime, supplied: Map<String, Any?>, resourceId: String, operation: String, input: Map<String, Any?>,
    beforeDispatch: () -> Unit, complete: (Map<String, Any?>?, Throwable?) -> Unit) {
    val context = runtime.guard.check(supplied, true)
    if (context["confirmFinalSubmission"] == true) controlFail("device/submission-checkpoint-required", "this application has no verified submission adapter; hand off to user")
    if (operation == "ui.openApp") {
      if ((getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked) controlFail("device/locked", "unlock on the phone first")
      val resource = runtime.resource(context, resourceId, "act")
      val pkg = resource["packageName"] as? String ?: controlFail("device/permission-revoked", "application identity missing")
      if (resource["userId"] != userId() || pkg == packageName || pkg in blockedPackages || pkg.contains("permissioncontroller"))
        controlFail("device/permission-revoked", "protected application")
      val info = packageManager.getApplicationInfo(pkg, 0)
      if (android.os.UserHandle.getUserHandleForUid(info.uid) != Process.myUserHandle()) controlFail("device/profile-unsupported", "application profile mismatch")
      val intent = packageManager.getLaunchIntentForPackage(pkg) ?: controlFail("device/capture-unavailable", "application has no launcher")
      runtime.guard.dispatch(supplied, true) { beforeDispatch(); startActivity(intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)); invalidate() }
      complete(mapOf("dispatched" to true, "verification" to "not_checked", "observeRequired" to true), null)
      return
    }
    val window = checkedWindow(runtime, supplied, resourceId, "act")
    val observation = observations[input.controlString("observationId")] ?: controlFail("device/stale-observation", "observe again")
    if (observation.task != supplied["taskId"] || observation.generation != supplied.controlLong("generation") || observation.policy != supplied.controlLong("policyEpoch") ||
      observation.epoch != windowEpoch || observation.window != window.id || observation.rotation != rotation() || observation.resource != resourceId || observation.expires <= System.currentTimeMillis())
      controlFail("device/stale-observation", "observation expired or changed")
    val node = (input["nodeId"] as? String)?.let { observation.nodes[it] ?: controlFail("device/stale-observation", "node no longer exists") }
    if (node != null && (!node.refresh() || node.windowId != window.id || node.packageName?.toString() != runtime.resource(context, resourceId, "act")["packageName"] || node.isPassword || !node.isVisibleToUser || !node.isEnabled))
      controlFail("device/stale-observation", "node changed or is protected")
    runtime.guard.dispatch(supplied, true) {
      checkedWindow(runtime, supplied, resourceId, "act")
      if (operation in listOf("ui.tap", "ui.longPress") && node == null) {
        @Suppress("UNCHECKED_CAST")
        val point = input["point"] as? Map<String,Any?> ?: controlFail("protocol/args-invalid", "image point required")
        if(point["transformId"] != observation.transformId || observation.transformId == null) controlFail("device/stale-observation", "image transform does not match observation")
        val imageX = (point["x"] as? Number)?.toDouble() ?: controlFail("protocol/args-invalid", "x required")
        val imageY = (point["y"] as? Number)?.toDouble() ?: controlFail("protocol/args-invalid", "y required")
        if(!imageX.isFinite() || !imageY.isFinite() || imageX < 0 || imageY < 0 || imageX >= observation.imageWidth || imageY >= observation.imageHeight)
          controlFail("protocol/args-invalid", "point outside image")
        val x = (imageX * observation.scaleX + observation.offsetX).toFloat()
        val y = (imageY * observation.scaleY + observation.offsetY).toFloat()
        val bounds = Rect(); window.getBoundsInScreen(bounds)
        if (!bounds.contains(x.toInt(), y.toInt())) controlFail("protocol/args-invalid", "point outside current window")
        if (bannerBounds()?.contains(x.toInt(), y.toInt()) == true) controlFail("device/permission-revoked", "Control indicator is protected")
        val path = Path().apply { moveTo(x, y) }; beforeDispatch()
        val accepted = dispatchGesture(GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, if(operation == "ui.longPress") 600 else 80)).build(), object : GestureResultCallback() {
          override fun onCompleted(gestureDescription: GestureDescription?) { complete(mapOf("dispatched" to true, "verification" to "not_checked"), null) }
          override fun onCancelled(gestureDescription: GestureDescription?) { complete(null, DeviceControlException("device/result-unknown", "gesture cancelled after dispatch")) }
        }, main)
        if (!accepted) complete(null, DeviceControlException("device/result-unknown", "gesture dispatch not confirmed"))
        invalidate(); return@dispatch
      }
      val code = when(operation) { "ui.tap" -> AccessibilityNodeInfo.ACTION_CLICK; "ui.longPress" -> AccessibilityNodeInfo.ACTION_LONG_CLICK
        "ui.scroll" -> when(input["direction"]) {
          "backward" -> AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
          "forward" -> AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
          "up" -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_UP.id
          "down" -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_DOWN.id
          "left" -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_LEFT.id
          "right" -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.id
          else -> controlFail("protocol/args-invalid", "scroll direction required")
        }
        "ui.setText" -> AccessibilityNodeInfo.ACTION_SET_TEXT; "ui.back" -> 0; else -> controlFail("protocol/args-invalid", "unsupported UI action") }
      if (operation != "ui.back" && node == null) controlFail("protocol/args-invalid", "node required")
      val arguments = Bundle()
      if (operation == "ui.setText") { val text = input["text"] as? String ?: controlFail("protocol/args-invalid", "text required")
        if (text.length > 16_384) controlFail("device/too-large", "text exceeds limit")
        arguments.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) }
      beforeDispatch()
      val accepted = if (operation == "ui.back") performGlobalAction(GLOBAL_ACTION_BACK) else node!!.performAction(code, arguments)
      invalidate()
      complete(mapOf("dispatched" to accepted, "verification" to "not_checked"), if (accepted) null else DeviceControlException("device/result-unknown", "Android did not confirm action"))
    }
  }

  companion object {
    @Volatile internal var instance: DeviceAccessibilityService? = null
    private val blockedPackages = setOf("android", "com.android.systemui", "com.android.settings", "com.android.documentsui", "com.google.android.documentsui", "com.google.android.permissioncontroller", "com.android.packageinstaller")
  }
}
