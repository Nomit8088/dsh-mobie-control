# Start the emulator + Metro for live UI work on the new (Codex-style) front end.
#
# This is the "look at the app while you edit JS" loop, NOT the acceptance driver:
#   - the debug APK does not embed a JS bundle, so the UI is served by Metro;
#   - editing a .ts/.tsx file hot-reloads the running app;
#   - nothing is rebuilt, so native changes (modules/*, app.json plugins) still
#     need tools/android-env/build-android.ps1 -Install once.
#
# Usage:
#   pwsh -File tools/android-env/dev-ui.ps1                 # visible emulator window + Metro
#   pwsh -File tools/android-env/dev-ui.ps1 -Headless       # no window (CI / screenshots only)
#   pwsh -File tools/android-env/dev-ui.ps1 -SkipEmulator   # emulator already running
#   pwsh -File tools/android-env/dev-ui.ps1 -Install        # build+install APK first
#   pwsh -File tools/android-env/dev-ui.ps1 -Screenshot     # also capture .tmp/android-env/shots
#
# Ctrl+C stops Metro. The emulator keeps running; stop it with -Stop or
# `adb emu kill`.
param(
  [switch]$SkipEmulator,
  [switch]$Headless,
  [switch]$Install,
  [switch]$Screenshot,
  [switch]$Stop,
  [int]$MetroPort = 8081,
  [string]$AvdName = 'dsh_p2',
  [string]$SdkRoot = 'D:\dev\android-sdk',
  [string]$JdkRoot = 'D:\dev\jdk-17',
  [string]$Package = 'dev.dshmobile.app'
)
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$appRoot = Join-Path $repoRoot 'apps\mobile'
$adb = Join-Path $SdkRoot 'platform-tools\adb.exe'
$emulator = Join-Path $SdkRoot 'emulator\emulator.exe'

$env:JAVA_HOME = $JdkRoot
$env:ANDROID_HOME = $SdkRoot
$env:ANDROID_SDK_ROOT = $SdkRoot
$env:PATH = "$JdkRoot\bin;$SdkRoot\platform-tools;$SdkRoot\emulator;$env:PATH"
# `expo start` parses these with getenv(); an EMPTY value throws
# "GetEnv.NoBoolean: is not a boolean", so remove them instead of blanking.
Remove-Item Env:CI -ErrorAction SilentlyContinue
Remove-Item Env:NO_COLOR -ErrorAction SilentlyContinue
$env:EXPO_NO_TELEMETRY = '1'

if ($Stop) {
  & $adb -s 'emulator-5554' emu kill 2>&1 | Out-Null
  & $adb kill-server 2>&1 | Out-Null
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -match 'expo start|metro' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Write-Host 'Stopped emulator, adb server and Metro.'
  exit 0
}

# --- emulator -------------------------------------------------------------------------
# NOTE: do NOT test `adb get-state` output for the word "device". When the AVD is not
# running, adb prints `error: device 'emulator-5554' not found` — which contains
# "device" — so a substring match reports the emulator as running and the boot step is
# skipped. Ask `adb devices` for the actual device list and require state `device`.
function Test-EmulatorOnline {
  param([string]$Serial = 'emulator-5554')
  $lines = & $adb devices 2>&1
  foreach ($line in $lines) {
    if ($line -match ('^' + [regex]::Escape($Serial) + '\s+device\s*$')) { return $true }
  }
  return $false
}

