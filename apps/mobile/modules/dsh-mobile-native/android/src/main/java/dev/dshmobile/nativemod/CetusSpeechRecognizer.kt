package dev.dshmobile.nativemod

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/** User-initiated system dictation only. No audio file, background service or remote tool API. */
class CetusSpeechRecognizer(context: Context, private val emit: (Map<String, Any?>) -> Unit) {
  private val context = context.applicationContext
  private val handler = Handler(Looper.getMainLooper())
  private var current: Run? = null
  @Volatile private var foreground = true
  @Volatile private var destroyed = false

  private class Run(val id: String, val recognizer: SpeechRecognizer) {
    var transcribing = false
    var timeout: Runnable? = null
  }

  fun capabilities(): Map<String, Any?> = mapOf("available" to
    (!destroyed && runCatching { SpeechRecognizer.isRecognitionAvailable(context) }.getOrDefault(false)))

  fun setForeground(value: Boolean) {
    foreground = value
    if (!value) onMain { current?.let { finish(it, "cancelled") } }
  }

  fun start(id: String, activity: Activity?) {
    if (id.isBlank() || id.length > 128) return
    if (destroyed || !foreground || activity == null || activity.isFinishing || activity.isDestroyed) {
      emit(mapOf("requestId" to id, "kind" to "error", "code" to "unavailable")); return
    }
    if (current != null) {
      emit(mapOf("requestId" to id, "kind" to "error", "code" to "busy")); return
    }
    if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      emit(mapOf("requestId" to id, "kind" to "error", "code" to "permission_denied")); return
    }
    if (capabilities()["available"] != true) {
      emit(mapOf("requestId" to id, "kind" to "error", "code" to "unavailable")); return
    }
    var run: Run? = null
    try {
      val recognizer = SpeechRecognizer.createSpeechRecognizer(context)
      val active = Run(id, recognizer)
      run = active
      current = active
      recognizer.setRecognitionListener(object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) { event(active, "listening") }
        override fun onBeginningOfSpeech() { event(active, "listening") }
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
      else emit(mapOf("requestId" to id, "kind" to "error", "code" to "failed"))
    }
  }

  fun stop(id: String) {
    val run = current?.takeIf { it.id == id } ?: return
    if (run.transcribing) return
    transcribe(run)
    try { run.recognizer.stopListening() } catch (_: Exception) { finish(run, "error", code = "failed") }
  }

  fun cancel(id: String) { current?.takeIf { it.id == id }?.let { finish(it, "cancelled") } }
  fun destroy() {
    // Expo module destruction can run off main. Retire logically before scheduling OS cleanup.
    destroyed = true
    onMain { current?.let { finish(it, "cancelled") } }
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
    12, 13 -> "language_unavailable"
    else -> "failed"
  }
}
