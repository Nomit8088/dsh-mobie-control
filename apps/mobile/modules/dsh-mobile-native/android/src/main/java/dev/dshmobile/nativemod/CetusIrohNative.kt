package dev.dshmobile.nativemod

internal interface IrohEventListener {
  fun onIrohEvent(eventJson: String)
}

/**
 * Direct JNI bridge into `libcetus_iroh_android.so` (Rust `packages/cetus-iroh`).
 * Method names and signatures must stay exact for `Java_dev_dshmobile_nativemod_CetusIrohNative_*`.
 */
internal object CetusIrohNative {
  @Volatile private var loaded = false

  fun ensureLoaded() {
    if (loaded) return
    synchronized(this) {
      if (!loaded) {
        System.loadLibrary("cetus_iroh_android")
        loaded = true
      }
    }
  }

  external fun nativeStart(configJson: String, listener: IrohEventListener): String
  external fun nativeConnect(
    remoteEndpointId: String,
    alpn: String,
    relayUrl: String?,
    directAddrsJson: String?,
  ): String
  external fun nativeSendText(connId: Long, text: String)
  external fun nativeCloseConnection(connId: Long, code: Int, reason: String)
  external fun nativeProbePath(connId: Long): String
  external fun nativeNetworkChanged()
  external fun nativeStop()
}
