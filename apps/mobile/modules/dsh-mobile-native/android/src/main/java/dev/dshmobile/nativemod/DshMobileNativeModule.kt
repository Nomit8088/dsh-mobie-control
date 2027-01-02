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
import expo.modules.kotlin.modules.ModuleDefinitionBuilder
import java.io.File
import java.util.concurrent.CompletableFuture
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import org.json.JSONObject

class DshMobileNativeModule : Module() {
  private val interaction = CetusInteraction()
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
  private val irohWorkers = java.util.concurrent.Executors.newFixedThreadPool(4) { task ->
    Thread(task, "cetus-native-iroh").apply { isDaemon = true }
  }
  private val accessLock = Any()
  private val access = AccessOwner { platformSecureStore }
  private var alertRequest = 0L
  private val personal = lazy { PersonalTransport(appContext.applicationContext) { if (access.live()) sendEvent("onPersonalSocketEvent", it) } }
  private val managedNetwork = lazy { CetusTailnet.get(appContext.applicationContext).also { it.addRetirementListener(tailnetRetirement) } }
  private val iroh by lazy {
    CetusIroh.get(appContext.applicationContext).also { node ->
      node.addEventListener { event -> if (access.managed()) sendEvent("onIrohEvent", event) }
    }
  }
  private val tailnet: CetusTailnet get() {
    check(access.managed())
    return managedNetwork.value
  }
  private val pinnedClients by lazy { PinnedClientCache(managedNetwork.value::route) }
  private val devPreviewProxy by lazy { DevPreviewLocalProxy(pinnedClients) }
  private val botComputerProxy by lazy { BotComputerLocalProxy(pinnedClients) }
  private val tailnetRetirement: () -> Unit = {
    devPreviewProxy.stopAll()
    botComputerProxy.stopAll()
    transport.retireTailnet()
  }
  private val transport: PinnedTransport by lazy {
    val runtime = controlRuntime()
    PinnedTransport(pinnedClients, runtime::stopRemote) { event ->
      if (event["event"] == "close" || event["event"] == "error")
        (event["socketId"] as? Number)?.toInt()?.let(runtime::stopRemote)
      if (access.managed()) sendEvent("onSocketEvent", event)
    }
  }

  // Platform (phase C, items 16-18): an independent, system-CA HTTPS client + public WSS client
  // plus the encrypted platform credential store. Configured once at bootstrap from JS.
  private val platformHandlers by lazy {
    NativePlatformHandlers(
      applicationContext = appContext.applicationContext,
      networkWorkers = networkWorkers,
      notificationsProvider = ::notifications,
      onGenerationFenceChanged = { closeAll ->
        if (managedNetwork.isInitialized()) {
          if (closeAll) botComputerProxy.stopAll() else botComputerProxy.enforceGeneration()
        }
      },
    ) { event ->
      if (access.managed()) sendEvent("onPublicWssEvent", event)
    }
  }
  private val deviceFsHandlers by lazy {
    NativeDeviceFsHandlers(
      contextProvider = { appContext.reactContext ?: appContext.applicationContext },
      activityProvider = { appContext.currentActivity },
      safFilesProvider = ::safFiles,
      mediaStateProvider = ::deviceMediaState,
      hasPermission = ::hasPermission,
      fsRootProvider = ::deviceFsRoot,
    )
  }
  private val platformSecureStore by lazy { PlatformSecureStore.get(appContext.applicationContext) }

  private val documentPicker by lazy { DeviceDocumentPicker(appContext.applicationContext) }
  private val personalPicker = PersonalExportPicker()
  private val diagnosticExporter by lazy { DiagnosticExporter(appContext.applicationContext) }
  private val networkStatus by lazy {
    CetusNetworkStatus(appContext.applicationContext) { sendEvent("onDefaultNetworkChanged", emptyMap<String, Boolean>()) }
  }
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

  private fun startBackgroundTimers(scopeJson: String?, fenceJson: String?, eventsLoginKey: String?) {
    val context = appContext.reactContext as? ReactContext ?: throw IllegalStateException("React runtime is unavailable")
    check(context.hasActiveReactInstance()) { "React runtime is unavailable" }
    val args = Arguments.createMap().apply {
      putString("platformMarker", "CONFIGURED")
      if (scopeJson != null && fenceJson != null) {
        putBoolean("platformBindingFresh", true)
        putString("platformScopeJson", scopeJson)
        putString("platformFenceJson", fenceJson)
        if (eventsLoginKey != null) {
          putString("mode", "both")
          putBoolean("eventsLoginFresh", true)
          putString("eventsLoginKey", eventsLoginKey)
        }
      } else if (eventsLoginKey != null) {
        putString("mode", "events")
        putBoolean("eventsLoginFresh", true)
        putString("eventsLoginKey", eventsLoginKey)
      } else {
        throw IllegalStateException("Missing background authorization proof")
      }
    }
    backgroundTaskId = HeadlessJsTaskContext.getInstance(context).startTask(
      HeadlessJsTaskConfig("CetusBackgroundConnection", args, 0, true))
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
  }

