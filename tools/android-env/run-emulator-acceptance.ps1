# P2 emulator acceptance driver.
#
# Starts a real DSH + mobile bridge, pairs the installed App through the real
# bridge admin API, launches the App with a `dshmobile://selftest` deep link
# (one base64url `cfg` token), captures the in-App self-test rows from logcat,
# and optionally triggers a host-side revocation.
#
# Usage:
#   pwsh -NoProfile -ExecutionPolicy Bypass -File tools/android-env/run-emulator-acceptance.ps1 -Mode basic
#   pwsh ... -Mode reconnect -SkipInstall
#   pwsh ... -Mode revoke -SkipInstall
#   pwsh ... -Mode dual-host -SkipInstall
#   pwsh ... -Mode basic -Build          # build the debug APK first
#
# Evidence goes to .tmp/android-env/acceptance-<mode>/ (logcat.txt, result.json,
# screenshots, dsh logs). Everything started here is stopped again and the
# ports are checked before the script returns.
param(
  [ValidateSet('basic', 'reconnect', 'revoke', 'dual-host', 'pin-negative')]
  [string]$Mode = 'basic',
  [string]$SdkRoot = 'D:\dev\android-sdk',
  [string]$JdkRoot = 'D:\dev\jdk-17',
  [int]$DshPort = 3999,
  [int]$BridgePort = 3780,
  [int]$AdminPort = 3781,
  [int]$DshPort2 = 3998,
  [int]$BridgePort2 = 3788,
  [int]$AdminPort2 = 3789,
  [int]$MetroPort = 8081,
  [string]$Apk = '',
  [int]$TimeoutSec = 420,
  [switch]$SkipInstall,
  [switch]$Build,
  [switch]$Keep,
  [switch]$KeepAppData,
  [switch]$AllowBusyPorts
)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$workDir = Join-Path $repoRoot ('.tmp/android-env/acceptance-' + $Mode)
New-Item -ItemType Directory -Force -Path $workDir | Out-Null
# Bridge state persists TLS material + bindings + pairing codes; start from a
# clean data dir so each acceptance run pairs fresh (otherwise a stale binding
# list can target an already-revoked binding in the revoke scenario).
foreach ($label in @('a', 'b')) {
  $staleDataDir = Join-Path $workDir ('bridge-data-' + $label)
  if (Test-Path $staleDataDir) { Remove-Item $staleDataDir -Recurse -Force -ErrorAction SilentlyContinue }
}
$logPath = Join-Path $workDir 'acceptance.log'
function Log($message) {
  $line = "[$(Get-Date -Format o)] $message"
  Add-Content -Path $logPath -Value $line
  Write-Host $line
}
$env:JAVA_HOME = $JdkRoot
$env:ANDROID_HOME = $SdkRoot
$env:ANDROID_SDK_ROOT = $SdkRoot
$env:PATH = "$JdkRoot\bin;$SdkRoot\platform-tools;$env:PATH"
$adb = Join-Path $SdkRoot 'platform-tools\adb.exe'
$packageName = 'dev.dshmobile.app'
$activity = 'dev.dshmobile.app/.MainActivity'
$started = @{ dsh = @(); metroPid = $null }