if (-not $SkipEmulator) {
  if (-not (Test-EmulatorOnline)) {
    $mode = if ($Headless) { 'headless' } else { 'visible window' }
    Write-Host "Booting $AvdName ($mode)..."
    $bootArgs = @{
      AvdName  = $AvdName
      SdkRoot  = $SdkRoot
      JdkRoot  = $JdkRoot
    }
    if (-not $Headless) { $bootArgs['Windowed'] = $true }
    & pwsh -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'start-emulator.ps1') @bootArgs
    if ($LASTEXITCODE -ne 0) { throw 'Emulator failed to boot; see .tmp/android-env/emulator.*.log' }
    if (-not (Test-EmulatorOnline)) { throw 'Emulator reported booted but is not listed by `adb devices`.' }
    if (-not $Headless) {
      Write-Host ''
      Write-Host 'The emulator window should now be on your desktop.' -ForegroundColor Green
      Write-Host 'If you cannot see it, check the taskbar (it opens behind this terminal).'
      Write-Host ''
    }
  } else {
    Write-Host 'Emulator already running.'
    if (-not $Headless -and -not (Get-Process -Name 'qemu-system-x86_64' -ErrorAction SilentlyContinue)) {
      Write-Host 'NOTE: the running emulator is HEADLESS (no window).' -ForegroundColor Yellow
      Write-Host '  To get a visible window, restart it:' -ForegroundColor Yellow
      Write-Host '    pwsh -File tools/android-env/dev-ui.ps1 -Stop' -ForegroundColor Yellow
      Write-Host '    pwsh -File tools/android-env/dev-ui.ps1' -ForegroundColor Yellow
    }
  }
}

# --- optional build/install -----------------------------------------------------------
if ($Install) {
  Write-Host 'Building + installing the debug APK (native changes need this)...'
  & pwsh -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'build-android.ps1') `
    -Install -SdkRoot $SdkRoot -JdkRoot $JdkRoot
  if ($LASTEXITCODE -ne 0) { throw 'Build/install failed' }
}

$installed = (& $adb -s 'emulator-5554' shell pm list packages $Package 2>&1) -join ''
if ($installed -notmatch [regex]::Escape($Package)) {
  Write-Host ''
  Write-Host "STOP: $Package is not installed on emulator-5554."
  Write-Host 'Metro alone cannot do anything without the app, so this script stops here.'
  Write-Host ''
  Write-Host 'Build and install it once (takes a few minutes):'
  Write-Host '  pwsh -File tools/android-env/dev-ui.ps1 -Install'
  Write-Host ''
  Write-Host 'After that, this script starts Metro and your JS edits hot-reload.'
  exit 1
}

# --- Metro + port reverse --------------------------------------------------------------
# Replace any previous Metro on the same port so a stale bundle cannot be served.
$existing = Get-NetTCPConnection -LocalPort $MetroPort -State Listen -ErrorAction SilentlyContinue
foreach ($connection in $existing) {
  Write-Host "Stopping previous process on port $MetroPort (pid $($connection.OwningProcess))"
  Stop-Process -Id $connection.OwningProcess -Force -ErrorAction SilentlyContinue
}

Write-Host "Wiring adb reverse tcp:$MetroPort -> localhost:$MetroPort"
# `adb reverse` prints NOTHING on success (exit 0) and only writes to stderr on
# failure, so decide on the exit code and confirm via `reverse --list`. Testing the
# output for the port number would report every successful call as a failure.
$reverse = (& $adb -s 'emulator-5554' reverse "tcp:$MetroPort" "tcp:$MetroPort" 2>&1) -join ''
$reverseExit = $LASTEXITCODE
$reverseList = (& $adb -s 'emulator-5554' reverse --list 2>&1) -join "`n"
$reverseOk = ($reverseExit -eq 0) -and ($reverseList -match [regex]::Escape("tcp:$MetroPort"))
if (-not $reverseOk) {
  Write-Host "ERROR: adb reverse failed (exit $reverseExit): $reverse" -ForegroundColor Red
  Write-Host 'The app would load a stale bundle (or nothing). Fix the emulator connection first:'
  Write-Host '  adb devices        # emulator-5554 must be listed as "device"'
  exit 1
}

# IMPORTANT ORDERING: Metro must be listening BEFORE the app starts. The app fetches
# its bundle on launch and does not retry on its own, so starting it first produces the
# red "Unable to load script" screen even though adb reverse is correct.
# A background job brings Metro up, we wait for the port, then launch the app.
$metroLog = Join-Path $repoRoot '.tmp\android-env\metro-dev.log'
New-Item -ItemType Directory -Force -Path (Split-Path $metroLog) | Out-Null

