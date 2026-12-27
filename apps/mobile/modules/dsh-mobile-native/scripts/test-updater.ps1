# Independent Kotlin/JVM regression runner; only writes android/build/updater-jvm.
# Useful when Gradle cannot write its user cache. Reads already-cached build dependencies.
param(
  [string]$JdkRoot = 'D:\dev\jdk-17',
  [string]$SdkRoot = 'D:\dev\android-sdk',
  [string]$GradleCache = (Join-Path $env:USERPROFILE '.gradle\caches'),
  [string]$CompileSdk = 'android-36'
)
$ErrorActionPreference = 'Stop'
$moduleRoot = Split-Path -Parent $PSScriptRoot
$repoRoot = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $moduleRoot)))
$buildRoot = Join-Path $moduleRoot 'android\build\updater-jvm'
$dependencyRoot = Join-Path $buildRoot 'deps'
New-Item -ItemType Directory -Path $dependencyRoot -Force | Out-Null
function CachedJar([string]$group, [string]$name, [string]$version) {
  $path = Join-Path $GradleCache "modules-2\files-2.1\$group\$name\$version\*\*.jar"
  $item = Get-Item $path -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $item) { throw "Required cached dependency missing: $group/$name/$version" }
  return $item.FullName
}
$stdlib = CachedJar 'org.jetbrains.kotlin' 'kotlin-stdlib' '2.2.21'
$compiler = CachedJar 'org.jetbrains.kotlin' 'kotlin-compiler-embeddable' '2.2.21'
$scriptRuntime = CachedJar 'org.jetbrains.kotlin' 'kotlin-script-runtime' '2.2.21'
$reflect = CachedJar 'org.jetbrains.kotlin' 'kotlin-reflect' '1.6.10'
$coroutines = CachedJar 'org.jetbrains.kotlinx' 'kotlinx-coroutines-core-jvm' '1.8.0'
$annotations = CachedJar 'org.jetbrains' 'annotations' '13.0'
$okhttp = CachedJar 'com.squareup.okhttp3' 'okhttp' '4.12.0'
$okio = CachedJar 'com.squareup.okio' 'okio-jvm' '3.6.0'
$bc = CachedJar 'org.bouncycastle' 'bcprov-jdk15to18' '1.78.1'
function ExtractCachedAar([string]$group, [string]$name, [string]$version, [string]$classifier = '') {
  $path = Join-Path $GradleCache "modules-2\files-2.1\$group\$name\$version\*\$name-$version$classifier.aar"
  $aar = Get-Item $path | Select-Object -First 1
  if (-not $aar) { throw "Required cached AAR missing: $group/$name/$version$classifier" }
  $outputPath = Join-Path $dependencyRoot "$name-classes.jar"
  $archive = [System.IO.Compression.ZipFile]::OpenRead($aar.FullName)
  try {
    $entry = $archive.GetEntry('classes.jar')
    if (-not $entry) { throw "No classes.jar in $($aar.Name)" }
    $inputStream = $entry.Open()
    try {
      $outputStream = [System.IO.File]::Create($outputPath)
      try { $inputStream.CopyTo($outputStream) } finally { $outputStream.Dispose() }
    } finally { $inputStream.Dispose() }
  } finally { $archive.Dispose() }
  return $outputPath
}
$core = ExtractCachedAar 'androidx.core' 'core' '1.13.1'
$appcompat = ExtractCachedAar 'androidx.appcompat' 'appcompat' '1.7.1'
$androidAnnotations = CachedJar 'androidx.annotation' 'annotation-jvm' '1.9.1'
$variant = if (Test-Path (Join-Path $GradleCache 'modules-2\files-2.1\com.facebook.react\react-android\0.88.0\*\*-debug.aar')) { '-debug' } else { '-release' }
$react = ExtractCachedAar 'com.facebook.react' 'react-android' '0.88.0' $variant
$expoPackage = Get-ChildItem -LiteralPath (Join-Path $repoRoot 'node_modules\.pnpm') -Directory -Filter 'expo-modules-core@*' | Select-Object -First 1
$expo = (Get-Item (Join-Path $expoPackage.FullName 'node_modules\expo-modules-core\android\build\intermediates\compile_library_classes_jar\*\*\classes.jar') | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1).FullName
$resources = (Get-Item (Join-Path $moduleRoot 'android\build\intermediates\compile_r_class_jar\*\*\R.jar') | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1).FullName
$tailnet = Join-Path $moduleRoot 'android\build\tailnet-sdk\classes.jar'
if (-not $resources) { throw 'Generate the module resource IDs first with :dsh-mobile-native:generateDebugRFile' }
foreach ($file in @($core, $react, $expo, $tailnet)) {
  if (-not $file -or -not (Test-Path $file)) { throw "Required cached Android/Expo dependency missing" }
}
$compileClassPath = @((Join-Path $SdkRoot "platforms\$CompileSdk\android.jar"), $stdlib, $annotations, $okhttp, $okio, $bc, $core, $react, $expo, $resources, $tailnet, $appcompat, $androidAnnotations) -join ';'
$compilerClassPath = @($compiler, $stdlib, $scriptRuntime, $reflect, $coroutines, $annotations) -join ';'
$sources = @((Get-ChildItem (Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod\*.kt')).FullName)
$sources += Join-Path $moduleRoot 'android\src\pushNone\java\dev\dshmobile\nativemod\CetusPushProvider.kt'
$sources += Join-Path $moduleRoot 'android\src\test\java\dev\dshmobile\nativemod\UpdateApkTransferTest.kt'
$classes = Join-Path $buildRoot 'classes'
& (Join-Path $JdkRoot 'bin\java.exe') -cp $compilerClassPath org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 17 -classpath $compileClassPath -d $classes @sources
if ($LASTEXITCODE -ne 0) { throw "Kotlin compilation failed ($LASTEXITCODE)" }
$runtimeClassPath = @($classes, $stdlib, $okhttp, $okio) -join ';'
& (Join-Path $JdkRoot 'bin\java.exe') "-Ddsh.updater.testDir=$(Join-Path $buildRoot 'test-files')" -cp $runtimeClassPath dev.dshmobile.nativemod.UpdateApkTransferTest
if ($LASTEXITCODE -ne 0) { throw "Native updater regression failed ($LASTEXITCODE)" }
