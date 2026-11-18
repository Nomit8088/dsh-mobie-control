param(
  [string]$JdkRoot = 'D:\dev\jdk-17',
  [string]$GradleCache = (Join-Path $env:USERPROFILE '.gradle\caches')
)
$ErrorActionPreference = 'Stop'
# Offline prototype only: no Gradle, dependency resolution, Android install or real Tailnet.
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$runs = Join-Path $PSScriptRoot 'phase-a-platform-native-runs'
# Keep all output inside this prototype's workspace scope, never system TEMP.
$expectedRuns = Join-Path $repo 'tools\tls-lab\phase-a-platform-native-runs'
if ([System.IO.Path]::GetFullPath($runs) -ne [System.IO.Path]::GetFullPath($expectedRuns)) { throw 'Unexpected prototype output root' }
$output = Join-Path $runs ('run-' + [guid]::NewGuid().ToString('N'))
$java = Join-Path $JdkRoot 'bin\java.exe'
if (-not (Test-Path $java)) { throw "BLOCKED missing JDK executable: $java" }
function Cached([string]$group, [string]$name, [string]$version) {
  $jar = Get-Item (Join-Path $GradleCache "modules-2\files-2.1\$group\$name\$version\*\*.jar") -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $jar) { throw "BLOCKED missing cached dependency: $group/$name/$version (no install attempted)" }
  Write-Output $jar.FullName
}
$compilerJars = @(
  (Cached 'org.jetbrains.kotlin' 'kotlin-compiler-embeddable' '2.2.10'),
  (Cached 'org.jetbrains.kotlin' 'kotlin-stdlib' '2.2.10'),
  (Cached 'org.jetbrains.kotlin' 'kotlin-script-runtime' '2.2.10'),
  (Cached 'org.jetbrains.kotlin' 'kotlin-reflect' '1.6.10'),
  (Cached 'org.jetbrains.kotlinx' 'kotlinx-coroutines-core-jvm' '1.8.0'),
  (Cached 'org.jetbrains' 'annotations' '13.0')
)
$runtimeJars = @(
  (Cached 'org.jetbrains.kotlin' 'kotlin-stdlib' '2.2.10'),
  (Cached 'org.jetbrains' 'annotations' '13.0'),
  (Cached 'com.squareup.okhttp3' 'okhttp' '4.12.0'),
  (Cached 'com.squareup.okio' 'okio-jvm' '3.6.0'),
  (Cached 'org.bouncycastle' 'bcpkix-jdk18on' '1.79'),
  (Cached 'org.bouncycastle' 'bcprov-jdk18on' '1.79'),
  (Cached 'org.bouncycastle' 'bcutil-jdk18on' '1.79')
)
$sources = @(
  (Join-Path $repo 'apps\mobile\modules\dsh-mobile-native\android\src\main\java\dev\dshmobile\nativemod\TailnetSocketFactory.kt'),
  (Join-Path $PSScriptRoot 'phase-a-platform-native-test.kt')
)
$classes = Join-Path $output 'classes'
New-Item -ItemType Directory -Path $classes -Force | Out-Null
$manifest = [ordered]@{
  schema = 1; scope = 'offline-jvm-prototype-not-android-or-serve'; timestampUtc = [datetime]::UtcNow.ToString('o')
  commands = @('java -version', 'java -cp <compiler-jars> org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 17 -classpath <runtime-jars> -d <fresh-classes> <socket-source> <prototype-test-source>', 'java -cp <fresh-classes-and-runtime-jars> dev.dshmobile.nativemod.PhaseAPlatformNativeTest')
  exitCodes = [ordered]@{ version = $null; compile = $null; tests = $null }
  files = @(@($compilerJars + $runtimeJars + $sources) | Select-Object -Unique | ForEach-Object {
    [ordered]@{ name = (Split-Path $_ -Leaf); sha256 = (Get-FileHash $_ -Algorithm SHA256).Hash.ToLowerInvariant() }
  })
}
function SaveManifest { $manifest | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $output 'manifest.json') -Encoding utf8 }
SaveManifest
Write-Output "Offline evidence directory: $output"
& $java -version 2>&1 | Tee-Object (Join-Path $output 'java-version.txt')
$manifest.exitCodes.version = $LASTEXITCODE
SaveManifest
if ($manifest.exitCodes.version -ne 0) { throw "JDK version failed ($($manifest.exitCodes.version))" }
$compilerClasspath = $compilerJars -join [System.IO.Path]::PathSeparator
$classpath = $runtimeJars -join [System.IO.Path]::PathSeparator
& $java -cp $compilerClasspath org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 17 -classpath $classpath -d $classes @sources 2>&1 | Tee-Object (Join-Path $output 'compile.txt')
$manifest.exitCodes.compile = $LASTEXITCODE
SaveManifest
if ($manifest.exitCodes.compile -ne 0) { throw "Platform native prototype compilation failed ($($manifest.exitCodes.compile))" }
& $java -cp "$classes$([System.IO.Path]::PathSeparator)$classpath" dev.dshmobile.nativemod.PhaseAPlatformNativeTest 2>&1 | Tee-Object (Join-Path $output 'tests.jsonl')
$manifest.exitCodes.tests = $LASTEXITCODE
SaveManifest
if ($manifest.exitCodes.tests -ne 0) { throw "Platform native prototype tests failed ($($manifest.exitCodes.tests))" }
Write-Output 'PASS offline JVM prototype only; Android/system CA/real Serve remain NOT RUN'