Write-Host "Starting Metro on port $MetroPort..."
$metroJob = Start-Job -ScriptBlock {
  param($appRoot, $port, $logPath, $envJson)
  foreach ($pair in ($envJson | ConvertFrom-Json).PSObject.Properties) {
    Set-Item -Path ("Env:" + $pair.Name) -Value $pair.Value
  }
  Set-Location $appRoot
  & pnpm exec expo start --dev-client --port $port *>&1 | Out-File -FilePath $logPath -Encoding utf8
} -ArgumentList $appRoot, $MetroPort, $metroLog, (ConvertTo-Json @{
  PATH             = $env:PATH
  JAVA_HOME        = $env:JAVA_HOME
  ANDROID_HOME     = $env:ANDROID_HOME
  ANDROID_SDK_ROOT = $env:ANDROID_SDK_ROOT
  EXPO_NO_TELEMETRY = $env:EXPO_NO_TELEMETRY
})

# Wait for Metro to actually accept connections (up to ~120s; first bundle can be slow).
$ready = $false
$deadline = (Get-Date).AddSeconds(120)
while ((Get-Date) -lt $deadline) {
  if (Test-NetConnection -ComputerName '127.0.0.1' -Port $MetroPort -InformationLevel Quiet -WarningAction SilentlyContinue) {
    $ready = $true
    break
  }
  Start-Sleep -Seconds 2
}
if (-not $ready) {
  Write-Host "ERROR: Metro did not start listening on $MetroPort within 120s." -ForegroundColor Red
  if (Test-Path $metroLog) { Get-Content $metroLog -Tail 25 }
  Stop-Job $metroJob -ErrorAction SilentlyContinue
  Remove-Job $metroJob -Force -ErrorAction SilentlyContinue
  exit 1
}
Write-Host "Metro is listening on $MetroPort."

# Now launch the app: the bundle is reachable, so it loads the first try.
Write-Host "Launching $Package..."
& $adb -s 'emulator-5554' shell am force-stop $Package 2>&1 | Out-Null
$launched = (& $adb -s 'emulator-5554' shell am start -n "$Package/.MainActivity" 2>&1) -join ''
if ($launched -notmatch 'Starting') {
  Write-Host "WARNING: could not start the activity: $launched"
}

if ($Screenshot) {
  $shots = Join-Path $repoRoot '.tmp\android-env\shots'
  New-Item -ItemType Directory -Force -Path $shots | Out-Null
  Start-Process -FilePath 'pwsh' -WindowStyle Hidden -ArgumentList @(
    '-NoProfile', '-Command',
    "Start-Sleep -Seconds 30; & '$adb' -s emulator-5554 exec-out screencap -p > '$shots\ui.png'"
  ) | Out-Null
  Write-Host "Screenshot will be written to $shots\ui.png (after the bundle loads)"
}

Write-Host ''
Write-Host '=== Metro is running (Ctrl+C to stop) ==='
Write-Host "Logs: $metroLog"
Write-Host 'Edit any file under apps/mobile/src and the running app hot-reloads.'
Write-Host '(The QR code in the Metro log is for a physical phone; the emulator'
Write-Host ' already has the app running and uses adb reverse, so you can ignore it.)'
Write-Host ''

try {
  # Stream new Metro log lines as they appear. Tracking how many lines were already
  # printed avoids re-printing the same tail on every poll.
  $printed = 0
  if (Test-Path $metroLog) {
    $initial = @(Get-Content $metroLog -ErrorAction SilentlyContinue)
    $initial | Select-Object -Last 5 | ForEach-Object { Write-Host "| $_" }
    $printed = $initial.Count
  }
  while ($true) {
    Wait-Job $metroJob -Timeout 2 | Out-Null
    if ($metroJob.State -in 'Completed', 'Failed', 'Stopped') { break }
    if (Test-Path $metroLog) {
      $all = @(Get-Content $metroLog -ErrorAction SilentlyContinue)
      if ($all.Count -gt $printed) {
        $all[$printed..($all.Count - 1)] | ForEach-Object { Write-Host "| $_" }
        $printed = $all.Count
      }
    }
  }
  Receive-Job $metroJob -ErrorAction SilentlyContinue | Out-Host
} finally {
  Stop-Job $metroJob -ErrorAction SilentlyContinue
  Remove-Job $metroJob -Force -ErrorAction SilentlyContinue
  Write-Host 'Metro stopped.'
}
