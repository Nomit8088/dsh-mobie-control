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

  override fun definition() = ModuleDefinition {
    Name("DshMobileNative")

    Events("onSocketEvent")

    OnDestroy {
      // Release OkHttp clients/sockets; the module is recreated with the runtime.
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
