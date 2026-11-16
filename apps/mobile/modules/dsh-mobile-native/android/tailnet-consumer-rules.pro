# gomobile uses JNI plus generated go.Seq references. Preserve the narrow SDK surface.
-keep class dev.cetus.tailnet.** { *; }
-keep class go.** { *; }
