# Rust JNI (libcetus_iroh_android.so) invokes CetusIrohNative methods and
# IrohEventListener.onIrohEvent(String) reflectively by exact name and signature.
-keep interface dev.dshmobile.nativemod.IrohEventListener { *; }
-keep class * implements dev.dshmobile.nativemod.IrohEventListener {
  void onIrohEvent(java.lang.String);
}
-keep class dev.dshmobile.nativemod.CetusIrohNative { *; }
