/**
 * Expo module "DshMobileNative".
 *
 * Bridges the two Android-native capabilities required by P2 to JS as plain async functions;
 * apps/mobile/src/native adapts them to the read-only contracts:
 *  - `contracts/transport.ts` (pinned TLS/WSS; docs/protocol.md §2.1, §2.4, §2.5)
 *  - `contracts/crypto.ts` (Ed25519 device identity/signing; docs/protocol.md §3.1, §3.3.4,
 *    docs/security.md §5.1, §11)
 *
 * Functions are promise-based so native failures keep a stable `code` on the JS error
 * (`ERR_TLS_PIN_MISMATCH`, `ERR_IDENTITY_NOT_INITIALIZED`, ...); see README for the table.
 * WebSocket events are delivered through the declared `onSocketEvent` Expo event.
 */
package dev.dshmobile.nativemod

import android.app.Activity
import android.content.Intent
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.CompletableFuture
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import org.json.JSONObject

class DshMobileNativeModule : Module() {
  private val accountLoginLock = Any()
  private var accountLogin: DeepSeekLoginCallback? = null
  @Volatile private var pluginEffectsForeground = true
  @Volatile private var pluginCopyOwner = ""

  private fun cancelPendingAccountLogin() {
    val previous = synchronized(accountLoginLock) {
      val current = accountLogin
      accountLogin = null
      current
    }
    previous?.cancel()
  }
  private val networkWorkers = java.util.concurrent.Executors.newFixedThreadPool(4) { task ->
    Thread(task, "cetus-native-network").apply { isDaemon = true }
  }
  private val tailnet by lazy { CetusTailnet.get(appContext.applicationContext) }
  private val tailnetRetirement: () -> Unit = { transport.retireTailnet() }
  private val transport: PinnedTransport by lazy {
    val runtime = controlRuntime()
    PinnedTransport(PinnedClientCache(tailnet::route), runtime::stopRemote) { event ->
      if (event["event"] == "close" || event["event"] == "error")
        (event["socketId"] as? Number)?.toInt()?.let(runtime::stopRemote)
      sendEvent("onSocketEvent", event)
    }
  }

  // Platform (phase C, items 16-18): an independent, system-CA HTTPS client over the embedded
  // Tailnet plus the encrypted platform credential store. Configured once at bootstrap from JS.
  @Volatile private var platformTransport: PlatformApiTransport? = null
  private val platformSecureStore by lazy { PlatformSecureStore.get(appContext.applicationContext) }

  private val documentPicker by lazy { DeviceDocumentPicker(appContext.applicationContext) }
  private val diagnosticExporter by lazy { DiagnosticExporter(appContext.applicationContext) }
  private val networkStatus by lazy { CetusNetworkStatus(appContext.applicationContext) }
  private val conversationExporter by lazy { ConversationExporter(appContext.applicationContext) }
  private val speechRecognizer by lazy { CetusSpeechRecognizer(appContext.applicationContext) { sendEvent("onSpeechEvent", it) } }
  private fun requestSpeechPermission(complete: (String) -> Unit) {
    try {
      val permission = android.Manifest.permission.RECORD_AUDIO
      val manager = appContext.permissions ?: throw IllegalStateException("Permissions manager unavailable")
      manager.getPermissions({ responses ->
        when {
          hasPermission(permission) -> complete("granted")
          responses[permission]?.canAskAgain != true -> complete("blocked")
          else -> manager.askForPermissions({ updated ->
            complete(if (hasPermission(permission)) "granted" else if (updated[permission]?.canAskAgain == true) "denied" else "blocked")
          }, permission)
        }
      }, permission)
    } catch (_: Exception) { complete("denied") }
  }
  private val moduleControlRuntime by lazy { DeviceControlRuntime.get(appContext.applicationContext) }
  private fun controlRuntime() = moduleControlRuntime
  private fun notifications() = CetusNotifications.get(appContext.applicationContext)
  private val notificationListener: (Map<String, Any?>) -> Unit = { sendEvent("onNotificationAction", it) }
  private var backgroundTaskContext: ReactContext? = null
  private var backgroundTaskId: Int? = null
  private val backgroundClient = CetusBackgroundService.Client(
    ::startBackgroundTimers,
    ::stopBackgroundTimers,
    { state -> sendEvent("onBackgroundState", state) },
  )

  private fun backgroundActionIsForeground(): Boolean {
    val react = appContext.reactContext as? ReactContext ?: return false
    val activity = appContext.currentActivity ?: return false
    val keyguard = activity.getSystemService(android.app.KeyguardManager::class.java)
    return react.lifecycleState == com.facebook.react.common.LifecycleState.RESUMED &&
      !activity.isFinishing && !activity.isDestroyed && activity.window.decorView.isShown && keyguard?.isKeyguardLocked == false
  }

  private fun startBackgroundTimers(scopeJson: String, fenceJson: String) {
    val context = appContext.reactContext as? ReactContext ?: throw IllegalStateException("React runtime is unavailable")
    check(context.hasActiveReactInstance()) { "React runtime is unavailable" }
    backgroundTaskId = HeadlessJsTaskContext.getInstance(context).startTask(
      HeadlessJsTaskConfig("CetusBackgroundConnection", Arguments.createMap().apply {
        putString("platformMarker", "CONFIGURED")
        putBoolean("platformBindingFresh", true)
        putString("platformScopeJson", scopeJson)
        putString("platformFenceJson", fenceJson)
      }, 0, true))
    backgroundTaskContext = context
  }

  private fun stopBackgroundTimers() {
    val context = backgroundTaskContext
    val id = backgroundTaskId
    backgroundTaskId = null
    backgroundTaskContext = null
    if (context != null && id != null) HeadlessJsTaskContext.getInstance(context).finishTask(id)
  }
  private fun readNotificationPermission(complete: (Map<String, Any?>) -> Unit) {
    if (android.os.Build.VERSION.SDK_INT < 33) { complete(notifications().permission()); return }
    val permissions = appContext.permissions ?: throw IllegalStateException("Permissions manager unavailable")
    permissions.getPermissions({ responses ->
      complete(notifications().permission(!hasPermission(android.Manifest.permission.POST_NOTIFICATIONS) &&
        responses[android.Manifest.permission.POST_NOTIFICATIONS]?.canAskAgain == true))
    }, android.Manifest.permission.POST_NOTIFICATIONS)
  }

  private val identityStore: DeviceIdentityStore by lazy {
    DeviceIdentityStore(appContext.applicationContext)
  }

  private val updateListenerOwner = Any()
  private val updater: ApkUpdater by lazy {
    ApkUpdater.get(appContext.applicationContext)
  }

  /**
   * Pending `safPickTree` request. The picker is user-paced and returns through the
   * activity lifecycle, so `safPickTree` installs the waiter here, launches the system
   * UI, and waits off the main thread; the `OnActivityResult` registration inside
   * `definition()` completes it for [SAF_TREE_REQUEST_CODE]. Guarded by [treePickLock]
   * because the writer runs on the module queue and the reader on the main thread.
   */
  private var pendingTreePick: CompletableFuture<Pair<Int, Intent?>>? = null
  private fun deviceMediaPermissions(): Array<String> = DevicePermissionPolicy.mediaPermissions(android.os.Build.VERSION.SDK_INT)

  private fun runtimePermissions(permission: String): Array<String> = when (permission) {
    android.Manifest.permission.READ_MEDIA_IMAGES,
    android.Manifest.permission.READ_MEDIA_VIDEO,
    android.Manifest.permission.READ_EXTERNAL_STORAGE -> deviceMediaPermissions()
    android.Manifest.permission.READ_CALENDAR -> arrayOf(permission)
    else -> throw IllegalArgumentException("unsupported device permission")
  }

  private fun devicePermissionStatus(permission: String): String =
    if (permission == android.Manifest.permission.READ_CALENDAR) {
      if (hasPermission(permission)) "granted" else "denied"
    } else deviceMediaState()

