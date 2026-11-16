# Build the pinned userspace tailnet AAR without starting a node or installing an APK.
# From the repository root: pwsh -File tools/android-env/build-tailnet.ps1
param(
  [string]$GoExe = 'D:\dev\GoPath\1.26.5\bin\go.exe',
  [string]$SdkRoot = 'D:\dev\android-sdk',
  [string]$JdkRoot = 'D:\dev\jdk-17',
  [string]$GoProxy = 'https://goproxy.cn,direct',
  [switch]$SkipTests
)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$moduleRoot = Join-Path $repoRoot 'apps\mobile\modules\cetus-tailnet-go'
$cacheRoot = Join-Path $repoRoot '.tmp\tailscale-build'
$outputDir = Join-Path $moduleRoot 'android\build\outputs'
$toolDir = Join-Path $cacheRoot 'tools'
$ndkRoot = Join-Path $SdkRoot 'ndk\27.1.12297006'

foreach ($required in @($GoExe, "$JdkRoot\bin\javac.exe", "$JdkRoot\bin\jar.exe", "$ndkRoot\source.properties")) {
  if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "Missing build prerequisite: $required" }
}
$javaRelease = Get-Content -LiteralPath (Join-Path $JdkRoot 'release') -Raw
if ($javaRelease -notmatch 'JAVA_VERSION="17\.') { throw 'Tailnet AAR requires JDK 17.' }
$ndkRelease = Get-Content -LiteralPath (Join-Path $ndkRoot 'source.properties') -Raw
if ($ndkRelease -notmatch 'Pkg\.Revision\s*=\s*27\.1\.12297006') { throw 'Tailnet AAR requires NDK 27.1.12297006.' }
if (-not (Test-Path -LiteralPath (Join-Path $SdkRoot 'platforms'))) { throw 'Android SDK platforms are missing.' }

$env:JAVA_HOME = $JdkRoot
$env:ANDROID_HOME = $SdkRoot
$env:ANDROID_SDK_ROOT = $SdkRoot
$env:ANDROID_NDK_HOME = $ndkRoot
$env:GOTOOLCHAIN = 'go1.27.4'
$env:GOPROXY = $GoProxy
$env:GOPATH = Join-Path $cacheRoot 'gopath'
$env:GOMODCACHE = Join-Path $cacheRoot 'modcache'
$env:GOCACHE = Join-Path $cacheRoot 'gocache'
$env:GOBIN = $toolDir
$env:GOWORK = 'off'
$env:PATH = "$toolDir;$(Split-Path -Parent $GoExe);$JdkRoot\bin;$env:PATH"
New-Item -ItemType Directory -Force -Path $toolDir, $outputDir | Out-Null

Push-Location $moduleRoot
try {
  # Exact GOTOOLCHAIN selects this toolchain (Go validates the downloaded binary).
  # No @latest, global installs, gomobile init, or mutable dependency resolution.
  & $GoExe version
  if ($LASTEXITCODE -ne 0) { throw 'Pinned Go 1.27.4 toolchain is unavailable.' }
  & $GoExe mod download
  if ($LASTEXITCODE -ne 0) { throw 'Locked Go dependency download failed.' }
  & $GoExe mod verify
  if ($LASTEXITCODE -ne 0) { throw 'Go dependency verification failed.' }
  if (-not $SkipTests) {
    & $GoExe test '-mod=readonly' '-timeout=120s' './...'
    if ($LASTEXITCODE -ne 0) { throw 'Offline tailnet lifecycle/route tests failed.' }
  }
  & $GoExe build '-mod=readonly' '-trimpath' '-o' "$toolDir\gobind.exe" 'golang.org/x/mobile/cmd/gobind'
  if ($LASTEXITCODE -ne 0) { throw 'Pinned gobind build failed.' }
  & $GoExe build '-mod=readonly' '-trimpath' '-o' "$toolDir\gomobile.exe" 'golang.org/x/mobile/cmd/gomobile'
  if ($LASTEXITCODE -ne 0) { throw 'Pinned gomobile build failed.' }
  $aarPath = Join-Path $outputDir 'cetus-tailnet.aar'
  & "$toolDir\gomobile.exe" bind '-target=android/arm64,android/amd64' '-androidapi=24' '-javapkg=dev.cetus.tailnet' '-trimpath' '-ldflags=-s -w -extldflags=-Wl,-z,max-page-size=16384' '-o' $aarPath '.'
  if ($LASTEXITCODE -ne 0) { throw 'Tailnet Android AAR build failed.' }
  if (-not (Test-Path -LiteralPath $aarPath -PathType Leaf)) { throw 'gomobile returned without producing the AAR.' }
  # Android devices with 16 KiB pages require aligned ELF LOAD segments, not only ZIP entries.
  $archive = [System.IO.Compression.ZipFile]::OpenRead($aarPath)
  try {
    foreach ($abi in @('arm64-v8a', 'x86_64')) {
      $entry = $archive.GetEntry("jni/$abi/libgojni.so")
      if (-not $entry) { throw "Missing native ABI: $abi" }
      $memory = [System.IO.MemoryStream]::new()
      $source = $entry.Open()
      try { $source.CopyTo($memory) } finally { $source.Dispose() }
      $reader = [System.IO.BinaryReader]::new($memory)
      try {
        $memory.Position = 0
        $magic = $reader.ReadBytes(6)
        if (($magic -join ',') -ne '127,69,76,70,2,1') { throw "Expected ELF64 little endian: $abi" }
        $memory.Position = 32
        $headerOffset = $reader.ReadUInt64()
        $memory.Position = 54
        $headerSize = $reader.ReadUInt16()
        $headerCount = $reader.ReadUInt16()
        $loadCount = 0
        for ($index = 0; $index -lt $headerCount; $index++) {
          $memory.Position = $headerOffset + $index * $headerSize
          if ($reader.ReadUInt32() -ne 1) { continue }
          $loadCount++
          $memory.Position = $headerOffset + $index * $headerSize + 8
          $offset = $reader.ReadUInt64()
          $address = $reader.ReadUInt64()
          $memory.Position = $headerOffset + $index * $headerSize + 48
          $alignment = $reader.ReadUInt64()
          if ($alignment -lt 16384 -or ($offset % 16384) -ne ($address % 16384)) {
            throw "ELF LOAD segment is not 16 KiB compatible: $abi"
          }
        }
        if ($loadCount -eq 0) { throw "ELF has no LOAD segments: $abi" }
      } finally { $reader.Dispose(); $memory.Dispose() }
    }
  } finally { $archive.Dispose() }
  Write-Host 'ELF LOAD alignment: arm64-v8a and x86_64 verified for 16 KiB pages'
  Write-Host "AAR: $aarPath"
  Write-Host 'ABIs: arm64-v8a, x86_64; Android min API 24; Java namespace dev.cetus.tailnet.tailnet'
} finally {
  Pop-Location
}
