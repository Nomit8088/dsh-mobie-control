param(
  [string]$JdkRoot = 'D:\dev\jdk-17',
  [string]$GradleCache = (Join-Path $env:USERPROFILE '.gradle\caches'),
  [string]$KotlinVersion = '2.2.10'
)
$ErrorActionPreference = 'Stop'
$moduleRoot = Split-Path -Parent $PSScriptRoot
# Every invocation gets fresh certificates/classes; never consume stale compiled test output.
$output = Join-Path $moduleRoot ("android\build\tailnet-tls-jvm\run-" + [guid]::NewGuid().ToString('N'))
$classes = Join-Path $output 'classes'
$certificates = Join-Path $output 'certificates'
New-Item -ItemType Directory -Path $classes, $certificates -Force | Out-Null
function Cached([string]$group, [string]$name, [string]$version) {
  $jar = Get-Item (Join-Path $GradleCache "modules-2\files-2.1\$group\$name\$version\*\*.jar") -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $jar) { throw "Missing cached dependency: $group/$name/$version" }
  return $jar.FullName
}
$stdlib = Cached 'org.jetbrains.kotlin' 'kotlin-stdlib' $KotlinVersion
$compiler = Cached 'org.jetbrains.kotlin' 'kotlin-compiler-embeddable' $KotlinVersion
$runtime = Cached 'org.jetbrains.kotlin' 'kotlin-script-runtime' $KotlinVersion
$reflect = Cached 'org.jetbrains.kotlin' 'kotlin-reflect' '1.6.10'
$coroutines = Cached 'org.jetbrains.kotlinx' 'kotlinx-coroutines-core-jvm' '1.8.0'
$annotations = Cached 'org.jetbrains' 'annotations' '13.0'
$okhttp = Cached 'com.squareup.okhttp3' 'okhttp' '4.12.0'
$okio = Cached 'com.squareup.okio' 'okio-jvm' '3.6.0'
$compilerClasspath = @($compiler,$stdlib,$runtime,$reflect,$coroutines,$annotations) -join ';'
$classpath = @($stdlib,$annotations,$okhttp,$okio) -join ';'
$main = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod'
$tests = Join-Path $moduleRoot 'android\src\test'
$sources = @(
  (Join-Path $main 'Base64Url.kt'),
  (Join-Path $main 'TailnetSocketFactory.kt'),
  (Join-Path $main 'TailnetIntentGate.kt'),
  (Join-Path $main 'PinnedTls.kt'),
  (Join-Path $main 'PinnedTransport.kt'),
  (Join-Path $tests 'tailnet-tls\Base64.kt'),
  (Join-Path $tests 'tailnet-tls\LocalTlsFixtures.kt'),
  (Join-Path $tests 'java\dev\dshmobile\nativemod\TailnetPinnedTlsTest.kt')
)
& (Join-Path $JdkRoot 'bin\java.exe') -cp $compilerClasspath org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 17 -classpath $classpath -d $classes @sources
if ($LASTEXITCODE -ne 0) { throw "Tailnet TLS JVM test compilation failed ($LASTEXITCODE)" }
$testNames = @('https-valid','https-wrong-pin','socks-rejected','cancel-before-dispatch','cancel-after-dispatch','retire-after-dispatch','wss-valid','wss-wrong-pin','wss-http-404','wss-http-503','wss-close-before-open','wss-close-during-upgrade','wss-retire-during-upgrade','queued-work-retired','route-wait-work-retired')
foreach ($testName in $testNames) {
  & (Join-Path $JdkRoot 'bin\keytool.exe') '-J-Duser.language=en' '-J-Duser.country=US' -genkeypair -alias peer -keyalg EC -groupname secp256r1 -validity 2 -dname 'CN=localhost-test-only' -storetype PKCS12 -keystore (Join-Path $certificates "$testName.p12") -storepass test-only-password -keypass test-only-password -noprompt
  if ($LASTEXITCODE -ne 0) { throw "Test-only certificate generation failed for $testName ($LASTEXITCODE)" }
}
Write-Output "Offline JVM test output: $output"
& (Join-Path $JdkRoot 'bin\java.exe') -cp "$classes;$classpath" dev.dshmobile.nativemod.TailnetPinnedTlsTest $certificates
if ($LASTEXITCODE -ne 0) { throw "Tailnet pinned TLS JVM integration failed ($LASTEXITCODE)" }