function Get-MetroStatusText() {
  try {
    $response = Invoke-WebRequest -Uri "http://127.0.0.1:$MetroPort/status" -TimeoutSec 3 -UseBasicParsing
    if ($response.Content -is [byte[]]) { return [System.Text.Encoding]::UTF8.GetString($response.Content) }
    return [string]$response.Content
  } catch { return '' }
}
function Test-PortOpen([int]$Port) {
  $conn = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
  return $null -ne $conn
}
function Wait-PortClosed([int]$Port, [int]$TimeoutMs) {
  $deadline = (Get-Date).AddMilliseconds($TimeoutMs)
  while ((Get-Date) -lt $deadline) {
    if (-not (Test-PortOpen $Port)) { return $true }
    Start-Sleep -Milliseconds 200
  }
  return -not (Test-PortOpen $Port)
}
function Get-DshBin() {
  $candidates = @()
  if ($env:DSH_BIN) { $candidates += $env:DSH_BIN }
  if ($env:APPDATA) { $candidates += (Join-Path $env:APPDATA 'npm\node_modules\@deepseek-ai\dsh\lib\bin.js') }
  foreach ($candidate in $candidates) { if (Test-Path $candidate) { return $candidate } }
  throw 'cannot locate dsh lib/bin.js (set DSH_BIN)'
}
function Write-BridgePatch([string]$path, [int]$port, [int]$adminPort, [string]$dataDir, [string]$hostName) {
  $entry = (Join-Path $repoRoot 'packages/dsh-mobile-bridge/src/index.ts').Replace('\', '/')
  $data = $dataDir.Replace('\', '/')
  $lines = @(
    '- insert:',
    '    - id: dsh-mobile-bridge',
    ('      name: "' + $entry + '"'),
    '      config:',
    '        host: "127.0.0.1"',
    ('        port: ' + $port),
    '        adminHost: "127.0.0.1"',
    ('        adminPort: ' + $adminPort),
    ('        hostName: "' + $hostName + '"'),
    ('        dataDir: "' + $data + '"'),
    '        dshVersion: "0.2.1-rc.2"',
    '        maxMessages: 50'
  )
  Set-Content -Path $path -Value ($lines -join "`n") -Encoding utf8NoBOM
}
function Start-Host([string]$label, [int]$dshPort, [int]$bridgePort, [int]$adminPort) {
  $dataDir = Join-Path $workDir ('bridge-data-' + $label)
  $patchPath = Join-Path $workDir ('bridge-' + $label + '.patch.yml')
  Write-BridgePatch -path $patchPath -port $bridgePort -adminPort $adminPort -dataDir $dataDir -hostName ('P2 Emulator ' + $label)
  $outLog = Join-Path $workDir ('dsh-' + $label + '-stdout.log')
  $errLog = Join-Path $workDir ('dsh-' + $label + '-stderr.log')
  $dshBin = Get-DshBin
  # A wrapper shell removes the DSH_* variables the parent `dsh` process exports
  # to child tools (same hygiene as tools/bridge-probe) and keeps a single process
  # tree so taskkill /T also stops the dsh server.
  $wrapper = "Remove-Item Env:DSH_WEB_URL,Env:DSH_SESSION_ID,Env:DSH_SHELL,Env:DSH_PROFILE,Env:DSH_PROFILE_DIR -ErrorAction SilentlyContinue; " +
    "`$env:NO_COLOR='1'; & node '$dshBin' --profile web --patch '$patchPath' --port $dshPort --no-open"
  $child = Start-Process -FilePath 'pwsh' -ArgumentList @('-NoProfile', '-Command', $wrapper) `
    -PassThru -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog
  if ($null -eq $child) { throw "failed to start dsh for $label" }
  $started.dsh += $child.Id
  Log "dsh[$label] started pid=$($child.Id) dshPort=$dshPort bridgePort=$bridgePort adminPort=$adminPort"
  $admin = "http://127.0.0.1:$adminPort/admin"
  $deadline = (Get-Date).AddSeconds(150)
  $info = $null
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 2
    try { $info = Invoke-RestMethod -Uri "$admin/info" -TimeoutSec 5; break } catch { }
  }
  if ($null -eq $info) { throw "dsh[$label] admin API did not become ready" }
  $pair = Invoke-RestMethod -Uri "$admin/pair/new" -TimeoutSec 5
  Log "host[$label] ready hostId=$($info.host.hostId) pairCodeIssued=$($pair.code)"
  return [pscustomobject]@{ label = $label; admin = $admin; info = $info; pair = $pair; pid = $child.Id }
}
function Stop-StartedProcesses() {
  foreach ($pidValue in $started.dsh) {
    try { & taskkill /PID "$pidValue" /T /F *> $null } catch { }
  }
  if ($null -ne $started.metroPid) {
    try { & taskkill /PID "$($started.metroPid)" /T /F *> $null } catch { }
  }
}
function Base64Url([string]$text) {
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($text)
  return [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}
# Flip the last character of the certificate SPKI fingerprint inside the pairing
# URI; the App must then reject the bridge certificate at the TLS layer and must
# not send any device identity byte (pair/claim never reaches the bridge).
function Corrupt-PairingFingerprint([string]$pairingUri) {
  $match = [regex]::Match($pairingUri, '(?<=[?&]fp=)([A-Za-z0-9_-]+)')
  if (-not $match.Success) { throw 'pairing URI has no fp parameter' }
  $fp = $match.Groups[1].Value
  $last = $fp.Substring($fp.Length - 1, 1)
  $replacement = if ($last -eq 'A') { 'B' } else { 'A' }
  $badFp = $fp.Substring(0, $fp.Length - 1) + $replacement
  return $pairingUri.Substring(0, $match.Index) + $badFp + $pairingUri.Substring($match.Index + $fp.Length)
}
function Get-AdminBindingCount([string]$adminBase) {
  try {
    $response = Invoke-RestMethod -Uri ($adminBase + '/bindings') -TimeoutSec 5
    if ($response.PSObject.Properties.Name -contains 'items') { return @($response.items).Count }
    if ($response -is [System.Array]) { return @($response).Count }
    return 0
  } catch { return -1 }
}
function Get-LogcatLines() {
  $raw = & $adb -s emulator-5554 logcat -d 2>&1 | Out-String
  return ($raw -split "`r?`n") | Where-Object { $_ -match '\[selftest\]' }
}

# ---------------------------------------------------------------------------
# preflight
# ---------------------------------------------------------------------------
if (-not $AllowBusyPorts) {
  foreach ($port in @($DshPort, $BridgePort, $AdminPort) + $(if ($Mode -eq 'dual-host') { @($DshPort2, $BridgePort2, $AdminPort2) } else { @() })) {
    if (Test-PortOpen $port) { throw "port $port is already in use; stop the previous run or pass -AllowBusyPorts" }
  }
}
& $adb start-server 2>&1 | Out-Null
$devices = (& $adb devices) -join "`n"
if ($devices -notmatch 'emulator-5554\s+device') { throw 'emulator-5554 is not online (start tools/android-env/start-emulator.ps1 first)' }
Log 'emulator-5554 online'

if ($Build) {
  Log 'building debug APK (build-android.ps1)'
  & pwsh -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repoRoot 'tools/android-env/build-android.ps1')
  if ($LASTEXITCODE -ne 0) { throw 'debug APK build failed' }
}
if ($Apk -eq '') { $Apk = Join-Path $repoRoot 'apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk' }
if (-not (Test-Path $Apk)) { throw "APK not found: $Apk (build it with -Build)" }

# ---------------------------------------------------------------------------
# hosts
# ---------------------------------------------------------------------------
try {
  $hostA = Start-Host -label 'a' -dshPort $DshPort -bridgePort $BridgePort -adminPort $AdminPort
  $hostB = $null
  if ($Mode -eq 'dual-host') {
    $hostB = Start-Host -label 'b' -dshPort $DshPort2 -bridgePort $BridgePort2 -adminPort $AdminPort2
  }

  # The bridge binds loopback (protocol.md §2.2 allows a concrete LAN IP; for an
  # emulator we keep loopback and forward it into the guest with `adb reverse`).
  # The QR payload therefore carries wss://127.0.0.1:<bridgePort>/mobile/v1,
  # which resolves inside the emulator exactly like it would on a real phone
  # talking to the LAN IP. Real Wi-Fi/AP isolation stays a ⏳ device item.
  & $adb -s emulator-5554 reverse "tcp:$BridgePort" "tcp:$BridgePort" 2>&1 | Out-Null
  Log "adb reverse tcp:$BridgePort -> host bridge"
  if ($null -ne $hostB) {
    & $adb -s emulator-5554 reverse "tcp:$BridgePort2" "tcp:$BridgePort2" 2>&1 | Out-Null
    Log "adb reverse tcp:$BridgePort2 -> host bridge B"
  }

  # -------------------------------------------------------------------------
  # metro (debug build loads the JS bundle from Metro via `adb reverse`)
  # -------------------------------------------------------------------------
  $metroReady = $false
  for ($probe = 0; $probe -lt 10; $probe += 1) {
    if ((Get-MetroStatusText) -match 'packager-status:running') { $metroReady = $true; break }
    Start-Sleep -Seconds 1
  }
  if ($metroReady) {
    Log 'reusing existing Metro'
  } elseif (Test-PortOpen $MetroPort) {
    # Something is listening on the Metro port but did not answer /status (e.g.
    # a just-started Metro). Do not start a second server on the same port.
    Log "port $MetroPort is busy; assuming Metro is starting and continuing"
  } else {
    Log "starting Metro on port $MetroPort"
    $metroOut = Join-Path $workDir 'metro.log'
    $env:CI = '1'
    $metro = Start-Process -FilePath 'pwsh' -ArgumentList @('-NoProfile', '-Command', "cd '$repoRoot'; pnpm --filter @dsh-mobile/mobile exec expo start --port $MetroPort --offline *> '$metroOut'") `
      -PassThru -WindowStyle Hidden
    $started.metroPid = $metro.Id
    $deadline = (Get-Date).AddSeconds(150)
    $ok = $false
    while ((Get-Date) -lt $deadline) {
      Start-Sleep -Seconds 2
      if ((Get-MetroStatusText) -match 'packager-status:running') { $ok = $true; break }
    }
    if (-not $ok) { throw "Metro did not become ready; see $metroOut" }
    Log 'Metro ready'
  }
  & $adb -s emulator-5554 reverse "tcp:$MetroPort" "tcp:$MetroPort" 2>&1 | Out-Null

  # -------------------------------------------------------------------------
  # install + launch with the self-test deep link
  # -------------------------------------------------------------------------
  if (-not $SkipInstall) {
    Log "installing $Apk"
    $install = & $adb -s emulator-5554 install -r "$Apk" 2>&1 | Out-String
    Log ("adb install: " + ($install.Trim() -replace "`r?`n", ' '))
    if ($install -notmatch 'Success') { throw "adb install failed: $install" }
  }
  # Deterministic runs: clear saved host bindings/device identity unless asked to
  # keep them (R3-style "reopen the app" checks can pass -KeepAppData).
  if (-not $KeepAppData) {
    & $adb -s emulator-5554 shell pm clear $packageName 2>&1 | Out-Null
    Log "cleared app data (pm clear $packageName): fresh device identity + empty host list"
  }
  $cfg = [ordered]@{ mode = $Mode; pairUri = $hostA.pair.pairingUri; marker = ('P2-' + $Mode.ToUpper() + '-' + (Get-Date -Format 'HHmmss')) }
  if ($Mode -eq 'pin-negative') {
    # Pair with a corrupted pin; the App must abort in the TLS layer.
    $cfg.mode = 'basic'
    $cfg.pairUri = Corrupt-PairingFingerprint $hostA.pair.pairingUri
    Log 'pin-negative: pairing URI carries a corrupted TLS SPKI fingerprint (last character flipped)'
  }
  if ($null -ne $hostB) { $cfg.uri2 = $hostB.pair.pairingUri }
  $cfgToken = Base64Url ($cfg | ConvertTo-Json -Compress)
  $deepLink = "dshmobile://selftest?cfg=$cfgToken"
  & $adb -s emulator-5554 logcat -c 2>&1 | Out-Null
  & $adb -s emulator-5554 shell am force-stop $packageName 2>&1 | Out-Null
  Start-Sleep -Milliseconds 500
  Log "launching App: mode=$Mode"
  $launch = & $adb -s emulator-5554 shell am start -W -n $activity -a android.intent.action.VIEW -d $deepLink 2>&1 | Out-String
  Log ("am start: " + ($launch.Trim() -replace "`r?`n", ' '))

  # -------------------------------------------------------------------------
  # watch logcat for self-test rows
  # -------------------------------------------------------------------------
  $rows = [System.Collections.Generic.List[string]]::new()
  $revoked = $false
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  $summary = $null
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 2
    $lines = Get-LogcatLines
    foreach ($line in $lines) {
      if (-not $rows.Contains($line)) {
        $rows.Add($line)
        Log ("selftest: " + ($line -replace '.*\[selftest\]', ''))
      }
    }
    if (-not $revoked -and ($rows -join "`n") -match 'revoke\.waiting') {
      $bindings = Invoke-RestMethod -Uri ($hostA.admin + '/bindings') -TimeoutSec 5
      $bindingId = $null
      if ($bindings -is [System.Array]) { $bindingId = ($bindings | Select-Object -First 1).bindingId }
      elseif ($bindings.PSObject.Properties.Name -contains 'items') { $bindingId = ($bindings.items | Select-Object -First 1).bindingId }
      elseif ($bindings.PSObject.Properties.Name -contains 'bindings') { $bindingId = ($bindings.bindings | Select-Object -First 1).bindingId }
      if ($null -eq $bindingId) { $bindingId = ($rows -join "`n" | Select-String -Pattern 'binding=(b_[0-9a-f]+)' | Select-Object -First 1).Matches.Groups[1].Value }
      if ($null -ne $bindingId) {
        Log "host-side revoke via $($hostA.admin)/revoke bindingId=$bindingId"
        $body = @{ bindingId = $bindingId } | ConvertTo-Json -Compress
        Invoke-RestMethod -Uri ($hostA.admin + '/revoke') -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 10 | Out-Null
        $revoked = $true
      }
    }
    $summaryIndex = -1
    for ($index = 0; $index -lt $rows.Count; $index += 1) {
      if ($rows[$index] -match '\[selftest\] SUMMARY mode=') { $summaryIndex = $index }
    }
    if ($summaryIndex -ge 0) {
      # The UI store runs a small follow-up self check after ours; keep only the
      # rows that belong to this acceptance run (up to and including its SUMMARY).
      $kept = [System.Collections.Generic.List[string]]::new()
      for ($index = 0; $index -le $summaryIndex; $index += 1) { $kept.Add($rows[$index]) }
      $rows = $kept
      $summary = $rows[$summaryIndex]
      break
    }
  }
  & $adb -s emulator-5554 exec-out screencap -p > (Join-Path $workDir 'final-screen.png') 2>$null
  $logcat = & $adb -s emulator-5554 logcat -d 2>&1 | Out-String
  Set-Content -Path (Join-Path $workDir 'logcat.txt') -Value $logcat -Encoding utf8NoBOM
  Set-Content -Path (Join-Path $workDir 'selftest-rows.txt') -Value ($rows -join "`n") -Encoding utf8NoBOM

  $pass = 0; $fail = 0; $skip = 0
  foreach ($line in $rows) {
    if ($line -match '\bPASS\b') { $pass += 1 }
    elseif ($line -match '\bFAIL\b') { $fail += 1 }
    elseif ($line -match '\bSKIP\b') { $skip += 1 }
  }
  if ($Mode -eq 'pin-negative') {
    # This mode expects a *failed* pairing: PASS means the App rejected the
    # corrupted pin and the bridge created no binding / saw no claim.
    $pinRejected = @($rows | Where-Object { $_ -match 'TLS SPKI pin mismatch|tls-pin|pin mismatch|证书指纹不匹配|auth/tls-pin-mismatch' }).Count -gt 0
    $bindingCount = Get-AdminBindingCount $hostA.admin
    $dshLog = Get-Content (Join-Path $workDir 'dsh-a-stdout.log') -Raw -ErrorAction SilentlyContinue
    $claimSeen = $dshLog -match 'pair/claim|pairing claim|claim device'
    $ok = $pinRejected -and ($bindingCount -eq 0) -and (-not $claimSeen)
    $result = [ordered]@{
      mode = 'pin-negative'
      pinRejected = $pinRejected
      bindingCount = $bindingCount
      claimReachedBridge = $claimSeen
      expected = 'TLS pin mismatch aborts before any device identity byte; no binding created'
      ok = $ok
      rows = $rows
      evidence = $workDir
    }
    Set-Content -Path (Join-Path $workDir 'result.json') -Value ($result | ConvertTo-Json -Depth 5) -Encoding utf8NoBOM
    Log ("pin-negative result: pinRejected=$pinRejected bindingCount=$bindingCount claimReachedBridge=$claimSeen ok=$ok")
    if (-not $ok) { exit 1 }
    if (-not $Keep) { & $adb -s emulator-5554 reverse --remove-all 2>&1 | Out-Null }
    exit 0
  }
  $result = [ordered]@{ mode = $Mode; summary = $summary; pass = $pass; fail = $fail; skip = $skip; rows = $rows; evidence = $workDir }
  Set-Content -Path (Join-Path $workDir 'result.json') -Value ($result | ConvertTo-Json -Depth 5) -Encoding utf8NoBOM
  Log ("acceptance result: pass=$pass fail=$fail skip=$skip summary=" + $summary)
  if ($null -eq $summary) { throw "self-test did not complete within ${TimeoutSec}s (see $workDir)" }
  if ($fail -gt 0) { exit 1 }
  exit 0
} finally {
  if (-not $Keep) { Stop-StartedProcesses }
  Start-Sleep -Seconds 1
  $portsOpen = @()
  foreach ($port in @($DshPort, $BridgePort, $AdminPort) + $(if ($Mode -eq 'dual-host') { @($DshPort2, $BridgePort2, $AdminPort2) } else { @() })) {
    if (Test-PortOpen $port) { $portsOpen += $port }
  }
  if ($portsOpen.Count -eq 0) { Log 'cleanup: all acceptance ports released' } else { Log ('cleanup: ports still open: ' + ($portsOpen -join ',')) }
  if (-not $Keep) { & $adb -s emulator-5554 reverse --remove-all 2>&1 | Out-Null }
}
