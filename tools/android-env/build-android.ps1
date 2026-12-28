# Build (and optionally install) the debug Android app.
# Runs `expo prebuild` first so local Expo modules under apps/mobile/modules are linked.
#
# Usage:
#   pwsh -NoProfile -ExecutionPolicy Bypass -File tools/android-env/build-android.ps1
#   pwsh ... -Install           # build + `adb install -r` the debug APK
#   pwsh ... -Release           # assembleRelease (embedded JS bundle)
#   pwsh ... -Clean             # delete apps/mobile/android before prebuild
#   pwsh ... -Task :app:installDebug   # any explicit gradle task
param(
  [switch]$Install,
  [switch]$Release,
  [switch]$Clean,
  [string]$Task,
  [string]$SdkRoot = 'D:\dev\android-sdk',
  [string]$JdkRoot = 'D:\dev\jdk-17',
  [string]$GoExe = 'D:\dev\GoPath\1.26.5\bin\go.exe'
)
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$appRoot = Join-Path $repoRoot 'apps\mobile'
$releaseApk = if ($Task) { $Task -match '(^|:)assembleRelease$' } else { $Release -and -not $Install }
if ($releaseApk -or $null -ne $env:CETUS_PLATFORM_PRESET -or $null -ne $env:CETUS_PLATFORM_ENV_FILE -or
    $null -ne $env:EXPO_PUBLIC_PLATFORM_ORIGIN -or $null -ne $env:EXPO_PUBLIC_PLATFORM_ID) {
  if ($null -eq $env:CETUS_PLATFORM_PRESET) { $env:CETUS_PLATFORM_PRESET = 'managed' }
  if ($env:CETUS_PLATFORM_PRESET -ceq 'managed' -and $null -ne $env:CETUS_PLATFORM_ENV_FILE) {
    try { $platformLines = Get-Content -LiteralPath $env:CETUS_PLATFORM_ENV_FILE -Encoding utf8 }
    catch { throw 'Cannot read CETUS_PLATFORM_ENV_FILE' }
    foreach ($line in $platformLines) {
      if ($line -cmatch '^(EXPO_PUBLIC_PLATFORM_ORIGIN|EXPO_PUBLIC_PLATFORM_ID)=(.*)$' -and
          -not [Environment]::GetEnvironmentVariable($Matches[1])) {
        [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2])
      }
    }
  }
  $bundleCheck = Join-Path $PSScriptRoot 'check-platform-bundle.mjs'
  & node $bundleCheck
  if ($LASTEXITCODE -ne 0) { throw 'Invalid App platform configuration' }
  if ($env:CETUS_PLATFORM_PRESET -ceq 'none') { $env:EXPO_NO_DOTENV = '1' }
}

# Expo inlines this public label into the JS bundle used for acceptance builds.
$sourceRevision = git -C $repoRoot rev-parse --short=10 HEAD
if ($LASTEXITCODE -eq 0 -and $sourceRevision) {
  $buildStamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ')
  $env:EXPO_PUBLIC_CETUS_BUILD = "$sourceRevision-$buildStamp"
}

$env:JAVA_HOME = $JdkRoot
$env:ANDROID_HOME = $SdkRoot
$env:ANDROID_SDK_ROOT = $SdkRoot
$env:EXPO_NO_TELEMETRY = '1'
$env:PATH = "$JdkRoot\bin;$SdkRoot\platform-tools;$SdkRoot\cmdline-tools\latest\bin;$SdkRoot\cmake\3.22.1\bin;$env:PATH"

$shimPath = Join-Path $repoRoot '.tmp\p2-acceptance\native-realpath.cjs'
if (Test-Path $shimPath) {
  $shimForward = $shimPath.Replace('\', '/')
  $env:NODE_OPTIONS = "--require $shimForward"
  Write-Host "Injected Node realpath shim for pnpm junctions: $shimForward"
}

# Java/Gradle do not inherit HTTP_PROXY; pass it as JVM flags. Avoid "|" in values:
# gradlew.bat is a batch file and cmd treats it as a pipe.
$gradleProxy = ''
if ($env:HTTPS_PROXY -or $env:HTTP_PROXY) {
  $raw = if ($env:HTTPS_PROXY) { $env:HTTPS_PROXY } else { $env:HTTP_PROXY }
  try {
    $uri = [uri]$raw
    if ($uri.Host) {
      $gradleProxy = "-Dhttp.proxyHost=$($uri.Host) -Dhttp.proxyPort=$($uri.Port) -Dhttps.proxyHost=$($uri.Host) -Dhttps.proxyPort=$($uri.Port)"
    }
  } catch { Write-Host "WARN: cannot parse proxy '$raw'" }
}
if ($gradleProxy) {
  $env:GRADLE_OPTS = if ($env:GRADLE_OPTS) { "$env:GRADLE_OPTS $gradleProxy" } else { $gradleProxy }
  Write-Host "Gradle proxy flags: $gradleProxy"
}

if ($Clean) {
  $androidDir = Join-Path $appRoot 'android'
  if (Test-Path $androidDir) { Remove-Item $androidDir -Recurse -Force }
}

# The native module consumes generated classes/JNI from this pinned source build.
& (Join-Path $PSScriptRoot 'build-tailnet.ps1') -GoExe $GoExe -SdkRoot $SdkRoot -JdkRoot $JdkRoot
if ($LASTEXITCODE -ne 0) { throw "tailnet SDK build failed ($LASTEXITCODE)" }

Push-Location $appRoot
try {
  Write-Host '=== expo prebuild ==='
  & pnpm exec expo prebuild --platform android --no-install
  if ($LASTEXITCODE -ne 0) { throw "expo prebuild failed ($LASTEXITCODE)" }

  Push-Location (Join-Path $appRoot 'android')
  try {
    $gradleTask = $Task
    if (-not $gradleTask) {
      if ($Install) { $gradleTask = ':app:installDebug' }
      elseif ($Release) { $gradleTask = ':app:assembleRelease' }
      else { $gradleTask = ':app:assembleDebug' }
    }
    Write-Host "=== gradlew $gradleTask ==="
    & .\gradlew.bat $gradleTask -x lint
    if ($LASTEXITCODE -ne 0) { throw "gradle $gradleTask failed ($LASTEXITCODE)" }

    if ($releaseApk) {
      $apk = Get-Item -LiteralPath 'app\build\outputs\apk\release\app-release.apk'
      & node $bundleCheck $apk.FullName
      if ($LASTEXITCODE -ne 0) { throw 'Release APK platform configuration check failed' }
    } else {
      $apk = Get-ChildItem 'app\build\outputs\apk\debug' -Filter '*.apk' -ErrorAction SilentlyContinue | Select-Object -First 1
    }
    if ($apk) { Write-Host "APK: $($apk.FullName) ($([math]::Round($apk.Length / 1MB, 1)) MB)" }
  } finally { Pop-Location }
} finally { Pop-Location }
