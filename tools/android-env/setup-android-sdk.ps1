# Bootstrap a portable Android SDK + JDK 17 for emulator verification (no admin required).
# Idempotent: existing JDK / command-line-tools are reused.
#
# Usage:
#   pwsh -NoProfile -ExecutionPolicy Bypass -File tools/android-env/setup-android-sdk.ps1
#   pwsh ... -SdkRoot D:\dev\android-sdk -JdkRoot D:\dev\jdk-17 -AvdName dsh_p2
# Versions are pinned to what the project actually builds against:
#   apps/mobile/android (generated) / expo SDK 58 + RN 0.88 -> compileSdk 37,
#   build-tools 37.0.0, NDK 27.1.12297006.
param(
  [string]$SdkRoot = 'D:\dev\android-sdk',
  [string]$JdkRoot = 'D:\dev\jdk-17',
  [string]$AvdName = 'dsh_p2',
  [string]$SystemImage = 'system-images;android-36;google_apis;x86_64',
  [string]$Platform = 'platforms;android-37',
  [string]$BuildTools = 'build-tools;37.0.0',
  # NDK is optional to install (RN builds using prebuilt .so only need it when a
  # native module compiles C++); it is checked when present so a broken install
  # cannot pass silently.
  [string]$Ndk = 'ndk;27.1.12297006',
  [switch]$SkipNdk,
  [switch]$SkipEmulator
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$workDir = Join-Path $repoRoot '.tmp\android-env'
New-Item -ItemType Directory -Force -Path $workDir | Out-Null
$log = Join-Path $workDir 'setup.log'
function Log($message) {
  $line = "[$(Get-Date -Format o)] $message"
  Add-Content -Path $log -Value $line
  Write-Host $line
}

$proxy = $null
if ($env:HTTPS_PROXY -or $env:HTTP_PROXY) {
  $raw = if ($env:HTTPS_PROXY) { $env:HTTPS_PROXY } else { $env:HTTP_PROXY }
  try {
    $uri = [uri]$raw
    if ($uri.Host) { $proxy = @{ host = $uri.Host; port = $uri.Port } }
  } catch { Log "WARN: cannot parse proxy '$raw'" }
}
function Set-JavaProxyEnv() {
  if ($null -eq $proxy) { return }
  $opts = "-Dhttp.proxyHost=$($proxy.host) -Dhttp.proxyPort=$($proxy.port) -Dhttps.proxyHost=$($proxy.host) -Dhttps.proxyPort=$($proxy.port)"
  $env:JAVA_OPTS = if ($env:JAVA_OPTS) { "$env:JAVA_OPTS $opts" } else { $opts }
  Log "Using Java proxy $($proxy.host):$($proxy.port) for downloads"
}

New-Item -ItemType Directory -Force -Path $SdkRoot | Out-Null

# 1) JDK 17 (Temurin portable zip)
$javaExe = Join-Path $JdkRoot 'bin\java.exe'
if (-not (Test-Path $javaExe)) {
  Log 'Downloading Temurin JDK 17...'
  $jdkZip = Join-Path $workDir 'jdk17.zip'
  Invoke-WebRequest -Uri 'https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jdk/hotspot/normal/eclipse?project=jdk' -OutFile $jdkZip -UseBasicParsing
  $extract = Join-Path $workDir 'jdk17-extract'
  if (Test-Path $extract) { Remove-Item $extract -Recurse -Force }
  Expand-Archive -Path $jdkZip -DestinationPath $extract -Force
  $inner = Get-ChildItem $extract -Directory | Select-Object -First 1
  if (Test-Path $JdkRoot) { Remove-Item $JdkRoot -Recurse -Force }
  Move-Item $inner.FullName $JdkRoot
  Remove-Item $extract -Recurse -Force
} else { Log "JDK already present: $JdkRoot" }
& $javaExe -version 2>&1 | ForEach-Object { Log "java: $_" }

# 2) Android command-line tools
$sdkmanager = Join-Path $SdkRoot 'cmdline-tools\latest\bin\sdkmanager.bat'
if (-not (Test-Path $sdkmanager)) {
  $candidates = @(
    'https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip',
    'https://dl.google.com/android/repository/commandlinetools-win-12266719_latest.zip'
  )
  $zip = Join-Path $workDir 'cmdline-tools.zip'
  $downloaded = $false
  foreach ($url in $candidates) {
    try { Log "Trying cmdline-tools: $url"; Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing; $downloaded = $true; break }
    catch { Log "Failed $url : $($_.Exception.Message)" }
  }
  if (-not $downloaded) { throw 'Could not download Android commandline-tools' }
  $extract = Join-Path $workDir 'cmdline-tools-extract'
  if (Test-Path $extract) { Remove-Item $extract -Recurse -Force }
  Expand-Archive -Path $zip -DestinationPath $extract -Force
  New-Item -ItemType Directory -Force -Path (Join-Path $SdkRoot 'cmdline-tools') | Out-Null
  $latest = Join-Path $SdkRoot 'cmdline-tools\latest'
  if (Test-Path $latest) { Remove-Item $latest -Recurse -Force }
  Move-Item (Join-Path $extract 'cmdline-tools') $latest
  Remove-Item $extract -Recurse -Force
} else { Log 'cmdline-tools already present' }

$env:JAVA_HOME = $JdkRoot
$env:ANDROID_HOME = $SdkRoot
$env:ANDROID_SDK_ROOT = $SdkRoot
$env:PATH = "$JdkRoot\bin;$SdkRoot\platform-tools;$SdkRoot\cmdline-tools\latest\bin;$env:PATH"
Set-JavaProxyEnv

# 3) Licenses + packages
Log 'Accepting SDK licenses...'
$yes = (1..40 | ForEach-Object { 'y' }) -join "`n"
$yes | & $sdkmanager --sdk_root=$SdkRoot --licenses 2>&1 | ForEach-Object { Log "lic: $_" }

$packages = @('platform-tools', $Platform, $BuildTools)
if (-not $SkipEmulator) { $packages += @('emulator', $SystemImage) }
if (-not $SkipNdk) { $packages += $Ndk }
foreach ($package in $packages) {
  Log "Installing $package ..."
  & $sdkmanager --sdk_root=$SdkRoot --install $package 2>&1 | ForEach-Object { Log "sdk: $_" }
  if ($LASTEXITCODE -ne 0) {
    # Do not swallow this: it used to log a WARN and keep going, so a machine
    # could finish "successfully" while missing compileSdk 37 / build-tools 37.
    throw "sdkmanager failed for '$package' (exit $LASTEXITCODE); see $log"
  }
}

# Verify the packages the Gradle build actually requires are on disk. The
# directory layout is the SDK-manager contract:
#   platforms/android-37/  build-tools/37.0.0/  ndk/27.1.12297006/
function Assert-SdkPackage([string]$package, [string]$relativePath) {
  $full = Join-Path $SdkRoot $relativePath
  if (-not (Test-Path $full)) { return $false }
  Log "verified $package at $full"
  return $true
}
$missing = @()
if (-not (Assert-SdkPackage $Platform 'platforms\android-37')) { $missing += "$Platform (platforms/android-37)" }
if (-not (Assert-SdkPackage $BuildTools 'build-tools\37.0.0')) { $missing += "$BuildTools (build-tools/37.0.0)" }
if (-not $SkipNdk) {
  if (-not (Assert-SdkPackage $Ndk 'ndk\27.1.12297006')) { $missing += "$Ndk (ndk/27.1.12297006)" }
}
if ($missing.Count -gt 0) {
  Log ('ERROR: required Android SDK packages are missing: ' + ($missing -join ', '))
  [Console]::Error.WriteLine('required Android SDK packages are missing: ' + ($missing -join ', '))
  exit 1
}

# 4) AVD
if (-not $SkipEmulator) {
  $avdmanager = Join-Path $SdkRoot 'cmdline-tools\latest\bin\avdmanager.bat'
  $existing = & $avdmanager list avd 2>&1 | Out-String
  if ($existing -notmatch [regex]::Escape($AvdName)) {
    Log "Creating AVD $AvdName ..."
    'no' | & $avdmanager create avd -n $AvdName -k $SystemImage -d pixel_7 --force 2>&1 | ForEach-Object { Log "avd: $_" }
  } else { Log "AVD $AvdName already exists" }
} else { Log "Skipping AVD creation (-SkipEmulator)" }

Log 'DONE'
& $sdkmanager --sdk_root=$SdkRoot --list_installed 2>&1 | ForEach-Object { Log "installed: $_" }
