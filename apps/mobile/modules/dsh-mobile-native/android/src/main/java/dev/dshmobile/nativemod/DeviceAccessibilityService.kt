package dev.dshmobile.nativemod

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.app.KeyguardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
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
  private var lastWindowEventAt = 0L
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
    val fingerprint: String,
    var transformId: String? = null, var imageWidth: Int = 0, var imageHeight: Int = 0,
    var scaleX: Double = 1.0, var scaleY: Double = 1.0, var offsetX: Int = 0, var offsetY: Int = 0)

  override fun onServiceConnected() { instance = this; invalidate() }
  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    if (event != null) {
      val ownWindow = controlBanner?.createAccessibilityNodeInfo()
      val own = ownWindow != null && ownWindow.windowId == event.windowId
      ownWindow?.recycle()
      if (!own) { lastWindowEventAt = SystemClock.uptimeMillis(); invalidate() }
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

  private class TargetWindowPending : Exception()

  private fun checkedWindow(runtime: DeviceControlRuntime, supplied: Map<String, Any?>, resourceId: String, action: String,
    waitingForTarget: Boolean = false): AccessibilityWindowInfo {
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
      ?: if (waitingForTarget) throw TargetWindowPending() else controlFail("device/capture-unavailable", "active application window cannot be determined")
    val root = target.root ?: if (waitingForTarget) throw TargetWindowPending() else controlFail("device/capture-unavailable", "active window is protected or unavailable")
    try {
      // Package identity alone may be checked while waiting, never the other application's text/tree.
      val activePackage = root.packageName?.toString()
      if (activePackage != packageName && (activePackage in blockedPackages || activePackage?.contains("permissioncontroller") == true))
        controlFail("device/permission-revoked", "protected application requires user handoff")
      if (Build.VERSION.SDK_INT >= 30 && target.displayId != Display.DEFAULT_DISPLAY) controlFail("device/capture-unavailable", "secondary display unsupported")
      val bounds = Rect(); target.getBoundsInScreen(bounds)
      // No verified auxiliary-window adapters yet: keyboards, dialogs and overlays require handoff.
      if (all.any { w ->
        if (w.id == target.id || isControlIndicator(w)) false else { val other = Rect(); w.getBoundsInScreen(other)
          Rect.intersects(bounds, other) && (w.layer >= target.layer || w.type == AccessibilityWindowInfo.TYPE_APPLICATION) }
      }) controlFail("device/capture-unavailable", "overlapping or auxiliary window requires user handoff")
      if (target.isInPictureInPictureMode) controlFail("device/capture-unavailable", "picture in picture unsupported")
      if (activePackage != packageName) {
        if (waitingForTarget) throw TargetWindowPending()
        controlFail("device/permission-revoked", "active application outside grant")
      }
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
    val expires = System.currentTimeMillis() + 30_000
    val result = mutableMapOf<String, Any?>("observationId" to id, "packageName" to expectedPackage, "userId" to userId(), "windowId" to window.id,
      "rotation" to screenRotation, "capturedAt" to java.time.Instant.now().toString(), "expiresAt" to java.time.Instant.ofEpochMilli(expires).toString(), "nodes" to rows)
    // Only trusted post-action callers supply this internal budget. Account the real header and JSON rows.
    val budget = (input["maxOutputBytes"] as? Number)?.toInt()?.coerceIn(4096, 48 * 1024)?.let {
      DeviceObservationBudget(it, org.json.JSONObject(result).toString().toByteArray(Charsets.UTF_8).size + 64)
    }
    val privacy = ScreenPrivacy.Scan(SystemClock::uptimeMillis)
    data class Candidate(val index: Int, val handle: AccessibilityNodeInfo, val raw: Map<String, Any?>)
    val candidates = mutableListOf<Candidate>()
    val rawRows = mutableListOf<Map<String, Any?>>()
    fun collect(node: AccessibilityNodeInfo, depth: Int, inheritedProtection: Boolean = false) {
      if (!privacy.enter(depth)) return
      if (node.packageName?.toString() != expectedPackage) controlFail("device/capture-unavailable", "mixed package node tree")
      val bounds = Rect(); node.getBoundsInScreen(bounds)
      val inputType = node.inputType
      val password = node.isPassword || (inputType and 0xfff) in setOf(0x81, 0x91, 0xe1, 0x12)
      fun limited(value: CharSequence?): String? = value?.take(ScreenPrivacy.MAX_FIELD_CHARS + 1)?.toString()
      val descriptor = ScreenPrivacy.Node(text = limited(node.text), description = limited(node.contentDescription),
        role = limited(node.className), hint = limited(node.hintText), viewId = limited(node.viewIdResourceName),
        password = inheritedProtection || password, editable = node.isEditable, visible = node.isVisibleToUser,
        bounds = ScreenPrivacy.Bounds(bounds.left, bounds.top, bounds.right, bounds.bottom))
      val index = privacy.add(descriptor)
      if (node.isVisibleToUser && candidates.size < max) {
        // Keep real native handles and raw fingerprint input private; only the final outbound row is masked.
        val raw = mapOf("nodeId" to "node:${candidates.size}", "role" to descriptor.role?.take(1024),
          "text" to descriptor.text?.take(1024), "description" to descriptor.description?.take(1024),
          "editable" to node.isEditable, "clickable" to node.isClickable, "scrollable" to node.isScrollable,
          "bounds" to listOf(bounds.left, bounds.top, bounds.right, bounds.bottom))
        candidates.add(Candidate(index, AccessibilityNodeInfo.obtain(node), raw))
      }
      val protectChildren = descriptor.password || ScreenPrivacy.otp(descriptor)
      for (i in 0 until node.childCount) {
        if (!privacy.canReadChild()) break
        val child = node.getChild(i)
        if (child == null) { privacy.incomplete(); continue }
        try { collect(child, depth + 1, protectChildren) } finally { child.recycle() }
      }
    }
    val root = window.root ?: controlFail("device/capture-unavailable", "window root unavailable")
    val privacyPlan: ScreenPrivacy.Plan
    try {
      collect(root, 0)
      privacyPlan = privacy.finish()
      for (candidate in candidates) {
        val safe = privacyPlan.rows[candidate.index]
        val row = candidate.raw + mapOf("text" to safe.text?.take(1024), "description" to safe.description?.take(1024), "role" to safe.role?.take(1024))
        // Serialized output accounting happens after masking, including replacement expansion.
        if (budget != null && !budget.accept(org.json.JSONObject(row).toString())) break
        val nodeId = row["nodeId"] as String
        nodes[nodeId] = candidate.handle
        rows.add(row); rawRows.add(candidate.raw)
      }
    } catch (e: Throwable) { candidates.forEach { it.handle.recycle() }; throw e }
    finally { root.recycle() }
    candidates.drop(nodes.size).forEach { it.handle.recycle() }
    val observation = Observation(supplied.controlString("taskId"), supplied.controlLong("generation"), supplied.controlLong("policyEpoch"), epoch,
      window.id, screenRotation, resourceId, expires, nodes, fingerprint(window.id, screenRotation, rawRows))
    fun release(image: Map<String, Any?>?) {
      try {
        checkedWindow(runtime, supplied, resourceId, "observe")
        if (epoch != windowEpoch || screenRotation != rotation()) controlFail("device/stale-observation", "window changed while observing")
        runtime.guard.dispatch(supplied, true) {
          // There is one current observation per task, including repeated read-only verification samples.
          val retired = observations.filterValues { it.task == observation.task }.keys.toList()
          retired.forEach { old -> observations.remove(old)?.nodes?.values?.forEach { it.recycle() } }
          observations[id] = observation; if (image != null) result["image"] = image; complete(result, null)
        }
      } catch (e: Throwable) { nodes.values.forEach { it.recycle() }; complete(null, e) }
    }
    if (input["includeImage"] != true || !privacyPlan.complete) { release(null); return }
    if (Build.VERSION.SDK_INT < 30) { nodes.values.forEach { it.recycle() }; controlFail("device/capture-unavailable", "screenshots require Android 11 or newer") }
    val callback = object : TakeScreenshotCallback {
      override fun onSuccess(screenshot: ScreenshotResult) {
        try {
          val hardware = screenshot.hardwareBuffer
          val bitmap = try { Bitmap.wrapHardwareBuffer(hardware, screenshot.colorSpace)?.copy(Bitmap.Config.ARGB_8888, true) }
            finally { hardware.close() }
            ?: controlFail("device/capture-unavailable", "screenshot buffer unavailable")
          try {
            val bounds = Rect(); window.getBoundsInScreen(bounds)
            val cropped = if (Build.VERSION.SDK_INT < 34) {
              if (bounds.left < 0 || bounds.top < 0 || bounds.right > bitmap.width || bounds.bottom > bitmap.height || bounds.isEmpty)
                controlFail("device/capture-unavailable", "invalid screenshot crop")
              Bitmap.createBitmap(bounds.width(), bounds.height(), Bitmap.Config.ARGB_8888).also { crop ->
                Canvas(crop).drawBitmap(bitmap, bounds, Rect(0, 0, bounds.width(), bounds.height()), null)
              }
            } else bitmap
            try {
              val regions = privacyPlan.cropRegions(ScreenPrivacy.Bounds(bounds.left, bounds.top, bounds.right, bounds.bottom), cropped.width, cropped.height)
              if (regions == null) { release(null); return }
              val canvas = Canvas(cropped)
              val paint = Paint().apply { color = Color.BLACK; style = Paint.Style.FILL; isAntiAlias = false }
              regions.forEach { region -> canvas.drawRect(region.left.toFloat(), region.top.toFloat(), region.right.toFloat(), region.bottom.toFloat(), paint) }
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

  private fun fingerprint(windowId: Int, screenRotation: Int, rows: Any?): String {
    val bytes = org.json.JSONObject(mapOf("windowId" to windowId, "rotation" to screenRotation, "nodes" to rows)).toString().toByteArray(Charsets.UTF_8)
    return java.security.MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
  }

  /** Only runs after dispatch. Polling is posted to the main looper, never a blocking wait. */
  private fun verifyAction(runtime: DeviceControlRuntime, supplied: Map<String, Any?>, resourceId: String,
    operation: String, beforeObservation: Observation?, expectedText: String?, targetNode: AccessibilityNodeInfo?,
    targetWindow: Int?, complete: (Map<String, Any?>?, Throwable?) -> Unit, dispatchedAt: Long = SystemClock.uptimeMillis()) {
    val kind = when (operation) { "ui.setText" -> "text_readback"; "ui.openApp" -> "target_foreground"; else -> "ui_settled" }
    DeviceActionVerification(kind, SystemClock::uptimeMillis, { lastWindowEventAt }, {
      val actual = runtime.guard.check(supplied, true)
      runtime.resource(actual, resourceId, "act"); runtime.resource(actual, resourceId, "observe")
      if (instance !== this) controlFail("device/capture-unavailable", "accessibility service was replaced")
      if ((getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked)
        controlFail("device/locked", "unlock on the phone before verifying screen control")
    }, { delay, tick -> main.postDelayed({ tick() }, delay); Unit }, sample@ {
      // A launch may still be transitioning; only package identity is inspected until the target is ready.
      val window = try { checkedWindow(runtime, supplied, resourceId, "observe", operation == "ui.openApp") }
        catch (_: TargetWindowPending) { return@sample DeviceActionVerification.Sample(ready = false) }
      val expectedPackage = runtime.resource(runtime.guard.check(supplied, true), resourceId, "observe")["packageName"]
      val matches = when (operation) {
        "ui.openApp" -> true // checkedWindow established the authorized target as the active application.
        "ui.setText" -> if (targetNode != null && window.id == targetWindow && targetNode.refresh() &&
          targetNode.windowId == window.id && targetNode.packageName?.toString() == expectedPackage &&
          !targetNode.isPassword && targetNode.isVisibleToUser && targetNode.isEditable)
          DeviceActionVerification.textMatches(targetNode.text?.toString(), expectedText!!) else null
        else -> null
      }
      var observation: Map<String, Any?>? = null
      var failure: Throwable? = null
      // The no-image path is synchronous; all existing bounds, grants, TTL and release checks apply.
      observe(runtime, supplied, resourceId, mapOf("includeImage" to false, "maxNodes" to 200, "maxOutputBytes" to 48 * 1024)) { value, error -> observation = value; failure = error }
      failure?.let { throw it }
      val value = observation ?: controlFail("device/capture-unavailable", "verification observation unavailable")
      val after = observations[value["observationId"] as? String]
      // A different budget may sample fewer nodes. Compare private raw rows, never masked output.
      val comparable = beforeObservation?.takeIf { after != null && it.nodes.size == after.nodes.size }
      DeviceActionVerification.Sample(value, matches, comparable?.let { it.fingerprint != after!!.fingerprint })
    }, { targetNode?.recycle() }, complete, dispatchedAt).start()
  }

  private fun selectionBounds(bounds: Rect) = DeviceNodeSelection.Bounds(bounds.left, bounds.top, bounds.right, bounds.bottom)

  private fun selectClickNode(node: AccessibilityNodeInfo, operation: String, window: AccessibilityWindowInfo,
    expectedPackage: String): DeviceNodeSelection.Selection<AccessibilityNodeInfo> {
    val windowBounds = Rect(); window.getBoundsInScreen(windowBounds)
    return DeviceNodeSelection.select(node,
      if (operation == "ui.longPress") DeviceNodeSelection.Action.LONG_CLICK else DeviceNodeSelection.Action.CLICK,
      window.id, expectedPackage, selectionBounds(windowBounds), bannerBounds()?.let(::selectionBounds), { candidate ->
        if (!candidate.refresh()) null else {
          val bounds = Rect(); candidate.getBoundsInScreen(bounds)
          val password = candidate.isPassword || (candidate.inputType and 0xfff) in setOf(0x81, 0x91, 0xe1, 0x12)
          DeviceNodeSelection.Node(candidate.windowId, candidate.packageName?.toString(), selectionBounds(bounds),
            candidate.isVisibleToUser, candidate.isEnabled, password, candidate.isEditable, candidate.isClickable, candidate.isLongClickable)
        }
      }, { it.parent }, { it.recycle() })
      ?: controlFail("device/stale-observation", "no safe node supports this action; observe again or hand off to user")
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
      verifyAction(runtime, supplied, resourceId, operation, null, null, null, null, complete)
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
        val dispatchedAt = SystemClock.uptimeMillis()
        var gestureFinished = false
        val callbackTimeout = Runnable {
          if (!gestureFinished) {
            gestureFinished = true
            // Even a missing gesture callback has a bounded settlement, without redispatch.
            complete(null, DeviceControlException("device/result-unknown", "gesture completion was not confirmed"))
          }
        }
        val accepted = dispatchGesture(GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, if(operation == "ui.longPress") 600 else 80)).build(), object : GestureResultCallback() {
          override fun onCompleted(gestureDescription: GestureDescription?) {
            if (gestureFinished) return
            gestureFinished = true; main.removeCallbacks(callbackTimeout)
            verifyAction(runtime, supplied, resourceId, operation, observation, null, null, null, complete, dispatchedAt)
          }
          override fun onCancelled(gestureDescription: GestureDescription?) {
            if (gestureFinished) return
            gestureFinished = true; main.removeCallbacks(callbackTimeout)
            complete(null, DeviceControlException("device/result-unknown", "gesture cancelled after dispatch"))
          }
        }, main)
        if (!accepted) {
          gestureFinished = true
          complete(null, DeviceControlException("device/result-unknown", "gesture dispatch not confirmed"))
        } else main.postDelayed(callbackTimeout, DeviceActionVerification.MAX_WAIT_MS)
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
      // Select once before the journal marks dispatch. Never try another node after performAction.
      val selection = if (operation in listOf("ui.tap", "ui.longPress")) selectClickNode(node!!, operation, window,
        runtime.resource(runtime.guard.check(supplied, true), resourceId, "act")["packageName"] as String) else null
      // Keep an independent node handle: invalidation recycles every handle from the old observation.
      val readbackNode = if (operation == "ui.setText") AccessibilityNodeInfo.obtain(node!!) else null
      try {
        val currentWindow = checkedWindow(runtime, supplied, resourceId, "act")
        if (observation.epoch != windowEpoch || currentWindow.id != observation.window || observation.rotation != rotation() || observation.expires <= System.currentTimeMillis())
          controlFail("device/stale-observation", "window changed before action dispatch")
        beforeDispatch()
        val accepted = if (operation == "ui.back") performGlobalAction(GLOBAL_ACTION_BACK) else (selection?.node ?: node!!).performAction(code, arguments)
        invalidate()
        if (!accepted) {
          readbackNode?.recycle()
          complete(null, DeviceControlException("device/result-unknown", "Android did not confirm action"))
        } else verifyAction(runtime, supplied, resourceId, operation, observation,
          if (operation == "ui.setText") input["text"] as String else null, readbackNode, window.id, complete)
      } catch (error: Throwable) { readbackNode?.recycle(); throw error }
      finally { if (selection != null && selection.ancestorDepth > 0) selection.node.recycle() }
    }
  }

  companion object {
    @Volatile internal var instance: DeviceAccessibilityService? = null
    private val blockedPackages = setOf("android", "com.android.systemui", "com.android.settings", "com.android.documentsui", "com.google.android.documentsui", "com.google.android.permissioncontroller", "com.android.packageinstaller")
  }
}