  private fun readDeviceSystemPermission(permission: String, complete: (DeviceSystemPermission) -> Unit) {
    val permissions = runtimePermissions(permission)
    val manager = appContext.permissions ?: throw IllegalStateException("permissions manager unavailable")
    // Expo 58 getPermissions returns PermissionsResponse.canAskAgain, including persisted blocked tracking.
    manager.getPermissions({ responses ->
      complete(DevicePermissionPolicy.summarize(devicePermissionStatus(permission), permissions.map { name ->
        DevicePermissionFact(hasPermission(name), responses[name]?.canAskAgain == true)
      }))
    }, *permissions)
  }

  private fun deviceMediaState(): String {
    if (android.os.Build.VERSION.SDK_INT < 33) {
      return if (hasPermission(android.Manifest.permission.READ_EXTERNAL_STORAGE)) "granted" else "denied"
    }
    val images = hasPermission(android.Manifest.permission.READ_MEDIA_IMAGES)
    val videos = hasPermission(android.Manifest.permission.READ_MEDIA_VIDEO)
    val selected = android.os.Build.VERSION.SDK_INT >= 34 && hasPermission(android.Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
    return if (images && videos) "granted" else if (images || videos || selected) "partial" else "denied"
  }

  private val treePickLock = Any()

  // ------------------------------------------------------------------------------------
  // SAF picker plumbing
  //
  // `OnActivityResult` is registered once inside `definition()` (Expo only accepts
  // module event listeners during definition). The legacy
  // `expo.modules.core.ActivityResultListener` + `appContext.registerForActivityResult`
  // pair does NOT exist in expo-modules-core 58.0.22 and was removed; the README
  // records the verification trail.
  // ------------------------------------------------------------------------------------

  private fun safFiles(): SafFileAccess = SafFileAccess(
    (appContext.reactContext ?: appContext.applicationContext).contentResolver,
  )

  companion object {
    /** Request code for ACTION_OPEN_DOCUMENT_TREE; the result callback keys on this. */
    private const val SAF_TREE_REQUEST_CODE = 4712

    /** `MediaStore.DATE_ADDED` is unix **seconds**; the JS contract carries milliseconds. */
    private const val MILLIS_PER_SECOND = 1000L

    // MediaStore column names, taken from the platform declarations rather than from
    // Java interface constants: Images.Media/Video.Media only *declare* their own
    // EXTERNAL_CONTENT_URI and inherit the rest from ImageColumns/VideoColumns ->
    // MediaStore.MediaColumns -> BaseColumns, so re-deriving them here keeps every
    // string verified against android.jar (values in the comment on each line).
    private const val MEDIA_COLUMN_ID = "_id" // BaseColumns._ID
    private const val MEDIA_COLUMN_DISPLAY_NAME = "_display_name" // MediaColumns.DISPLAY_NAME
    private const val MEDIA_COLUMN_DATE_ADDED = "date_added" // MediaColumns.DATE_ADDED
    private const val MEDIA_COLUMN_WIDTH = "width" // MediaColumns.WIDTH
    private const val MEDIA_COLUMN_HEIGHT = "height" // MediaColumns.HEIGHT
    private const val MEDIA_COLUMN_MIME_TYPE = "mime_type" // MediaColumns.MIME_TYPE
    private const val MEDIA_COLUMN_SIZE = "_size" // MediaColumns.SIZE
  }

  override fun definition() = ModuleDefinition {
    Name("DshMobileNative")

    Events("onSocketEvent", "onUpdateDownloadEvent", "onNotificationAction", "onSpeechEvent", "onBackgroundState")

    // Synchronous JSI setter retires a queued MAIN effect before it touches the clipboard.
    Function("setPluginCopyOwner") { token: String ->
      require(token.length <= 128) { "invalid plugin owner" }
      pluginCopyOwner = token
    }
    AsyncFunction("copyPluginText") { value: String, tapExpiresAt: Double, ownerToken: String ->
      val now = System.currentTimeMillis().toDouble()
      val activity = appContext.currentActivity
      val keyguard = activity?.getSystemService(android.content.Context.KEYGUARD_SERVICE) as? android.app.KeyguardManager
      require(value.isNotEmpty() && value.length <= 8000 && !value.contains('\u0000') &&
        tapExpiresAt.isFinite() && tapExpiresAt >= now && tapExpiresAt <= now + 3000 &&
        ownerToken.isNotEmpty() && ownerToken == pluginCopyOwner && pluginEffectsForeground && activity != null && !activity.isFinishing && !activity.isDestroyed && keyguard?.isDeviceLocked == false && activity.window.decorView.isShown) { "plugin copy unavailable or expired" }
      val manager = activity.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
      manager.setPrimaryClip(android.content.ClipData.newPlainText("插件文字", value))
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("speechCapabilities") { speechRecognizer.capabilities() }.runOnQueue(Queues.MAIN)
    // Retained for older JS bundles; current JS uses the request-owned lifecycle gate.
    AsyncFunction("speechRequestPermission") { promise: Promise -> requestSpeechPermission { promise.resolve(it) } }.runOnQueue(Queues.MAIN)
    AsyncFunction("speechPrepare") { requestId: String, promise: Promise ->
      speechRecognizer.preparePermission(requestId, appContext.currentActivity, ::requestSpeechPermission) { promise.resolve(it) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("speechStart") { requestId: String -> speechRecognizer.start(requestId, appContext.currentActivity) }.runOnQueue(Queues.MAIN)
    AsyncFunction("speechStop") { requestId: String -> speechRecognizer.stop(requestId) }.runOnQueue(Queues.MAIN)
    AsyncFunction("speechCancel") { requestId: String -> speechRecognizer.cancel(requestId) }.runOnQueue(Queues.MAIN)
    OnActivityEntersBackground { pluginEffectsForeground = false; pluginCopyOwner = ""; speechRecognizer.setForeground(false) }

    AsyncFunction("getBackgroundState") {
      CetusBackgroundService.snapshot(appContext.applicationContext)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("syncBackgroundState") { state: Map<String, Any?>, promise: Promise ->
      try {
        val enabled = state["enabled"] as? Boolean ?: throw IllegalArgumentException("enabled is required")
        CetusBackgroundService.sync(
          appContext.applicationContext,
          backgroundClient,
          enabled,
          CetusBackgroundPolicy.summary(state),
          state["platformScopeJson"] as? String,
          state["platformFenceJson"] as? String,
          state["loginKey"] as? String,
          backgroundActionIsForeground(),
          state["userInitiated"] == true,
        ) { promise.resolve(it) }
      } catch (error: Exception) { promise.reject("ERR_BACKGROUND_START", error.message, error) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("showTestNotification") {
      if (backgroundActionIsForeground()) notifications().showTestNotification() else "notForeground"
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("notificationPermission") { promise: Promise ->
      try { readNotificationPermission { promise.resolve(it) } }
      catch (error: Throwable) { promise.reject("ERR_NOTIFICATION_PERMISSION", error.message, error) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("requestNotificationPermission") { promise: Promise ->
      try {
        if (android.os.Build.VERSION.SDK_INT < 33) readNotificationPermission { promise.resolve(it) }
        else {
          val permissions = appContext.permissions ?: throw IllegalStateException("Permissions manager unavailable")
          readNotificationPermission { state ->
            if (state["granted"] == true || state["canAskAgain"] != true) promise.resolve(state)
            else permissions.askForPermissions({ _ -> readNotificationPermission { promise.resolve(it) } }, android.Manifest.permission.POST_NOTIFICATIONS)
          }
        }
      } catch (error: Throwable) { promise.reject("ERR_NOTIFICATION_PERMISSION", error.message, error) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("openNotificationSettings") { notifications().openSettings() }.runOnQueue(Queues.MAIN)
    AsyncFunction("openBackgroundSettings") { notifications().openBackgroundSettings() }.runOnQueue(Queues.MAIN)
    AsyncFunction("getBackgroundGuide") { VendorBackgroundSettings(appContext.applicationContext).getGuide() }.runOnQueue(Queues.MAIN)
    AsyncFunction("openBackgroundGuideStep") { step: String -> VendorBackgroundSettings(appContext.applicationContext).openStep(step) }.runOnQueue(Queues.MAIN)
    AsyncFunction("conversationExportPrepare") { conversationExporter.prepare() }
    AsyncFunction("conversationExport") { markdown: String, promise: Promise ->
      conversationExporter.export(appContext.currentActivity, markdown, promise)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("diagnosticsPrepare") { diagnosticExporter.prepare() }
    AsyncFunction("diagnosticsGetSystemFacts") { diagnosticExporter.getSystemFacts() + networkStatus.facts() }
    AsyncFunction("diagnosticsExport") { json: String, promise: Promise ->
      diagnosticExporter.export(appContext.currentActivity, json, promise)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("showNotification") { value: Map<String, Any?>, promise: Promise ->
      try { notifications().show(value); promise.resolve(null) }
      catch (error: Throwable) { promise.reject("ERR_NOTIFICATION_SHOW", error.message, error) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("cancelNotification") { id: String -> notifications().cancel(id) }
    AsyncFunction("drainNotificationActions") {
      notifications().captureActivityIntent(appContext.currentActivity?.intent)
      notifications().drain()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("ackNotificationActions") { ids: List<String> -> notifications().ack(ids) }
    OnNewIntent { intent -> notifications().captureActivityIntent(intent) }
    OnActivityEntersForeground {
      pluginEffectsForeground = true
      speechRecognizer.setForeground(true)
      notifications().captureActivityIntent(appContext.currentActivity?.intent)
    }

    AsyncFunction("syncSplashTheme") { mode: String, promise: Promise ->
      try {
        SplashAppearance.sync(appContext.applicationContext, mode)
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.reject("ERR_SPLASH_THEME", error.message ?: "Could not sync splash appearance", error)
      }
    }.runOnQueue(Queues.MAIN)

    OnCreate {
      // A lazily created module may miss the Activity's earlier resume event.
      speechRecognizer.setForeground((appContext.reactContext as? com.facebook.react.bridge.ReactContext)?.lifecycleState == com.facebook.react.common.LifecycleState.RESUMED)
      networkStatus.start()
      tailnet.addRetirementListener(tailnetRetirement)
      notifications().addListener(notificationListener)
      updater.addListener(updateListenerOwner) { snapshot ->
        sendEvent("onUpdateDownloadEvent", snapshot)
      }
    }

    OnDestroy {
      pluginEffectsForeground = false
      speechRecognizer.destroy()
      networkStatus.stop()
      notifications().removeListener(notificationListener)
      CetusBackgroundService.detach(appContext.applicationContext, backgroundClient)
      controlRuntime().stopAll()
      documentPicker.cancel()
      diagnosticExporter.destroy()
      conversationExporter.destroy()
      cancelPendingAccountLogin()
      updater.removeListener(updateListenerOwner)
      // Download service and its own pinned client survive JS/module recreation.
      tailnet.removeRetirementListener(tailnetRetirement)
      transport.dispose()
      networkWorkers.shutdownNow()
      DeviceControlRuntime.release(controlRuntime())
    }

    /**
     * SAF tree picker result. Any other request code is ignored so unrelated component
     * results keep flowing to their own handlers.
     */
    OnActivityResult { _, payload ->
      documentPicker.result(payload.requestCode, payload.resultCode, payload.data)
      diagnosticExporter.onActivityResult(payload.requestCode, payload.resultCode, payload.data)
      conversationExporter.onActivityResult(payload.requestCode, payload.resultCode, payload.data)
      if (payload.requestCode == SAF_TREE_REQUEST_CODE) {
        val future = synchronized(treePickLock) {
          val current = pendingTreePick
          pendingTreePick = null
          current
        }
        future?.complete(payload.resultCode to payload.data)
      }
    }

    // ------------------------------------------------------------------------------------
    // Pinned transport (contracts/transport.ts)
    // ------------------------------------------------------------------------------------

    // v2 control: only trusted orchestration/UI invokes context installation and selectors.
    AsyncFunction("deviceControlBindConnection") { socketId: Int, connectionId: String, sourceId: String, promise: Promise ->
      try { controlRuntime().bindRemoteConnection(socketId, connectionId, sourceId); promise.resolve(null) }
      catch (error: Throwable) { promise.rejectNative(error) }
    }
    AsyncFunction("deviceControlInstallContext") { context: Map<String, Any?>, promise: Promise ->
      try { controlRuntime().install(context); promise.resolve(null) } catch (e: Throwable) { promise.rejectNative(e) }
    }
    AsyncFunction("deviceControlCheckContext") { context: Map<String, Any?>, promise: Promise ->
      try { controlRuntime().guard.check(context); promise.resolve(null) } catch(e: Throwable) { promise.rejectNative(e) }
    }
    AsyncFunction("deviceControlInvalidateTask") { taskId: String, promise: Promise ->
      controlRuntime().invalidateTask(taskId); promise.resolve(null)
    }
    AsyncFunction("deviceControlRevokeTask") { taskId: String, promise: Promise ->
      controlRuntime().stopTask(taskId); promise.resolve(null)
    }
    AsyncFunction("deviceControlRevokeSource") { sourceId: String, promise: Promise ->
      controlRuntime().stopSource(sourceId); promise.resolve(null)
    }
    AsyncFunction("deviceControlPause") { paused: Boolean, promise: Promise ->
      controlRuntime().pause(paused); promise.resolve(null)
    }
    AsyncFunction("deviceControlExecute") { request: Map<String, Any?>, promise: Promise ->
      try { controlRuntime().execute(request) { promise.resolve(it) } } catch(e: Throwable) { promise.rejectNative(e) }
    }
    AsyncFunction("deviceControlReadArtifact") { context: Map<String, Any?>, artifactId: String, offset: Int, maxBytes: Int, promise: Promise ->
      try { promise.resolve(controlRuntime().readArtifact(context, artifactId, offset, maxBytes)) } catch(e: Throwable) { promise.rejectNative(e) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("deviceControlCapabilities") { promise: Promise ->
      try { promise.resolve(controlRuntime().capabilities()) } catch(e: Throwable) { promise.rejectNative(e) }
    }
    AsyncFunction("deviceControlListApps") { promise: Promise ->
      try { promise.resolve(controlRuntime().listApps()) } catch(e: Throwable) { promise.rejectNative(e) }
    }
    AsyncFunction("deviceControlOperationGet") { sourceId: String, taskId: String, operationId: String, promise: Promise ->
      try { promise.resolve(controlRuntime().operationGet(sourceId, taskId, operationId)) } catch(e: Throwable) { promise.rejectNative(e) }
    }
    AsyncFunction("deviceControlOpenAccessibilitySettings") { promise: Promise ->
      try {
        val activity = appContext.currentActivity ?: controlFail("device/foreground-required", "return to the app first")
        activity.startActivity(Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS))
        promise.resolve(null)
      } catch(e: Throwable) { promise.rejectNative(e) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("deviceControlOpenPermissionSettings") { capabilityId: String, promise: Promise ->
      try {
        val activity = appContext.currentActivity ?: controlFail("device/foreground-required", "return to the app first")
        var opened = false
        var lastError: Exception? = null
        for (target in DevicePermissionPolicy.settingsTargets(capabilityId, activity.packageName)) {
          val intent = Intent(target.action)
          target.packageExtra?.let { intent.putExtra(Intent.EXTRA_PACKAGE_NAME, it) }
          target.uri?.let { intent.data = android.net.Uri.parse(it) }
          try {
            activity.startActivity(intent)
            opened = true
            break
          } catch (error: android.content.ActivityNotFoundException) { lastError = error }
            catch (error: SecurityException) { lastError = error }
        }
        if (!opened) throw lastError ?: IllegalStateException("app permission settings unavailable")
        promise.resolve(null)
      } catch (error: Throwable) { promise.rejectNative(error) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("deviceControlPickDocument") { context: Map<String, Any?>, options: Map<String, Any?>, promise: Promise ->
      try { documentPicker.launch(appContext.currentActivity ?: controlFail("device/foreground-required", "return to the app first"), context, options, promise) }
      catch(e: Throwable) { promise.rejectNative(e) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("deviceControlSelectDocument") { options: Map<String, Any?>, promise: Promise ->
      try { documentPicker.launch(appContext.currentActivity ?: controlFail("device/foreground-required", "return to the app first"), null, options, promise) }
      catch(e: Throwable) { promise.rejectNative(e) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("safPersistDocument") { uri: String, flags: Int, promise: Promise ->
      try {
        val bits = flags and (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        if (bits == 0) controlFail("device/permission-revoked", "no system grant was selected")
        appContext.applicationContext.contentResolver.takePersistableUriPermission(android.net.Uri.parse(uri), bits)
        promise.resolve(true)
      } catch(e: Throwable) { promise.rejectNative(e) }
    }

    // Blocking HTTP/node work never occupies Expo's queue: close/cancel must stay runnable.
    AsyncFunction("request") { url: String, expectedSpkiB64: String, method: String, headers: Map<String, String>, body: String?, requestId: Int, promise: Promise ->
      val operationIsCurrent = tailnet.operationFence(url)
      networkWorkers.execute {
        try { promise.resolve(transport.request(url, expectedSpkiB64, method, headers, body, requestId, operationIsCurrent)) }
        catch (error: Throwable) { promise.rejectNative(error) }
      }
    }

    AsyncFunction("cancelRequest") { requestId: Int -> transport.cancelRequest(requestId) }

    AsyncFunction("tailnetStatus") { promise: Promise ->
      networkWorkers.execute { try { promise.resolve(tailnet.status()) } catch (error: Throwable) { promise.rejectNative(error) } }
    }
    AsyncFunction("tailnetStart") { promise: Promise ->
      val ticket = tailnet.reserveIntent(false)
      networkWorkers.execute { try { promise.resolve(tailnet.start(ticket)) } catch (error: Throwable) { promise.rejectNative(error) } }
    }
    AsyncFunction("tailnetRestart") { promise: Promise ->
      val ticket = tailnet.reserveIntent(false)
      networkWorkers.execute { try { promise.resolve(tailnet.restart(ticket)) } catch (error: Throwable) { promise.rejectNative(error) } }
    }
    AsyncFunction("tailnetStartWithAuthKey") { authKey: String, hostname: String, promise: Promise ->
      val ticket = tailnet.reserveIntent(false)
      networkWorkers.execute { try { promise.resolve(tailnet.startWithAuthKey(ticket, authKey, hostname)) } catch (error: Throwable) { promise.rejectNative(error) } }
    }
    AsyncFunction("tailnetLogin") { promise: Promise ->
      val ticket = tailnet.reserveIntent(false)
      networkWorkers.execute { try { promise.resolve(tailnet.login(ticket)) } catch (error: Throwable) { promise.rejectNative(error) } }
    }
    AsyncFunction("tailnetStop") { promise: Promise ->
      val ticket = tailnet.reserveIntent(true)
      networkWorkers.execute { try { promise.resolve(tailnet.stop(ticket)) } catch (error: Throwable) { promise.rejectNative(error) } }
    }
    AsyncFunction("tailnetLogout") { promise: Promise ->
      val ticket = tailnet.reserveIntent(true)
      networkWorkers.execute { try { promise.resolve(tailnet.logout(ticket)) } catch (error: Throwable) { promise.rejectNative(error) } }
    }

    AsyncFunction("openSocket") { url: String, expectedSpkiB64: String, socketId: Int, promise: Promise ->
      val operationIsCurrent = tailnet.operationFence(url)
      networkWorkers.execute {
        try {
          controlRuntime().setRemoteSocket(socketId)
          transport.openSocket(url, expectedSpkiB64, socketId, operationIsCurrent)
          promise.resolve(null)
        } catch (error: Throwable) {
          controlRuntime().stopRemote(socketId)
          promise.rejectNative(error)
        }
      }
    }

    AsyncFunction("sendSocket") { socketId: Int, text: String, promise: Promise ->
      try {
        transport.sendSocket(socketId, text)
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("closeSocket") { socketId: Int, code: Int, reason: String, promise: Promise ->
      try {
        transport.closeSocket(socketId, code, reason)
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    // ------------------------------------------------------------------------------------
    // Platform transport + secure store (phase C, items 16-18; contracts/platform-transport.ts)
    // Independent system-network HTTPS client.
    // ------------------------------------------------------------------------------------

    AsyncFunction("platformTransportConfigure") { origin: String, bootId: String, promise: Promise ->
      try {
        // Durably mark this install as platform-configured BEFORE any platform state is usable, so a
        // later untagged headless entrypoint (e.g. cold-start service start) is classified
        // configured-and-fenced, never legacy. If the marker cannot be persisted we fail closed and
        // refuse to hand out a transport.
        if (!notifications().markPlatformConfigured()) {
          throw IllegalStateException("platform configured marker could not be persisted")
        }
        platformTransport?.dispose()
        val created = PlatformApiTransport(origin, bootId)
        platformTransport = created
        promise.resolve(created.currentGeneration().toNativeMap())
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformTransportGeneration") { promise: Promise ->
      try {
        promise.resolve(requirePlatformTransport().currentGeneration().toNativeMap())
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformTransportBumpConnection") { promise: Promise ->
      try {
        val current = requirePlatformTransport()
        current.bumpConnection()
        promise.resolve(current.currentGeneration().toNativeMap())
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformTransportBumpTask") { promise: Promise ->
      try {
        val current = requirePlatformTransport()
        current.bumpTask()
        promise.resolve(current.currentGeneration().toNativeMap())
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformTransportBumpAll") { promise: Promise ->
      try {
        val current = requirePlatformTransport()
        current.bumpAll()
        promise.resolve(current.currentGeneration().toNativeMap())
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformTransportSetGeneration") { generation: Map<String, Any?>, promise: Promise ->
      try {
        val current = requirePlatformTransport()
        val bootId = generation["bootId"] as? String
          ?: throw IllegalArgumentException("bootId required")
        require(bootId == current.currentGeneration().bootId) { "platform generation bootId mismatch" }
        val connectionGeneration = (generation["connectionGeneration"] as? Number)?.toLong()
          ?: throw IllegalArgumentException("connectionGeneration required")
        val taskGeneration = (generation["taskGeneration"] as? Number)?.toLong()
          ?: throw IllegalArgumentException("taskGeneration required")
        current.adoptGeneration(connectionGeneration, taskGeneration)
        promise.resolve(current.currentGeneration().toNativeMap())
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformTransportCancelAll") { promise: Promise ->
      try {
        platformTransport?.cancelAll()
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformTransportCancel") { requestId: Int, promise: Promise ->
      try {
        platformTransport?.cancel(requestId)
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformTransportDispose") { promise: Promise ->
      try {
        platformTransport?.dispose()
        platformTransport = null
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformRequest") { path: String, method: String, body: String?, credentialToken: String?, headers: Map<String, String>?, options: Map<String, Any?>, promise: Promise ->
      try {
        val current = requirePlatformTransport()
        val fence = requireFence(options)
        val generation = PlatformGeneration(fence.bootId, fence.connectionGeneration, fence.taskGeneration)
        val requestId = (options["requestId"] as? Number)?.toInt()?.takeIf { it > 0 }
          ?: throw IllegalArgumentException("invalid platform requestId")
        val timeoutMs = (options["timeoutMs"] as? Number)?.toLong()?.takeIf { it > 0 }
          ?: throw IllegalArgumentException("invalid platform timeoutMs")
        networkWorkers.execute {
          try {
            val response = current.request(
              path = path,
              method = method,
              body = body,
              credentialToken = credentialToken,
              extraHeaders = headers ?: emptyMap(),
              generation = generation,
              timeoutMs = timeoutMs,
              requestId = requestId,
            )
            promise.resolve(
              mapOf(
                "origin" to response.origin,
                "status" to response.status,
                "body" to response.body,
                "connectionGeneration" to response.connectionGeneration,
              ),
            )
          } catch (error: Throwable) {
            promise.rejectNative(error)
          }
        }
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformSecureGet") { key: String, promise: Promise ->
      try {
        promise.resolve(platformSecureStore.get(key))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformSecureSet") { key: String, value: String, promise: Promise ->
      try {
        platformSecureStore.set(key, value)
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformSecureDelete") { key: String, promise: Promise ->
      try {
        platformSecureStore.delete(key)
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformSecureKeys") { prefix: String, promise: Promise ->
      try {
        promise.resolve(platformSecureStore.keys(prefix))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    // ------------------------------------------------------------------------------------
    // Platform notification scope lifecycle and inbox.
    // ------------------------------------------------------------------------------------

    Function("platformNotificationsSetLogin") { loginKey: String? ->
      val context = appContext.applicationContext
      notifications().setPlatformLogin(loginKey) { CetusBackgroundService.platformLoginChanged(context) }
    }

    AsyncFunction("platformNotificationsBindScopeForLogin") { scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, loginKey: String, promise: Promise ->
      try {
        promise.resolve(notifications().bindPlatformScope(requireScope(scopeJson), requireFence(fenceJson), loginKey))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformNotificationsRebindScopeForLogin") { scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, loginKey: String, promise: Promise ->
      try {
        promise.resolve(notifications().bindPlatformScope(requireScope(scopeJson), requireFence(fenceJson), loginKey, freshProof = true))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformNotificationsCancel") { scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, id: String, promise: Promise ->
      try {
        promise.resolve(notifications().cancelPlatformNotification(requireScope(scopeJson), requireFence(fenceJson), id))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformNotificationsBindScope") { scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, promise: Promise ->
      try {
        val scope = requireScope(scopeJson)
        val fence = requireFence(fenceJson)
        promise.resolve(notifications().bindPlatformScope(scope, fence))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformNotificationsUnbindScope") { scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, promise: Promise ->
      try {
        promise.resolve(notifications().unbindPlatformScope(requireScope(scopeJson), requireFence(fenceJson)))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformNotificationsRetireSession") { scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, sessionId: String, promise: Promise ->
      try {
        promise.resolve(notifications().retirePlatformSession(requireScope(scopeJson), requireFence(fenceJson), sessionId))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformNotificationsClearScope") { promise: Promise ->
      try {
        promise.resolve(notifications().clearPlatformScope())
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformNotificationsActiveScope") { promise: Promise ->
      try {
        promise.resolve(notifications().activePlatformScope()?.toNativeMap())
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformNotificationsRetireScope") { scopeJson: Map<String, Any?>, categories: List<String>, promise: Promise ->
      try {
        val scope = requireScope(scopeJson)
        val outcome = notifications().retirePlatformScope(scope, categories)
        promise.resolve(
          mapOf(
            "scopeKey" to outcome.scopeKey,
            "completed" to outcome.completed,
            "failedStep" to outcome.failedStep,
            "retired" to outcome.retired,
          ),
        )
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformNotificationsHeadlessDecision") { origin: String, scopeJson: Map<String, Any?>?, fenceJson: Map<String, Any?>?, bootId: String, credentialsAvailable: Boolean, deviceLocked: Boolean, actionRequiresUserPresence: Boolean, promise: Promise ->
      try {
        val originEnum = runCatching { PlatformHeadlessFence.Origin.valueOf(origin) }
          .getOrElse { throw IllegalArgumentException("invalid headless origin") }
        val decision = notifications().headlessDecision(
          origin = originEnum,
          incomingScope = scopeFromJsonMap(scopeJson),
          incomingFence = fenceFromJsonMap(fenceJson),
          bootId = bootId,
          credentialsAvailable = credentialsAvailable,
          deviceLocked = deviceLocked,
          actionRequiresUserPresence = actionRequiresUserPresence,
        )
        promise.resolve(
          mapOf(
            "outcome" to decision.outcome.name,
            "reason" to decision.reason,
            "fenced" to decision.fenced,
          ),
        )
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformNotificationsInbox") { scopeJson: Map<String, Any?>, promise: Promise ->
      try {
        promise.resolve(PlatformNotificationInbox.get(appContext.applicationContext).inbox(requireScope(scopeJson)))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformNotificationsRecord") { scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, recordJson: Map<String, Any?>, promise: Promise ->
      try {
        val scope = requireScope(scopeJson)
        val fence = requireFence(fenceJson)
        val recordId = recordJson["recordId"] as? String ?: throw IllegalArgumentException("recordId required")
        val kind = recordJson["kind"] as? String ?: throw IllegalArgumentException("kind required")
        val actionIds = (recordJson["actionIds"] as? List<*>)?.map { it?.toString() ?: "" } ?: emptyList()
        val createdAt = (recordJson["createdAt"] as? Number)?.toLong() ?: System.currentTimeMillis()
        val expiresAt = (recordJson["expiresAt"] as? Number)?.toLong()
        val sessionId = (recordJson["sessionId"] as? String)?.also { require(it.length in 1..256) { "Invalid sessionId" } }
        val ok = PlatformNotificationInbox.get(appContext.applicationContext)
          .record(scope, fence, recordId, kind, actionIds, createdAt, expiresAt, sessionId)
        promise.resolve(ok)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformNotificationsMarkRetired") { scopeJson: Map<String, Any?>, categories: List<String>, promise: Promise ->
      try {
        promise.resolve(
          notifications().retirePlatformScope(requireScope(scopeJson), categories).retired,
        )
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformNotificationsClearRecords") { scopeJson: Map<String, Any?>, promise: Promise ->
      try {
        promise.resolve(
          PlatformNotificationInbox.get(appContext.applicationContext).clearRecords(requireScope(scopeJson)),
        )
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    // ------------------------------------------------------------------------------------
    // Device identity (contracts/crypto.ts)
    // ------------------------------------------------------------------------------------

    AsyncFunction("startAccountLogin") { state: String, promise: Promise ->
      var created: DeepSeekLoginCallback? = null
      try {
        val callback = synchronized(accountLoginLock) {
          check(accountLogin == null) { "Account login is already running" }
          DeepSeekLoginCallback().also { accountLogin = it; created = it }
        }
        promise.resolve(callback.start(state))
      } catch (error: Throwable) {
        created?.let { callback ->
          synchronized(accountLoginLock) { if (accountLogin === callback) accountLogin = null }
          callback.cancel()
        }
        promise.rejectNative(error)
      }
    }

    AsyncFunction("waitForAccountLogin") { promise: Promise ->
      val callback = synchronized(accountLoginLock) { accountLogin }
      if (callback == null) {
        promise.reject("ERR_ACCOUNT_LOGIN", "Account login was not started", null)
      } else {
        // Never block the Expo queue: cancel must work while the browser is open.
        Thread({
          try {
            promise.resolve(callback.waitForCallback())
          } catch (error: Throwable) {
            promise.rejectNative(error)
          } finally {
            callback.cancel()
            synchronized(accountLoginLock) { if (accountLogin === callback) accountLogin = null }
          }
        }, "dsh-account-login").apply { isDaemon = true }.start()
      }
    }

    AsyncFunction("cancelAccountLogin") { promise: Promise ->
      cancelPendingAccountLogin()
      promise.resolve(null)
    }

    AsyncFunction("ensureIdentity") { promise: Promise ->
      try {
        promise.resolve(identityStore.ensureIdentity().toNativeMap())
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("getIdentity") { promise: Promise ->
      try {
        promise.resolve(identityStore.getIdentity()?.toNativeMap())
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("deleteIdentity") { promise: Promise ->
      try {
        identityStore.deleteIdentity()
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("signText") { context: String, promise: Promise ->
      try {
        promise.resolve(identityStore.signText(context))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("verifyText") { publicKeyB64url: String, context: String, signatureB64url: String, promise: Promise ->
      try {
        promise.resolve(identityStore.verifyText(publicKeyB64url, context, signatureB64url))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("randomBytes") { length: Int, promise: Promise ->
      try {
        promise.resolve(Base64Url.encode(identityStore.randomBytes(length)))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    // ------------------------------------------------------------------------------------
    // App build info + APK update (contracts/update.ts, docs/protocol.md §15)
    // ------------------------------------------------------------------------------------

    /**
     * The installed build's identity. `versionCode` is what the update decision
     * compares against the signed manifest; `versionName` is display only.
     */
    AsyncFunction("getAppBuildInfo") { promise: Promise ->
      try {
        val context = appContext.reactContext ?: appContext.applicationContext
        val info = context.packageManager.getPackageInfo(context.packageName, 0)
        @Suppress("DEPRECATION")
        val versionCode = if (android.os.Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
        promise.resolve(
          mapOf(
            "packageName" to context.packageName,
            "versionCode" to versionCode,
            "versionName" to (info.versionName ?: ""),
          ),
        )
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("requestUpdateManifest") { promise: Promise ->
      try {
        val origin = requirePlatformTransport().origin
        networkWorkers.execute {
          try {
            promise.resolve(updater.requestManifest(origin))
          } catch (error: Throwable) {
            promise.rejectNative(error)
          }
        }
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Stream the signed Gateway artifact to app cache and verify its SHA-256 and size. */
    AsyncFunction("downloadUpdateApk") {
      fileUrl: String,
      expectedSha256: String,
      expectedSizeBytes: Double,
      promise: Promise ->
      try {
        val origin = requirePlatformTransport().origin.origin
        val spec = UpdateDownloadRequest.create(origin, fileUrl, expectedSha256, expectedSizeBytes)
        updater.download(spec, updateListenerOwner) { result, error ->
          if (error != null) promise.rejectNative(error) else promise.resolve(result)
        }
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("getUpdateDownloadState") { promise: Promise ->
      try {
        promise.resolve(updater.getState(requirePlatformTransport().origin.origin))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Explicit JS action only; rereads and hashes the cached APK before opening Android UI. */
    AsyncFunction("installUpdateApk") { path: String, promise: Promise ->
      try {
        val activity = appContext.currentActivity
          ?: throw PinnedTransportException("ERR_UPDATE_FOREGROUND_REQUIRED", "return to the app before installing")
        updater.install(path, requirePlatformTransport().origin.origin, activity) { error ->
          if (error != null) promise.rejectNative(error) else promise.resolve(null)
        }
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Clears cached downloads while protecting any active transfer or installation check. */
    AsyncFunction("clearUpdateFiles") { promise: Promise ->
      try {
        updater.clear()
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    // ------------------------------------------------------------------------------------
    // Device tool kernel, D1 read-only set (docs/protocol.md §5.12; src/device/executor.ts)
    //
    // Scope rules enforced here (the bridge's scope string is advisory):
    //  - fs.* touches the app's own files dir and persisted SAF tree grants.
    //    SAF read/write roots reflect the permission bits Android actually holds.
    //  - media.search reads MediaStore and requires READ_MEDIA_IMAGES/VIDEO
    //    (or READ_EXTERNAL_STORAGE below API 33).
    //  - calendar.read requires READ_CALENDAR.
    //
    // `deviceFsRoot()`/`hasPermission()` are private MEMBER functions declared below the
    // class body: `private` is not applicable to a local function, and members avoid
    // rebuilding them on every `definition()` call.
    // ------------------------------------------------------------------------------------

    AsyncFunction("devicePermissionStates") { promise: Promise ->
      try {
        val mediaState = deviceMediaState()
        val calendarGranted = hasPermission(android.Manifest.permission.READ_CALENDAR)
        promise.resolve(
          listOf(
            mapOf("id" to "fs.list", "v" to 1, "state" to "granted", "granted" to listOf(deviceFsRoot()) + safFiles().roots(false)),
            mapOf("id" to "fs.read", "v" to 1, "state" to "granted", "granted" to listOf(deviceFsRoot()) + safFiles().roots(false)),
            mapOf("id" to "fs.write", "v" to 1, "state" to "granted", "granted" to listOf(deviceFsRoot()) + safFiles().roots(true)),
            mapOf("id" to "media.search", "v" to 1, "state" to mediaState),
            mapOf("id" to "calendar.read", "v" to 1, "state" to if (calendarGranted) "granted" else "denied"),
          )
        )
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Actual OS state plus Expo's persisted canAskAgain; never requests permissions. */
    AsyncFunction("deviceSystemPermissionStates") { promise: Promise ->
      try {
        readDeviceSystemPermission(android.Manifest.permission.READ_MEDIA_IMAGES) { media ->
          readDeviceSystemPermission(android.Manifest.permission.READ_CALENDAR) { calendar ->
            promise.resolve(listOf(media.value("media"), calendar.value("calendar")))
          }
        }
      } catch (error: Throwable) { promise.rejectNative(error) }
    }.runOnQueue(Queues.MAIN)

    /** Await Expo's callback, but only request missing, re-askable runtime access. */
    AsyncFunction("ensureDevicePermission") { permission: String, promise: Promise ->
      try {
        val permissions = runtimePermissions(permission)
        val manager = appContext.permissions ?: throw IllegalStateException("permissions manager unavailable")
        readDeviceSystemPermission(permission) { state ->
          DevicePermissionPolicy.ensure(state,
            request = { done -> manager.askForPermissions({ _ -> done() }, *permissions) },
            actualStatus = { devicePermissionStatus(permission) },
            complete = { granted -> promise.resolve(granted) },
          )
        }
      } catch (error: Throwable) { promise.rejectNative(error) }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("deviceFsList") { root: String, max: Double, promise: Promise ->
      if (root.startsWith("content:")) {
        try { promise.resolve(safFiles().list(root, max.toInt())) }
        catch (error: Throwable) { promise.rejectNative(error) }
        return@AsyncFunction
      }
      try {
        val base = java.io.File(deviceFsRoot())
        val target = java.io.File(root)
        if (target != base && !target.canonicalPath.startsWith(base.canonicalPath + "/")) {
          throw IllegalArgumentException("root outside the app's allowed roots")
        }
        if (!target.exists() || !target.isDirectory) {
          throw IllegalArgumentException("root is not a directory")
        }
        val entries = target.listFiles()
          ?.sortedBy { it.name }
          ?.take(max.toInt().coerceAtMost(200))
          ?.map { file ->
            mapOf(
              "name" to file.name,
              "path" to file.absolutePath,
              "kind" to if (file.isDirectory) "directory" else "file",
              *(if (file.isFile) arrayOf("bytes" to file.length()) else emptyArray<Pair<String, Any>>()),
            )
          }
          ?: emptyList<Map<String, Any?>>()
        promise.resolve(entries)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Window read: at most `maxBytes` raw bytes, returned as standard base64. */
    AsyncFunction("deviceFsRead") { path: String, offset: Double, maxBytes: Double, promise: Promise ->
      if (path.startsWith("content:")) {
        try { promise.resolve(safFiles().read(path, offset.toLong(), maxBytes.toInt())) }
        catch (error: Throwable) { promise.rejectNative(error) }
        return@AsyncFunction
      }
      try {
        val base = java.io.File(deviceFsRoot())
        val file = java.io.File(path)
        if (!file.canonicalPath.startsWith(base.canonicalPath + "/") && file != base) {
          throw IllegalArgumentException("path outside the app's allowed roots")
        }
        if (!file.exists() || !file.isFile) throw IllegalArgumentException("not a regular file")
        val size = file.length()
        val start = offset.toLong().coerceIn(0, size)
        val length = maxBytes.toLong().coerceAtMost(180 * 1024).coerceAtMost(size - start)
        java.io.RandomAccessFile(file, "r").use { raf ->
          raf.seek(start)
          val buffer = ByteArray(length.toInt())
          raf.readFully(buffer)
          val encoded = android.util.Base64.encodeToString(buffer, android.util.Base64.NO_WRAP)
          promise.resolve(
            mapOf(
              "data" to encoded,
              "bytes" to size,
              "eof" to (start + length >= size),
            )
          )
        }
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /**
     * Most recent media items (MediaStore), photos **and** video clips
     * (docs/protocol.md §5.12.5 `device_media_recent`). Metadata only — never bytes.
     *
     * Images and video live in two separate MediaStore collections on Android (two
     * distinct `EXTERNAL_CONTENT_URI` roots), so each is queried for the same bounded
     * candidate window, tagged with its `kind`, then merged by `DATE_ADDED` descending
     * and clipped to [limit]. The `days` filter is applied to both queries.
     */
    AsyncFunction("deviceMediaRecent") { limit: Double, days: Double?, promise: Promise ->
      try {
        if (deviceMediaState() == "denied") throw SecurityException("media read permission not granted")
        val context = appContext.reactContext ?: appContext.applicationContext
        val now = System.currentTimeMillis()
        val since = if (days != null) now - (days.toLong() * 86_400_000L) else 0L
        val count = limit.toInt().coerceAtMost(100)

        /**
         * One collection query. `collectionUri` is Images.Media or Video.Media
         * `EXTERNAL_CONTENT_URI` (each declares its own); the projection is the shared
         * MediaStore column set, so the same seven indices apply to both.
         */
        fun queryCollection(
          collectionUri: android.net.Uri,
          kind: String,
        ): List<Map<String, Any?>> {
          val projection = arrayOf(
            MEDIA_COLUMN_ID,
            MEDIA_COLUMN_DISPLAY_NAME,
            MEDIA_COLUMN_DATE_ADDED,
            MEDIA_COLUMN_WIDTH,
            MEDIA_COLUMN_HEIGHT,
            MEDIA_COLUMN_MIME_TYPE,
            MEDIA_COLUMN_SIZE,
          )
          val selection = if (since > 0) "$MEDIA_COLUMN_DATE_ADDED >= ?" else null
          val selectionArgs = if (since > 0) arrayOf((since / MILLIS_PER_SECOND).toString()) else null
          val rows = mutableListOf<Map<String, Any?>>()
          context.contentResolver.query(
            collectionUri,
            projection,
            selection,
            selectionArgs,
            "$MEDIA_COLUMN_DATE_ADDED DESC",
          )?.use { cursor ->
            while (cursor.moveToNext() && rows.size < count) {
              rows.add(
                mapOf(
                  "id" to cursor.getLong(0),
                  "name" to cursor.getString(1),
                  "dateAddedMs" to (cursor.getLong(2) * MILLIS_PER_SECOND),
                  "width" to cursor.getInt(3),
                  "height" to cursor.getInt(4),
                  "mime" to cursor.getString(5),
                  "bytes" to cursor.getLong(6),
                  "kind" to kind,
                )
              )
            }
          }
          return rows
        }

        val selected = android.os.Build.VERSION.SDK_INT >= 34 &&
          hasPermission(android.Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
        val legacy = android.os.Build.VERSION.SDK_INT < 33 &&
          hasPermission(android.Manifest.permission.READ_EXTERNAL_STORAGE)
        val images = if (legacy || selected || hasPermission(android.Manifest.permission.READ_MEDIA_IMAGES)) queryCollection(
          android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
          "image",
        ) else emptyList()
        val videos = if (legacy || selected || hasPermission(android.Manifest.permission.READ_MEDIA_VIDEO)) queryCollection(
          android.provider.MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
          "video",
        ) else emptyList()

        // Each collection is already DATE_ADDED DESC; sort the merged list by the
        // long-valued `dateAddedMs` (no cast) and clip once across both kinds.
        val items = (images + videos)
          .sortedByDescending { (it["dateAddedMs"] as? Long) ?: 0L }
          .take(count)

        promise.resolve(items)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Upcoming calendar events (CalendarContract.Instances). */
    AsyncFunction("deviceCalendarUpcoming") { days: Double, max: Double, promise: Promise ->
      try {
        if (!hasPermission(android.Manifest.permission.READ_CALENDAR)) {
          throw SecurityException("READ_CALENDAR not granted")
        }
        val context = appContext.reactContext ?: appContext.applicationContext
        val now = System.currentTimeMillis()
        val until = now + (days.toLong().coerceIn(1, 31) * 86_400_000L)
        val builder = android.provider.CalendarContract.Instances.CONTENT_URI.buildUpon()
        android.content.ContentUris.appendId(builder, now)
        android.content.ContentUris.appendId(builder, until)
        val projection = arrayOf(
          android.provider.CalendarContract.Instances.TITLE,
          android.provider.CalendarContract.Instances.BEGIN,
          android.provider.CalendarContract.Instances.END,
          android.provider.CalendarContract.Instances.ALL_DAY,
          android.provider.CalendarContract.Instances.CALENDAR_DISPLAY_NAME,
        )
        val events = mutableListOf<Map<String, Any?>>()
        context.contentResolver.query(builder.build(), projection, null, null, "${android.provider.CalendarContract.Instances.BEGIN} ASC")
          ?.use { cursor ->
            while (cursor.moveToNext() && events.size < max.toInt().coerceAtMost(100)) {
              events.add(
                mapOf(
                  "title" to cursor.getString(0),
                  "beginMs" to cursor.getLong(1),
                  "endMs" to cursor.getLong(2),
                  "allDay" to (cursor.getInt(3) == 1),
                  "calendar" to cursor.getString(4),
                )
              )
            }
          }
        promise.resolve(events)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Write bytes (standard base64) into one app-dir file. D2 write path for path-backed roots. */
    AsyncFunction("deviceFsWrite") { path: String, dataBase64: String, append: Boolean, promise: Promise ->
      if (path.startsWith("content:")) {
        try { promise.resolve(safFiles().write(path, dataBase64, append)) }
        catch (error: Throwable) { promise.rejectNative(error) }
        return@AsyncFunction
      }
      try {
        val base = java.io.File(deviceFsRoot())
        val file = java.io.File(path)
        if (!file.canonicalPath.startsWith(base.canonicalPath + "/") && file != base) {
          throw IllegalArgumentException("path outside the app's allowed roots")
        }
        file.parentFile?.mkdirs()
        val bytes = android.util.Base64.decode(dataBase64, android.util.Base64.NO_WRAP)
        java.io.FileOutputStream(file, append).use { out ->
          out.write(bytes)
          out.flush()
        }
        promise.resolve(mapOf("bytes" to bytes.size.toLong()))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /**
     * SAF tree picker (D2 授权 UI): launches ACTION_OPEN_DOCUMENT_TREE and resolves
     * `{ uri, flags }` for the picked tree, or null when the user cancelled.
     *
     * `flags` is the **actual** grant bitmask from the result Intent
     * (`Intent.getFlags()`), never an assumed READ|WRITE pair: DocumentsUI may grant
     * either bit, and the caller must clip the persist call to what was really handed
     * out. The persist step (`safPersistTree`) is separate on purpose.
     *
     * Threading: `startActivityForResult` must run on the UI thread while the
     * AsyncFunction body runs on the module queue, so the launch is posted to the main
     * looper; the wait happens on a background thread and the promise resolves back on
     * the main looper.
     */
    AsyncFunction("safPickTree") { promise: Promise ->
      try {
        val activity = appContext.currentActivity
          ?: throw IllegalStateException("return to the app before picking a folder")
        val future = CompletableFuture<Pair<Int, Intent?>>()
        synchronized(treePickLock) {
          if (pendingTreePick != null) {
            throw IllegalStateException("a folder picker is already open")
          }
          pendingTreePick = future
        }

        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
        intent.addFlags(
          Intent.FLAG_GRANT_READ_URI_PERMISSION or
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
        )

        // The AsyncFunction body runs on the module queue; the picker must be launched
        // from the UI thread, so hop to the main looper first.
        android.os.Handler(android.os.Looper.getMainLooper()).post {
          try {
            activity.startActivityForResult(intent, SAF_TREE_REQUEST_CODE)
          } catch (error: Throwable) {
            synchronized(treePickLock) { if (pendingTreePick === future) pendingTreePick = null }
            future.completeExceptionally(error)
          }
        }

        Thread {
          // Off the main thread so the result callback can still reach the looper.
          val result = try {
            future.get(15, java.util.concurrent.TimeUnit.MINUTES)
          } catch (_: Exception) {
            null
          }
          // A timed-out or abandoned pick must not block the next one.
          synchronized(treePickLock) { if (pendingTreePick === future) pendingTreePick = null }

          val pair = result
          val uri = pair?.second?.data
          android.os.Handler(android.os.Looper.getMainLooper()).post {
            if (pair == null || pair.first != Activity.RESULT_OK || uri == null) {
              // Cancelled, timed out, or the picker returned no URI.
              promise.resolve(null)
            } else {
              promise.resolve(
                mapOf(
                  "uri" to uri.toString(),
                  // The real grant mask from the result Intent, not a guess.
                  "flags" to (pair.second?.flags ?: 0),
                )
              )
            }
          }
        }.start()
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /**
     * Persist a picked tree grant. [flags] is the grant bitmask observed on the result
     * Intent; only the persistable READ/WRITE bits are kept and everything else is
     * dropped. A read-only pick therefore persists READ alone — this never adds WRITE
     * that the user did not grant (读写分离, android doc §1.2).
     */
    AsyncFunction("safPersistTree") { treeUri: String, flags: Int, promise: Promise ->
      try {
        val persistable = flags and (
          Intent.FLAG_GRANT_READ_URI_PERMISSION or
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION
          )
        if (persistable == 0) {
          throw SecurityException("the picker granted no persistable read/write permission")
        }
        val context = appContext.reactContext ?: appContext.applicationContext
        val uri = android.net.Uri.parse(treeUri)
        val resolver = context.contentResolver
        val held = resolver.persistedUriPermissions.firstOrNull { it.uri == uri }
        val previousFlags = (if (held?.isReadPermission == true) Intent.FLAG_GRANT_READ_URI_PERMISSION else 0) or
          (if (held?.isWritePermission == true) Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0)
        val released = safPermissionBitsToRelease(previousFlags, persistable)
        // takePersistableUriPermission adds bits; explicitly drop stale WRITE on a read-only re-pick.
        // Any release/take failure reaches rejectNative, so the UI cannot report a false success.
        if (released != 0) resolver.releasePersistableUriPermission(uri, released)
        resolver.takePersistableUriPermission(uri, persistable)
        promise.resolve(true)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Drop one persisted tree grant (revoke flow). */
    AsyncFunction("safReleaseTree") { treeUri: String, promise: Promise ->
      try {
        val context = appContext.reactContext ?: appContext.applicationContext
        val uri = android.net.Uri.parse(treeUri)
        for (permission in context.contentResolver.persistedUriPermissions) {
          if (permission.uri == uri) {
            // `UriPermission` exposes no persisted-flags getter (verified against
            // android.jar: only getUri/isReadPermission/isWritePermission/
            // getPersistedTime exist), so rebuild the mask from its two predicates.
            var persistable = 0
            if (permission.isReadPermission) persistable = persistable or Intent.FLAG_GRANT_READ_URI_PERMISSION
            if (permission.isWritePermission) persistable = persistable or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            context.contentResolver.releasePersistableUriPermission(uri, persistable)
          }
        }
        promise.resolve(true)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    // ------------------------------------------------------------------------------------
    // T0 deterministic skills (D3, src/agent/skills.ts): zero-permission Intents.
    // Every action ENDS at a system UI (calendar editor / sms composer / viewer);
    // the app never completes the effect on its own — the user does.
    // ------------------------------------------------------------------------------------

    /** ACTION_INSERT calendar draft — no permission, user saves. */
    AsyncFunction("openCalendarDraft") { title: String, beginMs: Double?, endMs: Double?, note: String?, promise: Promise ->
      try {
        val activity = appContext.currentActivity
          ?: throw IllegalArgumentException("return to the app first")
        val intent = android.content.Intent(android.content.Intent.ACTION_INSERT)
          .setData(android.provider.CalendarContract.Events.CONTENT_URI)
          .putExtra(android.provider.CalendarContract.Events.TITLE, title)
        if (beginMs != null) {
          intent.putExtra(android.provider.CalendarContract.EXTRA_EVENT_BEGIN_TIME, beginMs.toLong())
        }
        if (endMs != null) {
          intent.putExtra(android.provider.CalendarContract.EXTRA_EVENT_END_TIME, endMs.toLong())
        }
        if (note != null) intent.putExtra(android.provider.CalendarContract.Events.DESCRIPTION, note)
        intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        activity.startActivity(intent)
        promise.resolve(true)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** ACTION_SENDTO smsto: draft — no permission, user sends. */
    AsyncFunction("openSmsDraft") { phoneNumber: String, body: String, promise: Promise ->
      try {
        val activity = appContext.currentActivity
          ?: throw IllegalArgumentException("return to the app first")
        val intent = android.content.Intent(android.content.Intent.ACTION_SENDTO)
          .setData(android.net.Uri.parse("smsto:" + phoneNumber))
          .putExtra("sms_body", body)
        intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        activity.startActivity(intent)
        promise.resolve(true)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Deep link / web open — leaves the app; T0 confirm gate applies. */
    AsyncFunction("openDeepLink") { url: String, promise: Promise ->
      try {
        val activity = appContext.currentActivity
          ?: throw IllegalArgumentException("return to the app first")
        val intent = android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url))
        intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        activity.startActivity(intent)
        promise.resolve(true)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }
  }

  // ------------------------------------------------------------------------------------
  // Device tool-kernel helpers (used by the AsyncFunctions inside `definition()`).
  // Declared as private members because a visibility modifier is not allowed on a
  // local function, and members are not rebuilt on every `definition()` call.
  // ------------------------------------------------------------------------------------

  /** Canonical app-owned root every fs.* call must stay inside. */
  private fun deviceFsRoot(): String {
    val context = appContext.reactContext ?: appContext.applicationContext
    val dir = context.getExternalFilesDir(null) ?: context.filesDir
    return dir.absolutePath
  }

  private fun requirePlatformTransport(): PlatformApiTransport =
    platformTransport ?: throw PlatformApiException(PlatformApiException.INVALID_REQUEST, "platform transport not configured")

  private fun scopeFromJsonMap(map: Map<String, Any?>?): PlatformNotificationActionPolicy.Scope? =
    if (map == null) null else PlatformNotificationInbox.scopeFromJson(JSONObject(map))

  private fun fenceFromJsonMap(map: Map<String, Any?>?): PlatformNotificationActionPolicy.Fence? =
    if (map == null) null else PlatformNotificationInbox.fenceFromJson(JSONObject(map))

  private fun requireScope(map: Map<String, Any?>): PlatformNotificationActionPolicy.Scope =
    scopeFromJsonMap(map) ?: throw IllegalArgumentException("invalid platform scope")

  private fun requireFence(map: Map<String, Any?>): PlatformNotificationActionPolicy.Fence =
    fenceFromJsonMap(map) ?: throw IllegalArgumentException("invalid platform fence")

  /** True when one Android runtime permission is currently granted to this app. */
  private fun hasPermission(name: String): Boolean {
    val context = appContext.reactContext ?: appContext.applicationContext
    return context.checkSelfPermission(name) == android.content.pm.PackageManager.PERMISSION_GRANTED
  }
}

private fun DeviceIdentity.toNativeMap(): Map<String, Any?> = mapOf(
  "deviceId" to deviceId,
  "publicKeyB64url" to publicKeyB64url,
  "storageMode" to storageMode
)

private fun PlatformGeneration.toNativeMap(): Map<String, Any?> = mapOf(
  "bootId" to bootId,
  "connectionGeneration" to connectionGeneration,
  "taskGeneration" to taskGeneration
)

private fun PlatformNotificationActionPolicy.Scope.toNativeMap(): Map<String, Any?> = mapOf(
  "accountId" to accountId,
  "hostId" to hostId,
  "registrationId" to registrationId,
  "bindingId" to bindingId
)

/**
 * Maps native failures to stable JS error codes while never leaking key material.
 * For `ERR_TLS_PIN_MISMATCH` the message is the observed SPKI pin so the JS adapter can raise
 * `TlsPinMismatchError(expected, actual)` as required by contracts/transport.ts.
 */
private fun Promise.rejectNative(error: Throwable) {
  when (error) {
    is DeviceControlException -> reject(error.code, error.message, null)
    is UpdateIntegrityException -> reject(error.code, error.message, error)
    is PinnedTransportException -> reject(
      error.code,
      error.actualSpkiB64 ?: error.message,
      error.cause
    )
    is IdentityNotInitializedException -> reject(
      "ERR_IDENTITY_NOT_INITIALIZED",
      error.message,
      null
    )
    is IdentityStorageException -> reject(
      "ERR_IDENTITY_STORAGE",
      error.message,
      error.cause
    )
    is PlatformApiException -> reject(
      error.code,
      error.message,
      error.cause
    )
    is PlatformSecureStoreException -> reject(
      error.code,
      error.message,
      error.cause
    )
    is IllegalArgumentException -> reject(
      "ERR_INVALID_ARGUMENT",
      error.message,
      null
    )
    else -> reject(
      "ERR_NATIVE",
      error.message ?: error.javaClass.simpleName,
      error
    )
  }
}
