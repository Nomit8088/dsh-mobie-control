package dev.dshmobile.nativemod

import android.content.Context
import expo.modules.kotlin.Promise
import java.util.concurrent.ExecutorService
import org.json.JSONObject

internal class NativePlatformHandlers(
  private val applicationContext: Context,
  private val networkWorkers: ExecutorService,
  private val notificationsProvider: () -> CetusNotifications,
  private val onGenerationFenceChanged: (closeAll: Boolean) -> Unit = {},
  private val emitPublicWssEvent: (Map<String, Any?>) -> Unit = {},
) {
  @Volatile private var platformTransport: PlatformApiTransport? = null
  @Volatile private var publicWssTransport: PublicWssTransport? = null

  fun generationGateOrNull(): PlatformGenerationGate? = platformTransport?.generationGate

  fun requireTransport(): PlatformApiTransport =
    platformTransport ?: throw PlatformApiException(PlatformApiException.INVALID_REQUEST, "platform transport not configured")

  private fun requirePublicWss(): PublicWssTransport =
    publicWssTransport ?: throw PublicWssException(PublicWssException.INVALID_REQUEST, "public wss transport not configured")

  fun dispose() {
    onGenerationFenceChanged(true)
    publicWssTransport?.dispose()
    publicWssTransport = null
    platformTransport?.dispose()
    platformTransport = null
  }

  fun transportConfigure(origin: String, bootId: String, promise: Promise) {
    try {
      // Durably mark this install as platform-configured BEFORE any platform state is usable, so a
      // later untagged headless entrypoint (e.g. cold-start service start) is classified
      // configured-and-fenced, never legacy. If the marker cannot be persisted we fail closed and
      // refuse to hand out a transport.
      if (!notificationsProvider().markPlatformConfigured()) {
        throw IllegalStateException("platform configured marker could not be persisted")
      }
      onGenerationFenceChanged(true)
      publicWssTransport?.dispose()
      platformTransport?.dispose()
      val created = PlatformApiTransport(origin, bootId)
      platformTransport = created
      publicWssTransport = PublicWssTransport(created.generationGate, emitPublicWssEvent)
      promise.resolve(created.currentGeneration().toNativeMap())
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun transportGeneration(promise: Promise) {
    try {
      promise.resolve(requireTransport().currentGeneration().toNativeMap())
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun transportBumpConnection(promise: Promise) {
    try {
      val current = requireTransport()
      current.bumpConnection()
      publicWssTransport?.enforceGeneration()
      onGenerationFenceChanged(false)
      promise.resolve(current.currentGeneration().toNativeMap())
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun transportBumpTask(promise: Promise) {
    try {
      val current = requireTransport()
      current.bumpTask()
      publicWssTransport?.enforceGeneration()
      onGenerationFenceChanged(false)
      promise.resolve(current.currentGeneration().toNativeMap())
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun transportBumpAll(promise: Promise) {
    try {
      val current = requireTransport()
      current.bumpAll()
      publicWssTransport?.closeAll("generation-bumped")
      onGenerationFenceChanged(true)
      promise.resolve(current.currentGeneration().toNativeMap())
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun transportSetGeneration(generation: Map<String, Any?>, promise: Promise) {
    try {
      val current = requireTransport()
      val bootId = generation["bootId"] as? String
        ?: throw IllegalArgumentException("bootId required")
      require(bootId == current.currentGeneration().bootId) { "platform generation bootId mismatch" }
      val connectionGeneration = (generation["connectionGeneration"] as? Number)?.toLong()
        ?: throw IllegalArgumentException("connectionGeneration required")
      val taskGeneration = (generation["taskGeneration"] as? Number)?.toLong()
        ?: throw IllegalArgumentException("taskGeneration required")
      current.adoptGeneration(connectionGeneration, taskGeneration)
      publicWssTransport?.enforceGeneration()
      onGenerationFenceChanged(false)
      promise.resolve(current.currentGeneration().toNativeMap())
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun transportCancelAll(promise: Promise) {
    try {
      platformTransport?.cancelAll()
      publicWssTransport?.closeAll("transport-cancelled")
      onGenerationFenceChanged(true)
      promise.resolve(null)
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun transportCancel(requestId: Int, promise: Promise) {
    try {
      platformTransport?.cancel(requestId)
      promise.resolve(null)
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun transportDispose(promise: Promise) {
    try {
      dispose()
      promise.resolve(null)
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun publicWssOpen(
    url: String,
    socketId: Int,
    generationMap: Map<String, Any?>,
    headers: Map<String, String>?,
    promise: Promise,
  ) {
    try {
      val wss = requirePublicWss()
      val fence = requireFence(generationMap)
      val generation = PlatformGeneration.create(fence.bootId, fence.connectionGeneration, fence.taskGeneration)
      networkWorkers.execute {
        try {
          wss.openSocket(url, socketId, generation, headers ?: emptyMap())
          promise.resolve(null)
        } catch (error: Throwable) {
          promise.rejectNative(error)
        }
      }
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun publicWssSend(socketId: Int, text: String, promise: Promise) {
    try {
      requirePublicWss().sendSocket(socketId, text)
      promise.resolve(null)
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun publicWssClose(socketId: Int, code: Int, reason: String, promise: Promise) {
    try {
      publicWssTransport?.closeSocket(socketId, code, reason)
      promise.resolve(null)
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun publicWssCloseAll(promise: Promise) {
    try {
      publicWssTransport?.closeAll("client-close-all")
      promise.resolve(null)
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun request(
    path: String,
    method: String,
    body: String?,
    credentialToken: String?,
    headers: Map<String, String>?,
    options: Map<String, Any?>,
    promise: Promise,
  ) {
    try {
      val current = requireTransport()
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

  fun notificationsSetLogin(loginKey: String?): Boolean {
    val context = applicationContext
    return notificationsProvider().setPlatformLogin(loginKey) { CetusBackgroundService.platformLoginChanged(context) }
  }

  fun notificationsBindScopeForLogin(scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, loginKey: String, promise: Promise) {
    try {
      promise.resolve(notificationsProvider().bindPlatformScope(requireScope(scopeJson), requireFence(fenceJson), loginKey))
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun notificationsRebindScopeForLogin(scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, loginKey: String, promise: Promise) {
    try {
      promise.resolve(notificationsProvider().bindPlatformScope(requireScope(scopeJson), requireFence(fenceJson), loginKey, freshProof = true))
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun notificationsCancel(scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, id: String, promise: Promise) {
    try {
      promise.resolve(notificationsProvider().cancelPlatformNotification(requireScope(scopeJson), requireFence(fenceJson), id))
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun notificationsBindScope(scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, promise: Promise) {
    try {
      val scope = requireScope(scopeJson)
      val fence = requireFence(fenceJson)
      promise.resolve(notificationsProvider().bindPlatformScope(scope, fence))
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun notificationsUnbindScope(scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, promise: Promise) {
    try {
      promise.resolve(notificationsProvider().unbindPlatformScope(requireScope(scopeJson), requireFence(fenceJson)))
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun notificationsRetireSession(scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, sessionId: String, promise: Promise) {
    try {
      promise.resolve(notificationsProvider().retirePlatformSession(requireScope(scopeJson), requireFence(fenceJson), sessionId))
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun notificationsClearScope(promise: Promise) {
    try {
      promise.resolve(notificationsProvider().clearPlatformScope())
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun notificationsActiveScope(promise: Promise) {
    try {
      promise.resolve(notificationsProvider().activePlatformScope()?.toNativeMap())
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun notificationsRetireScope(scopeJson: Map<String, Any?>, categories: List<String>, promise: Promise) {
    try {
      val scope = requireScope(scopeJson)
      val outcome = notificationsProvider().retirePlatformScope(scope, categories)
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

  fun notificationsHeadlessDecision(
    origin: String,
    scopeJson: Map<String, Any?>?,
    fenceJson: Map<String, Any?>?,
    bootId: String,
    credentialsAvailable: Boolean,
    deviceLocked: Boolean,
    actionRequiresUserPresence: Boolean,
    promise: Promise,
  ) {
    try {
      val originEnum = runCatching { PlatformHeadlessFence.Origin.valueOf(origin) }
        .getOrElse { throw IllegalArgumentException("invalid headless origin") }
      val decision = notificationsProvider().headlessDecision(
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

  fun notificationsInbox(scopeJson: Map<String, Any?>, promise: Promise) {
    try {
      promise.resolve(PlatformNotificationInbox.get(applicationContext).inbox(requireScope(scopeJson)))
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun notificationsRecord(scopeJson: Map<String, Any?>, fenceJson: Map<String, Any?>, recordJson: Map<String, Any?>, promise: Promise) {
    try {
      val scope = requireScope(scopeJson)
      val fence = requireFence(fenceJson)
      val recordId = recordJson["recordId"] as? String ?: throw IllegalArgumentException("recordId required")
      val kind = recordJson["kind"] as? String ?: throw IllegalArgumentException("kind required")
      val actionIds = (recordJson["actionIds"] as? List<*>)?.map { it?.toString() ?: "" } ?: emptyList()
      val createdAt = (recordJson["createdAt"] as? Number)?.toLong() ?: System.currentTimeMillis()
      val expiresAt = (recordJson["expiresAt"] as? Number)?.toLong()
      val sessionId = (recordJson["sessionId"] as? String)?.also { require(it.length in 1..256) { "Invalid sessionId" } }
      val ok = PlatformNotificationInbox.get(applicationContext)
        .record(scope, fence, recordId, kind, actionIds, createdAt, expiresAt, sessionId)
      promise.resolve(ok)
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun notificationsMarkRetired(scopeJson: Map<String, Any?>, categories: List<String>, promise: Promise) {
    try {
      promise.resolve(
        notificationsProvider().retirePlatformScope(requireScope(scopeJson), categories).retired,
      )
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  fun notificationsClearRecords(scopeJson: Map<String, Any?>, promise: Promise) {
    try {
      promise.resolve(
        PlatformNotificationInbox.get(applicationContext).clearRecords(requireScope(scopeJson)),
      )
    } catch (error: Throwable) {
      promise.rejectNative(error)
    }
  }

  private fun scopeFromJsonMap(map: Map<String, Any?>?): PlatformNotificationActionPolicy.Scope? =
    if (map == null) null else PlatformNotificationInbox.scopeFromJson(JSONObject(map))

  private fun fenceFromJsonMap(map: Map<String, Any?>?): PlatformNotificationActionPolicy.Fence? =
    if (map == null) null else PlatformNotificationInbox.fenceFromJson(JSONObject(map))

  private fun requireScope(map: Map<String, Any?>): PlatformNotificationActionPolicy.Scope =
    scopeFromJsonMap(map) ?: throw IllegalArgumentException("invalid platform scope")

  private fun requireFence(map: Map<String, Any?>): PlatformNotificationActionPolicy.Fence =
    fenceFromJsonMap(map) ?: throw IllegalArgumentException("invalid platform fence")
}