  override fun definition() = ModuleDefinition {
    Name("DshMobileNative")

    Events("onSocketEvent", "onPublicWssEvent", "onPersonalSocketEvent", "onIrohEvent", "onUpdateDownloadEvent", "onNotificationAction", "onSpeechEvent", "onBackgroundState", "onDefaultNetworkChanged")
    registerPersonalFunctions()
    Function("getDefaultNetworkStatus") { networkStatus.facts() }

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
    AsyncFunction("shareOutcome") { token: String, name: String, mime: String, tapExpiresAt: Double ->
      val activity = appContext.currentActivity ?: error("no foreground activity")
      val keyguard = activity.getSystemService(android.app.KeyguardManager::class.java)
      val now = System.currentTimeMillis().toDouble()
      require(pluginEffectsForeground && !activity.isFinishing && !activity.isDestroyed && keyguard?.isDeviceLocked == false &&
        tapExpiresAt.isFinite() && tapExpiresAt >= now && tapExpiresAt <= now + 3000 && activity.window.decorView.isShown)
      OutcomeShare.open(activity, token, name, mime)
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
        check(access.managed())
        val enabled = state["enabled"] as? Boolean ?: throw IllegalArgumentException("enabled is required")
        CetusBackgroundService.sync(
          appContext.applicationContext,
          backgroundClient,
          enabled,
          CetusBackgroundPolicy.summary(state),
          state["platformScopeJson"] as? String,
          state["platformFenceJson"] as? String,
          state["loginKey"] as? String,
          backgroundActionIsForeground() || state["appForeground"] == true,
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
    AsyncFunction("diagnosticsPrepare") { diagnosticExporter.prepare() }
    AsyncFunction("diagnosticsGetSystemFacts") { diagnosticExporter.getSystemFacts() + networkStatus.facts() }
    AsyncFunction("diagnosticsExport") { json: String, promise: Promise ->
      diagnosticExporter.export(appContext.currentActivity, json, promise)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("showNotification") { value: Map<String, Any?>, promise: Promise ->
      try { check(access.managed()); notifications().show(value); promise.resolve(null) }
      catch (error: Throwable) { promise.reject("ERR_NOTIFICATION_SHOW", error.message, error) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("showEventNotification") { value: Map<String, Any?>, promise: Promise ->
      try { check(access.managed()); promise.resolve(notifications().showEventNotification(value)) }
      catch (error: Throwable) { promise.reject("ERR_NOTIFICATION_SHOW", error.message, error) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("cancelEventNotification") { value: Map<String, Any?> ->
      notifications().cancelEventNotification(value)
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

    AsyncFunction("setScreenOrientation") { mode: String ->
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      val orientation = when (mode) {
        "landscape" -> android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        "portrait" -> android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        "unspecified" -> android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        else -> throw IllegalArgumentException("unsupported screen orientation: $mode")
      }
      activity.requestedOrientation = orientation
      true
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("bindKeyboardMotion") { tag: Int, enabled: Boolean ->
      KeyboardMotion.bind(appContext.reactContext as? ReactContext, tag, enabled)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("performHaptic") { kind: String ->
      interaction.feedback(appContext.currentActivity, kind)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("setBackPreview") { enabled: Boolean ->
      interaction.preview(if (enabled) appContext.currentActivity else null)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("getSystemBarInsets") {
      val activity = appContext.currentActivity
      (activity?.let { CetusSystemBars.readInsets(it) } ?: ScreenInsets()).toMap()
    }.runOnQueue(Queues.MAIN)

    registerDevPreviewFunctions()
    registerBotComputerStreamFunctions()

    OnCreate {
      // A lazily created module may miss the Activity's earlier resume event.
      speechRecognizer.setForeground((appContext.reactContext as? com.facebook.react.bridge.ReactContext)?.lifecycleState == com.facebook.react.common.LifecycleState.RESUMED)
      networkStatus.start()
      notifications().addListener(notificationListener)
      updater.addListener(updateListenerOwner) { snapshot ->
        sendEvent("onUpdateDownloadEvent", snapshot)
      }
    }

    OnDestroy {
      android.os.Handler(android.os.Looper.getMainLooper()).post { interaction.preview(null) }
      pluginEffectsForeground = false
      speechRecognizer.destroy()
      networkStatus.stop()
      notifications().removeListener(notificationListener)
      CetusBackgroundService.detach(appContext.applicationContext, backgroundClient)
      controlRuntime().stopAll()
      documentPicker.cancel()
      personalPicker.cancel()
      diagnosticExporter.destroy()
      cancelPendingAccountLogin()
      updater.removeListener(updateListenerOwner)
      // Download service and its own pinned client survive JS/module recreation.
      if (personal.isInitialized()) personal.value.dispose()
      if (managedNetwork.isInitialized()) {
        managedNetwork.value.removeRetirementListener(tailnetRetirement)
        devPreviewProxy.dispose()
        botComputerProxy.dispose()
        transport.dispose()
      }
      platformHandlers.dispose()
      networkWorkers.shutdownNow()
      DeviceControlRuntime.release(controlRuntime())
    }

    /**
     * SAF tree picker result. Any other request code is ignored so unrelated component
     * results keep flowing to their own handlers.
     */
    OnActivityResult { _, payload ->
      personalPicker.result(payload.requestCode, payload.resultCode, payload.data)
      documentPicker.result(payload.requestCode, payload.resultCode, payload.data)
      diagnosticExporter.onActivityResult(payload.requestCode, payload.resultCode, payload.data)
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
    AsyncFunction("tailnetProbePath") { socketId: Int, promise: Promise ->
      networkWorkers.execute {
        promise.resolve(runCatching { transport.probeTailnetPath(socketId, tailnet::probePath) }.getOrNull())
      }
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

    // Native iroh QUIC P2P + domestic relay transport (`cetus/mobile/v4`).
    // Runs on dedicated `irohWorkers` so QUIC connect attempts can never starve HTTPS/recovery on `networkWorkers`.
    AsyncFunction("irohStart") { relayUrl: String?, promise: Promise ->
      irohWorkers.execute {
        try { promise.resolve(iroh.start(relayUrl)) }
        catch (error: Throwable) {
          android.util.Log.w("CetusIroh", "irohStart failed: ${error.message}")
          promise.reject("ERR_IROH_START", error.message ?: "iroh start failed", error)
        }
      }
    }
    Function("irohEndpointId") { iroh.currentEndpointId() }
    AsyncFunction("irohConnect") { remoteEndpointId: String, alpn: String, relayUrl: String?, directAddrs: List<String>?, promise: Promise ->
      irohWorkers.execute {
        try { promise.resolve(iroh.connect(remoteEndpointId, alpn, relayUrl, directAddrs)) }
        catch (error: Throwable) {
          android.util.Log.w("CetusIroh", "irohConnect failed: ${error.message}")
          promise.reject("ERR_IROH_CONNECT", error.message ?: "iroh connect failed", error)
        }
      }
    }
    AsyncFunction("irohSendText") { connId: Double, text: String, promise: Promise ->
      irohWorkers.execute {
        try { iroh.sendText(connId.toLong(), text); promise.resolve(null) }
        catch (error: Throwable) { promise.reject("ERR_IROH_SEND", error.message ?: "iroh send failed", error) }
      }
    }
    AsyncFunction("irohCloseConnection") { connId: Double, code: Int, reason: String, promise: Promise ->
      irohWorkers.execute {
        runCatching { iroh.closeConnection(connId.toLong(), code, reason) }
        promise.resolve(null)
      }
    }
    AsyncFunction("irohProbePath") { connId: Double, promise: Promise ->
      irohWorkers.execute {
        promise.resolve(runCatching { iroh.probePath(connId.toLong()) }.getOrDefault(mapOf("path" to "unknown")))
      }
    }
    AsyncFunction("irohNetworkChanged") { promise: Promise ->
      irohWorkers.execute {
        runCatching { iroh.networkChanged() }
        promise.resolve(null)
      }
    }
    AsyncFunction("irohStop") { promise: Promise ->
      irohWorkers.execute {
        runCatching { iroh.stop() }
        promise.resolve(null)
      }
    }

    AsyncFunction("openSocket") { url: String, expectedSpkiB64: String, socketId: Int, promise: Promise ->
      val path = runCatching { java.net.URI(url).rawPath }.getOrNull()
      if (path != "/mobile/v3" && path != "/bot/v1") {
        promise.reject("ERR_INVALID_ARGUMENT", "Invalid managed socket path", null)
        return@AsyncFunction
      }
      val operationIsCurrent = tailnet.operationFence(url)
      val isBotPath = path == "/bot/v1"
      networkWorkers.execute {
        try {
          if (!isBotPath) controlRuntime().setRemoteSocket(socketId)
          transport.openSocket(url, expectedSpkiB64, socketId, operationIsCurrent)
          promise.resolve(null)
        } catch (error: Throwable) {
          if (!isBotPath) controlRuntime().stopRemote(socketId)
          promise.rejectNative(error)
        }
      }
    }

    AsyncFunction("sendSocket") { socketId: Int, text: String, promise: Promise ->
      try {
        check(access.managed())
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

    registerPlatformTransportAndNotificationFunctions()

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

    AsyncFunction("inspectInstall") { retirementKey: String ->
      InstallInspection.snapshot(retirementKey, {
        check(appContext.applicationContext.getSystemService(android.os.UserManager::class.java).isUserUnlocked)
        identityStore.getIdentity()
      }, { platformSecureStore.inspect(it) }) {
        val context = appContext.applicationContext
        val marker = PlatformNotificationInbox.get(context).profileMarker()
        check(marker == PlatformNotificationInbox.ProfileMarker.CONFIGURED || marker == PlatformNotificationInbox.ProfileMarker.UNCONFIGURED)
        marker == PlatformNotificationInbox.ProfileMarker.CONFIGURED ||
          File(context.noBackupFilesDir, "cetus-tailnet").exists() ||
          listOf("cetus-tailnet-mode.json", "cetus-background-service-v1.json").any {
            readInspectionFile(File(context.noBackupFilesDir, it)) != null
          }
      }
    }

    AsyncFunction("compareAndSetActive") { expected: String?, next: String ->
      synchronized(accessLock) {
        try { access.commit(expected, next) }
        finally { if (!access.live() && personal.isInitialized()) personal.value.retire() }
      }
    }

    AsyncFunction("retireAccess") { raw: String ->
      synchronized(accessLock) { access.retire(raw, ::stopAccess) }
    }

    AsyncFunction("readPlatformPreset") {
      val assets = appContext.applicationContext.assets
      val name = "cetus-platform.json"
      if (name !in checkNotNull(assets.list(""))) null else assets.open(name).use(::readPresetText)
    }

    AsyncFunction("probePlatformTrust") { origin: String, promise: Promise ->
      check(access.canPair())
      networkWorkers.execute {
        try {
          val probe = PlatformApiTransport(origin, "trust-probe")
          try {
            val response = probe.request(PlatformTransportPolicy.TRUST_KEYS_PATH, "GET")
            check(response.status == 200 && access.canPair())
            promise.resolve(response.body)
          } finally { probe.dispose() }
        } catch (_: Exception) {
          promise.reject("ERR_PLATFORM_TRUST", "Platform trust probe failed", null)
        }
      }
    }

    AsyncFunction("ensureIdentity") { promise: Promise ->
      try {
        check(access.managed())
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
        check(access.managed())
        identityStore.deleteIdentity()
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("signText") { context: String, promise: Promise ->
      try {
        check(access.managed())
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
        val origin = platformHandlers.requireTransport().origin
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
        val origin = platformHandlers.requireTransport().origin.origin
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
        promise.resolve(updater.getState(platformHandlers.requireTransport().origin.origin))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Explicit JS action only; rereads and hashes the cached APK before opening Android UI. */
    AsyncFunction("installUpdateApk") { path: String, promise: Promise ->
      try {
        val activity = appContext.currentActivity
          ?: throw PinnedTransportException("ERR_UPDATE_FOREGROUND_REQUIRED", "return to the app before installing")
        updater.install(path, platformHandlers.requireTransport().origin.origin, activity) { error ->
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
      deviceFsHandlers.list(root, max, promise)
    }

    /** Window read: at most `maxBytes` raw bytes, returned as standard base64. */
    AsyncFunction("deviceFsRead") { path: String, offset: Double, maxBytes: Double, promise: Promise ->
      deviceFsHandlers.read(path, offset, maxBytes, promise)
    }

    /** Most recent media items (MediaStore), photos **and** video clips. Metadata only — never bytes. */
    AsyncFunction("deviceMediaRecent") { limit: Double, days: Double?, promise: Promise ->
      deviceFsHandlers.mediaRecent(limit, days, promise)
    }

    /** Upcoming calendar events (CalendarContract.Instances). */
    AsyncFunction("deviceCalendarUpcoming") { days: Double, max: Double, promise: Promise ->
      deviceFsHandlers.calendarUpcoming(days, max, promise)
    }

    /** Write bytes (standard base64) into one app-dir file. D2 write path for path-backed roots. */
    AsyncFunction("deviceFsWrite") { path: String, dataBase64: String, append: Boolean, promise: Promise ->
      deviceFsHandlers.write(path, dataBase64, append, promise)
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
      deviceFsHandlers.openCalendarDraft(title, beginMs, endMs, note, promise)
    }

    /** ACTION_SENDTO smsto: draft — no permission, user sends. */
    AsyncFunction("openSmsDraft") { phoneNumber: String, body: String, promise: Promise ->
      deviceFsHandlers.openSmsDraft(phoneNumber, body, promise)
    }

    /** Deep link / web open — leaves the app; T0 confirm gate applies. */
    AsyncFunction("openDeepLink") { url: String, promise: Promise ->
      deviceFsHandlers.openDeepLink(url, promise)
    }
  }

  // ------------------------------------------------------------------------------------
  // Device tool-kernel helpers (used by the AsyncFunctions inside `definition()`).
  // Declared as private members because a visibility modifier is not allowed on a
  // local function, and members are not rebuilt on every `definition()` call.
  // ------------------------------------------------------------------------------------

  private fun ModuleDefinitionBuilder.registerDevPreviewFunctions() {
    AsyncFunction("devPreviewStart") {
      targetOrigin: String,
      expectedSpkiB64: String,
      previewId: String,
      previewToken: String,
      initialPath: String,
      promise: Promise ->
      val operationIsCurrent = tailnet.operationFence(targetOrigin)
      networkWorkers.execute {
        try {
          promise.resolve(
            devPreviewProxy.start(
              targetOrigin = targetOrigin,
              expectedSpkiB64 = expectedSpkiB64,
              previewId = previewId,
              previewToken = previewToken,
              initialPath = initialPath,
              operationIsCurrent = operationIsCurrent,
            ),
          )
        } catch (error: Throwable) {
          promise.rejectNative(error)
        }
      }
    }

    AsyncFunction("devPreviewStop") { localSessionId: String ->
      devPreviewProxy.stop(localSessionId)
    }

    AsyncFunction("devPreviewStopAll") {
      devPreviewProxy.stopAll()
      true
    }

    AsyncFunction("captureDevPreviewScreenshot") { promise: Promise ->
      try {
        val activity = appContext.currentActivity
          ?: throw IllegalStateException("请先返回前台再截屏")
        DevPreviewScreenshot.capture(activity, appContext.applicationContext.cacheDir, networkWorkers) { result, error ->
          if (error != null) promise.rejectNative(error) else promise.resolve(result)
        }
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }.runOnQueue(Queues.MAIN)
  }

  private fun ModuleDefinitionBuilder.registerBotComputerStreamFunctions() {
    AsyncFunction("botComputerStreamStart") {
      tailnetUrl: String,
      expectedSpkiB64: String,
      sessionId: String,
      ticket: String,
      generation: Map<String, Any?>?,
      viewerHtml: String?,
      promise: Promise ->
      handleBotComputerStreamStart(tailnetUrl, expectedSpkiB64, sessionId, ticket, generation, viewerHtml, promise)
    }

    AsyncFunction("botComputerSnapshotStart") {
      tailnetUrl: String,
      expectedSpkiB64: String,
      sessionId: String,
      ticket: String,
      generation: Map<String, Any?>?,
      promise: Promise ->
      handleBotComputerSnapshotStart(tailnetUrl, expectedSpkiB64, sessionId, ticket, generation, promise)
    }

    AsyncFunction("botComputerSnapshotPoll") { localSessionId: String, afterSeq: Double ->
      botComputerProxy.pollSnapshot(localSessionId, afterSeq.toLong())
    }

    AsyncFunction("botComputerStreamStop") { localSessionId: String ->
      botComputerProxy.stop(localSessionId)
    }

    AsyncFunction("botComputerStreamStopAll") {
      botComputerProxy.stopAll()
      true
    }
  }

  private fun buildBotComputerOperationFence(
    tailnetUrl: String,
    generation: Map<String, Any?>?,
  ): () -> Boolean {
    val capturedGate = platformHandlers.generationGateOrNull()
    val capturedGeneration = if (capturedGate != null) {
      if (generation != null) {
        val bootId = generation["bootId"] as? String
          ?: throw BotComputerStreamException(BotComputerStreamException.INVALID_ARGUMENT, "bootId required")
        val connGen = (generation["connectionGeneration"] as? Number)?.toLong()
          ?: throw BotComputerStreamException(BotComputerStreamException.INVALID_ARGUMENT, "connectionGeneration required")
        val taskGen = (generation["taskGeneration"] as? Number)?.toLong()
          ?: throw BotComputerStreamException(BotComputerStreamException.INVALID_ARGUMENT, "taskGeneration required")
        val parsedGen = PlatformGeneration.create(bootId, connGen, taskGen)
        if (!capturedGate.accepts(parsedGen)) {
          throw BotComputerStreamException(BotComputerStreamException.STALE_GENERATION, "会话代次已更新，请重新连接")
        }
        parsedGen
      } else {
        capturedGate.current()
      }
    } else {
      null
    }
    val tailnetFence = tailnet.operationFence(tailnetUrl)
    return {
      tailnetFence() && (
        capturedGate == null ||
          (platformHandlers.generationGateOrNull() === capturedGate &&
            capturedGeneration != null &&
            capturedGate.accepts(capturedGeneration))
        )
    }
  }

  private fun handleBotComputerStreamStart(
    tailnetUrl: String,
    expectedSpkiB64: String,
    sessionId: String,
    ticket: String,
    generation: Map<String, Any?>?,
    viewerHtml: String?,
    promise: Promise,
  ) {
    try {
      val operationIsCurrent = buildBotComputerOperationFence(tailnetUrl, generation)
      networkWorkers.execute {
        try {
          promise.resolve(
            botComputerProxy.start(
              tailnetUrl = tailnetUrl,
              expectedSpkiB64 = expectedSpkiB64,
              sessionId = sessionId,
              ticket = ticket,
              viewerHtml = viewerHtml,
              operationIsCurrent = operationIsCurrent,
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

  private fun handleBotComputerSnapshotStart(
    tailnetUrl: String,
    expectedSpkiB64: String,
    sessionId: String,
    ticket: String,
    generation: Map<String, Any?>?,
    promise: Promise,
  ) {
    try {
      val operationIsCurrent = buildBotComputerOperationFence(tailnetUrl, generation)
      networkWorkers.execute {
        try {
          promise.resolve(
            botComputerProxy.startSnapshot(
              tailnetUrl = tailnetUrl,
              expectedSpkiB64 = expectedSpkiB64,
              sessionId = sessionId,
              ticket = ticket,
              operationIsCurrent = operationIsCurrent,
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

  private fun stopAccess(from: String?) {
    personalPicker.cancel()
    if (personal.isInitialized()) personal.value.retire()
    val context = appContext.applicationContext
    if (from == "managed") {
      platformHandlers.dispose()
      DeviceControlRuntime.existing()?.stopAll()
      CetusTailnet.existing()?.pauseForAccessSwitch()
    }
    val stopped = CompletableFuture<Unit>()
    val release = Runnable {
      try {
        PersonalAlerts.stopForSwitch()
        if (from == "managed") {
          CetusBackgroundService.pauseForAccessSwitch(context)
          stopBackgroundTimers()
        }
        stopped.complete(Unit)
      } catch (error: Exception) { stopped.completeExceptionally(error) }
    }
    val main = android.os.Looper.getMainLooper()
    if (android.os.Looper.myLooper() == main) release.run() else check(android.os.Handler(main).post(release))
    stopped.get(10, java.util.concurrent.TimeUnit.SECONDS)
    if (from == "managed") {
      check(notifications().setPlatformLogin(null))
      CetusPushNotifications.get(context).pauseForAccessSwitch()
    }
  }

  private fun ModuleDefinitionBuilder.registerPersonalFunctions() {
    fun Promise.runPersonal(block: PersonalTransport.() -> Any?) {
      try {
        val result = synchronized(accessLock) {
          check(access.live())
          personal.value.block()
        }
        resolve(if (result === Unit) null else result)
      } catch (failure: PersonalTransportFailure) {
        reject(failure.code, "Personal connection unavailable", null)
      } catch (_: Exception) {
        // Never forward an input-bearing JSON, network or Keystore exception to JS logs.
        reject("ERR_PERSONAL_ACCESS", "Personal access unavailable", null)
      }
    }
    AsyncFunction("createPersonalIdentity") { kind: String, targetId: String, signKey: String, pin: String, promise: Promise ->
      promise.runPersonal {
        check(access.canPair() && platformHandlers.generationGateOrNull() == null)
        profiles.create(PersonalTarget(kind, targetId, signKey, pin))
      }
    }
    AsyncFunction("getPersonalIdentity") { ref: String, promise: Promise -> promise.runPersonal { profiles.get(ref) } }
    AsyncFunction("signPersonalText") { ref: String, text: String, promise: Promise -> promise.runPersonal { sign(ref, text) } }
    AsyncFunction("deletePersonalIdentity") { ref: String, promise: Promise ->
      promise.runPersonal { check(access.canPair() || access.owns(ref)); delete(ref) }
    }
    AsyncFunction("listPersonalBindings") { promise: Promise -> promise.runPersonal { profiles.list() } }
    AsyncFunction("getPersonalBinding") { ref: String, promise: Promise -> promise.runPersonal { profiles.binding(ref) } }
    AsyncFunction("savePersonalBinding") { ref: String, json: String, promise: Promise ->
      promise.runPersonal { check(access.canPair() || access.owns(ref)); save(ref, json) }
    }
    AsyncFunction("personalStorageGet") { ref: String, key: String, promise: Promise ->
      promise.runPersonal { check(access.owns(ref)); profiles.getItem(ref, key) }
    }
    AsyncFunction("personalStorageSet") { ref: String, key: String, value: String, promise: Promise ->
      promise.runPersonal { check(access.owns(ref)); profiles.setItem(ref, key, value) }
    }
    AsyncFunction("personalStorageDelete") { ref: String, key: String, promise: Promise ->
      promise.runPersonal { check(access.owns(ref)); profiles.setItem(ref, key, null) }
    }
    fun Promise.prepareRoute(select: PersonalProfiles.() -> PersonalRoute) {
      runPersonal {
        check(platformHandlers.generationGateOrNull() == null)
        prepare(profiles.select(), access)
      }
    }
    AsyncFunction("preparePersonalRoute") { ref: String, endpoint: String?, promise: Promise ->
      promise.prepareRoute { route(ref, endpoint) }
    }
    AsyncFunction("savePersonalRoute") { ref: String, text: String, proof: String, routeId: String, promise: Promise ->
      promise.runPersonal { saveRoute(ref, text, proof, routeId) }
    }
    AsyncFunction("getPersonalRoute") { ref: String, promise: Promise -> promise.runPersonal { profiles.getRoute(ref) } }
    AsyncFunction("preparePersonalVpnRoute") { ref: String, routeId: String, revision: Long, promise: Promise ->
      promise.prepareRoute { vpn(ref, routeId, revision) }
    }
    AsyncFunction("preparePersonalAddressChange") { ref: String, kind: String, targetId: String, signKey: String, pin: String, endpoint: String, promise: Promise ->
      promise.prepareRoute { proposeAddress(ref, PersonalTarget(kind, targetId, signKey, pin), endpoint) }
    }
    AsyncFunction("openPersonalSocket") { route: String, generation: Long, id: Int, promise: Promise ->
      promise.runPersonal { open(route, generation, id) }
    }
    AsyncFunction("sendPersonalSocket") { id: Int, generation: Long, text: String, promise: Promise ->
      promise.runPersonal { send(id, generation, text) }
    }
    AsyncFunction("confirmPersonalSocket") { id: Int, generation: Long, limit: Int, promise: Promise ->
      promise.runPersonal { confirm(id, generation, limit) }
    }
    AsyncFunction("closePersonalSocket") { id: Int, generation: Long ->
      if (personal.isInitialized()) personal.value.close(id, generation)
    }
    AsyncFunction("pickPersonalExportDirectory") { ref: String, connection: String, promise: Promise ->
      try {
        check(backgroundActionIsForeground() && access.canConnect("workbench:$ref"))
        val ticket = personal.value.exportTicket(ref, connection)
        personalPicker.launch(checkNotNull(appContext.currentActivity), promise) {
          access.canConnect("workbench:$ref") && personal.value.exportTicket(ref, connection) === ticket
        }
      } catch (_: Exception) { promise.resolve(null) }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("configurePersonalAlerts") { ref: String, connection: String, mode: String, promise: Promise ->
      try {
        val holder = personal.value.alerts(ref, connection)
        val ticket = ++alertRequest
        fun configure() {
          try {
            if (alertRequest != ticket || personal.value.alerts(ref, connection) !== holder) promise.resolve("unavailable")
            else holder.configure(mode) { promise.resolve(it) }
          } catch (_: Exception) { promise.resolve("unavailable") }
        }
        val permission = android.Manifest.permission.POST_NOTIFICATIONS
        if (mode == "off") configure()
        else if (!backgroundActionIsForeground()) promise.resolve("unavailable")
        else if (android.os.Build.VERSION.SDK_INT >= 33 && !hasPermission(permission)) {
          checkNotNull(appContext.permissions).askForPermissions({ _ ->
            if (hasPermission(permission)) configure()
            else promise.resolve("denied")
          }, permission)
        } else configure()
      } catch (_: Exception) { promise.resolve("unavailable") }
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("publishPersonalAlert") { ref: String, connection: String, digest: String, action: String ->
      personal.value.alerts(ref, connection).publish(digest, action, backgroundActionIsForeground())
    }.runOnQueue(Queues.MAIN)
  }

  private fun ModuleDefinitionBuilder.registerPlatformTransportAndNotificationFunctions() {
    // Platform transport + secure store (phase C, items 16-18; contracts/platform-transport.ts)
    AsyncFunction("platformTransportConfigure") { origin: String, bootId: String, promise: Promise ->
      synchronized(accessLock) {
        check(access.managed())
        if (personal.isInitialized()) personal.value.retire()
        CetusTailnet.existing()?.resumeAfterAccessSwitch()
        platformHandlers.transportConfigure(origin, bootId, promise)
      }
    }

    AsyncFunction("platformTransportGeneration") { promise: Promise ->
      platformHandlers.transportGeneration(promise)
    }

    AsyncFunction("platformTransportBumpConnection") { promise: Promise ->
      platformHandlers.transportBumpConnection(promise)
    }

    AsyncFunction("platformTransportBumpTask") { promise: Promise ->
      platformHandlers.transportBumpTask(promise)
    }

    AsyncFunction("platformTransportBumpAll") { promise: Promise ->
      platformHandlers.transportBumpAll(promise)
    }

    AsyncFunction("platformTransportSetGeneration") { generation: Map<String, Any?>, promise: Promise ->
      platformHandlers.transportSetGeneration(generation, promise)
    }

    AsyncFunction("platformTransportCancelAll") { promise: Promise ->
      platformHandlers.transportCancelAll(promise)
    }

    AsyncFunction("platformTransportCancel") { requestId: Int, promise: Promise ->
      platformHandlers.transportCancel(requestId, promise)
    }

    AsyncFunction("platformTransportDispose") { promise: Promise ->
      platformHandlers.transportDispose(promise)
    }

    AsyncFunction("platformRequest") { path: String, method: String, body: String?, credentialToken: String?, headers: Map<String, String>?, options: Map<String, Any?>, promise: Promise ->
      check(access.managed())
      platformHandlers.request(path, method, body, credentialToken, headers, options, promise)
    }

    AsyncFunction("publicWssOpen") { url: String, socketId: Int, generation: Map<String, Any?>, headers: Map<String, String>?, promise: Promise ->
      check(access.managed())
      platformHandlers.publicWssOpen(url, socketId, generation, headers, promise)
    }

    AsyncFunction("publicWssSend") { socketId: Int, text: String, promise: Promise ->
      check(access.managed())
      platformHandlers.publicWssSend(socketId, text, promise)
    }

    AsyncFunction("publicWssClose") { socketId: Int, code: Int, reason: String, promise: Promise ->
      platformHandlers.publicWssClose(socketId, code, reason, promise)
    }

    AsyncFunction("publicWssCloseAll") { promise: Promise ->
      platformHandlers.publicWssCloseAll(promise)
    }

    AsyncFunction("platformSecureGet") { key: String, promise: Promise ->
      try {
        check(access.managed() || (key == InstallInspection.ACCESS && access.canPair()))
        promise.resolve(platformSecureStore.get(key))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("commitDispatchLocks") { oldRaw: String?, oldGuard: String?, raw: String, digest: String, promise: Promise ->
      try {
        synchronized(accessLock) {
          check(access.managed())
          platformSecureStore.commitDispatchLocks(oldRaw, oldGuard, raw, digest)
        }
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformSecureSet") { key: String, value: String, promise: Promise ->
      try {
        synchronized(accessLock) {
          check(access.managed() || (key == InstallInspection.ACCESS && access.canPair()))
          platformSecureStore.set(key, value)
        }
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformSecureDelete") { key: String, promise: Promise ->
      try {
        synchronized(accessLock) {
          check(access.managed())
          platformSecureStore.delete(key)
        }
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("platformSecureKeys") { prefix: String, promise: Promise ->
      try {
        check(access.managed())
        promise.resolve(platformSecureStore.keys(prefix))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    // Platform notification scope lifecycle and inbox.
    Function<Boolean, String?>("platformNotificationsSetLogin") { loginKey ->
      access.managed() && platformHandlers.notificationsSetLogin(loginKey)
    }

    AsyncFunction("platformNotificationsBindScopeForLogin") { scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, loginKey: String, promise: Promise ->
      check(access.managed())
      platformHandlers.notificationsBindScopeForLogin(scopeJson, fenceJson, loginKey, promise)
    }

    AsyncFunction("platformNotificationsRebindScopeForLogin") { scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, loginKey: String, promise: Promise ->
      check(access.managed())
      platformHandlers.notificationsRebindScopeForLogin(scopeJson, fenceJson, loginKey, promise)
    }

    AsyncFunction("platformNotificationsCancel") { scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, id: String, promise: Promise ->
      platformHandlers.notificationsCancel(scopeJson, fenceJson, id, promise)
    }

    AsyncFunction("platformNotificationsBindScope") { scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, promise: Promise ->
      check(access.managed())
      platformHandlers.notificationsBindScope(scopeJson, fenceJson, promise)
    }

    AsyncFunction("platformNotificationsUnbindScope") { scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, promise: Promise ->
      platformHandlers.notificationsUnbindScope(scopeJson, fenceJson, promise)
    }

    AsyncFunction("platformNotificationsRetireSession") { scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, sessionId: String, promise: Promise ->
      platformHandlers.notificationsRetireSession(scopeJson, fenceJson, sessionId, promise)
    }

    AsyncFunction("platformNotificationsClearScope") { promise: Promise ->
      platformHandlers.notificationsClearScope(promise)
    }

    AsyncFunction("platformNotificationsActiveScope") { promise: Promise ->
      platformHandlers.notificationsActiveScope(promise)
    }

    AsyncFunction("platformNotificationsRetireScope") { scopeJson: Map<String, Any?>, categories: List<String>, promise: Promise ->
      platformHandlers.notificationsRetireScope(scopeJson, categories, promise)
    }

    AsyncFunction("platformNotificationsHeadlessDecision") { origin: String, scopeJson: Map<String, Any?>?, fenceJson: Map<String, Any?>?, bootId: String, credentialsAvailable: Boolean, deviceLocked: Boolean, actionRequiresUserPresence: Boolean, promise: Promise ->
      platformHandlers.notificationsHeadlessDecision(origin, scopeJson, fenceJson, bootId, credentialsAvailable, deviceLocked, actionRequiresUserPresence, promise)
    }

    AsyncFunction("platformNotificationsInbox") { scopeJson: Map<String, Any?>, promise: Promise ->
      platformHandlers.notificationsInbox(scopeJson, promise)
    }

    AsyncFunction("platformNotificationsRecord") { scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, recordJson: Map<String, Any?>, promise: Promise ->
      platformHandlers.notificationsRecord(scopeJson, fenceJson, recordJson, promise)
    }

    AsyncFunction("platformNotificationsMarkRetired") { scopeJson: Map<String, Any?>, categories: List<String>, promise: Promise ->
      platformHandlers.notificationsMarkRetired(scopeJson, categories, promise)
    }

    AsyncFunction("platformNotificationsClearRecords") { scopeJson: Map<String, Any?>, promise: Promise ->
      platformHandlers.notificationsClearRecords(scopeJson, promise)
    }
  }

  /** Canonical app-owned root every fs.* call must stay inside. */
  private fun deviceFsRoot(): String {
    val context = appContext.reactContext ?: appContext.applicationContext
    val dir = context.getExternalFilesDir(null) ?: context.filesDir
    return dir.absolutePath
  }

  /** True when one Android runtime permission is currently granted to this app. */
  private fun hasPermission(name: String): Boolean {
    val context = appContext.reactContext ?: appContext.applicationContext
    return context.checkSelfPermission(name) == android.content.pm.PackageManager.PERMISSION_GRANTED
  }
}

internal fun PlatformGeneration.toNativeMap(): Map<String, Any?> = mapOf(
  "bootId" to bootId,
  "connectionGeneration" to connectionGeneration,
  "taskGeneration" to taskGeneration
)

internal fun PlatformNotificationActionPolicy.Scope.toNativeMap(): Map<String, Any?> = mapOf(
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
internal fun Promise.rejectNative(error: Throwable) {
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
    is PublicWssException -> reject(
      error.code,
      error.message,
      error.cause
    )
    is BotComputerStreamException -> reject(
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
