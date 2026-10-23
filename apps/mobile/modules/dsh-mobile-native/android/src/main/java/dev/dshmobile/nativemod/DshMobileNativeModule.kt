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

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class DshMobileNativeModule : Module() {
  private val transport: PinnedTransport by lazy {
    PinnedTransport(PinnedClientCache()) { event ->
      sendEvent("onSocketEvent", event)
    }
  }

  private val identityStore: DeviceIdentityStore by lazy {
    DeviceIdentityStore(appContext.applicationContext)
  }

  private val updateListenerOwner = Any()
  private val updater: ApkUpdater by lazy {
    ApkUpdater.get(appContext.applicationContext)
  }

  override fun definition() = ModuleDefinition {
    Name("DshMobileNative")

    Events("onSocketEvent", "onUpdateDownloadEvent")

    OnCreate {
      updater.addListener(updateListenerOwner) { snapshot ->
        sendEvent("onUpdateDownloadEvent", snapshot)
      }
    }

    OnDestroy {
      updater.removeListener(updateListenerOwner)
      // Download service and its own pinned client survive JS/module recreation.
      transport.dispose()
    }

    // ------------------------------------------------------------------------------------
    // Pinned transport (contracts/transport.ts)
    // ------------------------------------------------------------------------------------

    AsyncFunction("request") { url: String, expectedSpkiB64: String, method: String, headers: Map<String, String>, body: String?, promise: Promise ->
      try {
        promise.resolve(transport.request(url, expectedSpkiB64, method, headers, body))
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("openSocket") { url: String, expectedSpkiB64: String, socketId: Int, promise: Promise ->
      try {
        transport.openSocket(url, expectedSpkiB64, socketId)
        promise.resolve(null)
      } catch (error: Throwable) {
        promise.rejectNative(error)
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
    // Device identity (contracts/crypto.ts)
    // ------------------------------------------------------------------------------------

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

    /**
     * Stream the APK at [url] (pinned to [expectedSpkiB64]) into app cache and verify
     * its SHA-256/size against the signed manifest before returning the path.
     */
    AsyncFunction("downloadUpdateApk") {
      url: String,
      expectedSpkiB64: String,
      expectedSha256: String,
      expectedSizeBytes: Double,
      fileName: String,
      promise: Promise ->
      try {
        val spec = UpdateDownloadRequest.create(url, expectedSpkiB64, expectedSha256, expectedSizeBytes, fileName)
        updater.download(spec, updateListenerOwner) { result, error ->
          if (error != null) promise.rejectNative(error) else promise.resolve(result)
        }
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    AsyncFunction("getUpdateDownloadState") { promise: Promise ->
      try {
        promise.resolve(updater.getState())
      } catch (error: Throwable) {
        promise.rejectNative(error)
      }
    }

    /** Explicit JS action only; rereads and hashes the cached APK before opening Android UI. */
    AsyncFunction("installUpdateApk") { path: String, promise: Promise ->
      try {
        val activity = appContext.currentActivity
          ?: throw PinnedTransportException("ERR_UPDATE_FOREGROUND_REQUIRED", "return to the app before installing")
        updater.install(path, activity) { error ->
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
  }
}

private fun DeviceIdentity.toNativeMap(): Map<String, Any?> = mapOf(
  "deviceId" to deviceId,
  "publicKeyB64url" to publicKeyB64url,
  "storageMode" to storageMode
)

/**
 * Maps native failures to stable JS error codes while never leaking key material.
 * For `ERR_TLS_PIN_MISMATCH` the message is the observed SPKI pin so the JS adapter can raise
 * `TlsPinMismatchError(expected, actual)` as required by contracts/transport.ts.
 */
private fun Promise.rejectNative(error: Throwable) {
  when (error) {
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
