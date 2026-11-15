package dev.dshmobile.nativemod

import android.Manifest
import android.app.Activity
import android.app.Application
import android.app.KeyguardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/** User-initiated system dictation only. No audio file, background service or remote tool API. */
class CetusSpeechRecognizer(context: Context, private val emit: (Map<String, Any?>) -> Unit) {
  private val context = context.applicationContext
  private val application = this.context as Application
  private val handler = Handler(Looper.getMainLooper())
  private val permissionGate = SpeechPermissionGate { id ->
    permissionActivity = null
    emit(mapOf("requestId" to id, "kind" to "cancelled"))
  }
  private var permissionActivity: Activity? = null
  private var current: Run? = null
  @Volatile private var foreground = false
  @Volatile private var destroyed = false

  private class Run(val id: String, val recognizer: SpeechRecognizer, val activity: Activity) {
    var transcribing = false
    var timeout: Runnable? = null
  }
  // Null component means Android's explicitly supported on-device recognizer.
  private class Provider(val component: ComponentName?)
  private val activityCallbacks = object : Application.ActivityLifecycleCallbacks {
    override fun onActivityStopped(activity: Activity) { retireActivity(activity) }
    override fun onActivityDestroyed(activity: Activity) { retireActivity(activity) }
    override fun onActivityCreated(activity: Activity, state: Bundle?) {}
    override fun onActivityStarted(activity: Activity) {}
    override fun onActivityResumed(activity: Activity) {}
    override fun onActivityPaused(activity: Activity) {}
    override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) {}
  }

  init { application.registerActivityLifecycleCallbacks(activityCallbacks) }

  private fun retireActivity(activity: Activity) {
    // Unlike Expo's background event (onPause), onStop proves this is no longer just
    // the microphone dialog. A later permission response must not restart recording.
    if (permissionActivity !== activity && current?.activity !== activity) return
    foreground = false
    permissionGate.stopped()
    current?.takeIf { it.activity === activity }?.let { finish(it, "cancelled") }
  }

  private fun declaresAudioPermission(): Boolean = runCatching {
    context.packageManager.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS)
      .requestedPermissions?.contains(Manifest.permission.RECORD_AUDIO) == true
  }.getOrDefault(false)

  private fun provider(): Provider? {
    if (destroyed || !declaresAudioPermission()) return null
    // The secure setting can be empty or point at a disabled component while another
    // exported recognition service is still installed. Prefer the chosen one, else any.
    val services = runCatching {
      context.packageManager.queryIntentServices(Intent(RecognitionService.SERVICE_INTERFACE), 0)
    }.getOrDefault(emptyList()).mapNotNull { it.serviceInfo }.filter { service ->
      service.exported && service.enabled && service.applicationInfo.enabled &&
        service.permission == "android.permission.BIND_SPEECH_RECOGNITION_SERVICE"
    }
    val selected = runCatching {
      Settings.Secure.getString(context.contentResolver, "voice_recognition_service")
        ?.let(ComponentName::unflattenFromString)
    }.getOrNull()
    val service = selected?.let { name -> services.firstOrNull { it.packageName == name.packageName && it.name == name.className } }
      ?: services.firstOrNull()
    if (service != null) return Provider(ComponentName(service.packageName, service.name))
    if (Build.VERSION.SDK_INT >= 31 && runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(context) }.getOrDefault(false)) return Provider(null)
    return null
  }

  fun capabilities(): Map<String, Any?> = mapOf("available" to (provider() != null))

  fun setForeground(value: Boolean) {
    foreground = value
    onMain {
      permissionGate.setForeground(value && !destroyed)
      if (!value) current?.let { finish(it, "cancelled") }
    }
  }

  fun preparePermission(id: String, activity: Activity?, request: ((String) -> Unit) -> Unit, complete: (String) -> Unit) {
    if (id.isBlank() || id.length > 128 || destroyed || !foreground || activity == null || activity.isFinishing || activity.isDestroyed || locked()) {
      complete("cancelled"); return
    }
    val timeout = Runnable { permissionGate.cancel(id) }
    var ownsRequest = false
    ownsRequest = permissionGate.begin(id) { result ->
      handler.removeCallbacks(timeout)
      if (ownsRequest && result != "granted") permissionActivity = null
      complete(result)
    }
    if (!ownsRequest) return
    permissionActivity = activity
    handler.postDelayed(timeout, 120_000)
    try { request { result -> onMain { permissionGate.settle(id, result) } } }
    catch (_: Exception) { permissionGate.settle(id, "denied") }
  }

  private fun locked(): Boolean = (context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager)?.isDeviceLocked == true

  fun start(id: String, activity: Activity?) {
    if (id.isBlank() || id.length > 128) return
    if (!permissionGate.consume(id)) {
      emit(mapOf("requestId" to id, "kind" to "cancelled")); return
    }
    permissionActivity = null
    if (destroyed || !foreground || activity == null || activity.isFinishing || activity.isDestroyed || locked()) {
      emit(mapOf("requestId" to id, "kind" to "cancelled")); return
    }
    if (current != null) {
      emit(mapOf("requestId" to id, "kind" to "error", "code" to "busy")); return
    }
    if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      emit(mapOf("requestId" to id, "kind" to "error", "code" to "permission_denied")); return
    }
    val provider = provider()
    if (provider == null) {
      emit(mapOf("requestId" to id, "kind" to "error", "code" to "unavailable")); return
    }
    var run: Run? = null
    try {
      val recognizer = if (provider.component != null) SpeechRecognizer.createSpeechRecognizer(context, provider.component)
        else if (Build.VERSION.SDK_INT >= 31) SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        else throw IllegalStateException("On-device recognition unavailable")
      val active = Run(id, recognizer, activity)
      run = active
      current = active
      recognizer.setRecognitionListener(object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) { if (!active.transcribing) event(active, "listening") }
        override fun onBeginningOfSpeech() { if (!active.transcribing) event(active, "listening") }
        override fun onEndOfSpeech() { transcribe(active) }
        override fun onResults(results: Bundle?) {
          val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
          if (text.length > 32768) finish(active, "error", code = "too_long")
          else finish(active, "result", text = text)
        }
        override fun onError(error: Int) { finish(active, "error", code = errorCode(error)) }
        override fun onPartialResults(results: Bundle?) { /* Partial guesses never enter the persisted draft. */ }
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEvent(eventType: Int, params: Bundle?) {}
      })
      armTimeout(active, 60_000)
      recognizer.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
        putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
        // System services may use their network provider. The UI discloses this before start.
      })
    } catch (_: SecurityException) {
      if (run != null) finish(run, "error", code = "permission_denied")
      else emit(mapOf("requestId" to id, "kind" to "error", "code" to "permission_denied"))
    } catch (_: Exception) {
      if (run != null) finish(run, "error", code = "failed")
      else emit(mapOf("requestId" to id, "kind" to "error", "code" to "unavailable"))
    }
  }

  fun stop(id: String) {
    val run = current?.takeIf { it.id == id } ?: return
    if (run.transcribing) return
    transcribe(run)
    try { run.recognizer.stopListening() } catch (_: Exception) { finish(run, "error", code = "failed") }
  }

  fun cancel(id: String) {
    permissionGate.cancel(id)
    current?.takeIf { it.id == id }?.let { finish(it, "cancelled") }
  }
  fun destroy() {
    // Expo module destruction can run off main. Retire logically before scheduling OS cleanup.
    destroyed = true
    foreground = false
    onMain {
      permissionGate.destroy()
      current?.let { finish(it, "cancelled") }
      application.unregisterActivityLifecycleCallbacks(activityCallbacks)
    }
  }
  private fun onMain(action: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) action() else handler.post { action() }
  }

  private fun transcribe(run: Run) {
    if (current !== run || run.transcribing) return
    run.transcribing = true
    armTimeout(run, 15_000)
    event(run, "transcribing")
  }
  private fun armTimeout(run: Run, milliseconds: Long) {
    run.timeout?.let(handler::removeCallbacks)
    val timer = Runnable { finish(run, "error", code = "timeout") }
    run.timeout = timer
    handler.postDelayed(timer, milliseconds)
  }
  private fun event(run: Run, kind: String) {
    if (current === run && !destroyed && foreground) emit(mapOf("requestId" to run.id, "kind" to kind))
  }
  private fun finish(run: Run, kind: String, code: String? = null, text: String? = null) {
    if (current !== run) return
    // Retire before cancel/destroy: vendor callbacks may run synchronously during cleanup.
    current = null
    run.timeout?.let(handler::removeCallbacks)
    run.timeout = null
    runCatching { run.recognizer.cancel() }
    runCatching { run.recognizer.destroy() }
    val actualKind = if (destroyed || !foreground) "cancelled" else kind
    emit(buildMap {
      put("requestId", run.id); put("kind", actualKind)
      if (actualKind == "error" && code != null) put("code", code)
      if (actualKind == "result" && text != null) put("text", text)
    })
  }
  private fun errorCode(code: Int): String = when (code) {
    1, 2, 4, 11 -> "network"
    3 -> "audio"
    6, 7 -> "no_match"
    8 -> "busy"
    9 -> "permission_denied"
    10, 14, 15 -> "unavailable"
    12, 13 -> "language_unavailable"
    else -> "failed"
  }
}
