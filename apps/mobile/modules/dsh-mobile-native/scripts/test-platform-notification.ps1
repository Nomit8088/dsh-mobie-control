param(
  [string]$JdkRoot = 'D:\dev\jdk-17',
  [string]$AndroidJar = 'D:\dev\android-sdk\platforms\android-37.0\android.jar',
  [string]$GradleCache = (Join-Path $env:USERPROFILE '.gradle\caches'),
  [string]$KotlinVersion = '2.2.21'
)
# Plain-JVM regression for the Phase C item 19 pure notification policies
# (PlatformNotificationActionPolicy.mayExecute + PlatformHeadlessFence.decide).
# android.jar is only on the classpath so PlatformHeadlessFence's decideWithInbox
# reference to PlatformNotificationInbox (Android-typed) links; nothing Android is
# instantiated. Real PendingIntent / AtomicFile / reboot behaviour still needs an
# installed APK. Mirrors scripts/test-platform.ps1.
$ErrorActionPreference = 'Stop'
$moduleRoot = Split-Path -Parent $PSScriptRoot
$output = Join-Path $moduleRoot ("android\build\platform-jvm\notification-" + [guid]::NewGuid().ToString('N'))
$classes = Join-Path $output 'classes'
New-Item -ItemType Directory -Path $classes -Force | Out-Null
function Cached([string]$group, [string]$name, [string]$version) {
  $jar = Get-Item (Join-Path $GradleCache "modules-2\files-2.1\$group\$name\$version\*\*.jar") -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $jar) { throw "Missing cached dependency: $group/$name/$version" }
  return $jar.FullName
}
if (-not (Test-Path $AndroidJar)) { throw "Missing android.jar: $AndroidJar" }
$stdlib = Cached 'org.jetbrains.kotlin' 'kotlin-stdlib' $KotlinVersion
$compiler = Cached 'org.jetbrains.kotlin' 'kotlin-compiler-embeddable' $KotlinVersion
$runtime = Cached 'org.jetbrains.kotlin' 'kotlin-script-runtime' $KotlinVersion
$reflect = Cached 'org.jetbrains.kotlin' 'kotlin-reflect' '2.2.10'
$coroutines = Cached 'org.jetbrains.kotlinx' 'kotlinx-coroutines-core-jvm' '1.10.2'
$trove = Cached 'org.jetbrains.intellij.deps' 'trove4j' '1.0.20181211'
$annotations = Cached 'org.jetbrains' 'annotations' '23.0.0'
$compilerClasspath = @($compiler, $stdlib, $runtime, $reflect, $coroutines, $trove, $annotations) -join ';'
$classpath = @($AndroidJar, $stdlib, $annotations) -join ';'
$main = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod'
$tests = Join-Path $moduleRoot 'android\src\test\java\dev\dshmobile\nativemod'
$sources = @(
  (Join-Path $main 'PlatformNotificationActionPolicy.kt'),
  (Join-Path $main 'PlatformNotificationInbox.kt'),
  (Join-Path $main 'PlatformHeadlessFence.kt'),
  (Join-Path $tests 'PlatformNotificationPolicyTest.kt')
)
& (Join-Path $JdkRoot 'bin\java.exe') -cp $compilerClasspath org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 17 -classpath $classpath -d $classes @sources
if ($LASTEXITCODE -ne 0) { throw "Platform notification policy JVM compilation failed ($LASTEXITCODE)" }
Write-Output "Offline JVM test output: $output"
& (Join-Path $JdkRoot 'bin\java.exe') -cp "$classes;$classpath" dev.dshmobile.nativemod.PlatformNotificationPolicyTest
if ($LASTEXITCODE -ne 0) { throw "Platform notification policy JVM test failed ($LASTEXITCODE)" }
