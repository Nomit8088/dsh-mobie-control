# Start the P2 emulator and wait until Android has booted.
# Cleans stale locks/processes left by an interrupted previous launch.
#
# Default is HEADLESS (-no-window): there is no visible emulator window, which is
# how the P2 acceptance evidence was captured (adb exec-out screencap). If you want
# to actually WATCH the app on your desktop, pass -Windowed; the emulator window
# then appears like a normal program.
#
# Usage:
#   pwsh -NoProfile -ExecutionPolicy Bypass -File tools/android-env/start-emulator.ps1
#   pwsh ... -Windowed -Gpu auto     # visible window, watch the UI live
param(
  [switch]$Windowed,
  [string]$Gpu = 'off',
  [string]$AvdName = 'dsh_p2',
  [string]$SdkRoot = 'D:\dev\android-sdk',
  [string]$JdkRoot = 'D:\dev\jdk-17',
  [int]$BootTimeoutSec = 180
)
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$logDir = Join-Path $repoRoot '.tmp\android-env'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$env:JAVA_HOME = $JdkRoot
$env:ANDROID_HOME = $SdkRoot
$env:ANDROID_SDK_ROOT = $SdkRoot
$env:PATH = "$JdkRoot\bin;$SdkRoot\platform-tools;$SdkRoot\emulator;$env:PATH"

# Stop stale emulator processes and remove locks from an interrupted boot.
Get-Process | Where-Object { $_.ProcessName -match '^(qemu-system-x86_64|emulator)' } | ForEach-Object {
  Write-Host "Stopping stale $($_.ProcessName) ($($_.Id))"
  Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Seconds 2
$avdDir = Join-Path $env:USERPROFILE ".android\avd\$AvdName.avd"
Get-ChildItem $avdDir -Filter '*.lock' -Recurse -Force -ErrorAction SilentlyContinue | ForEach-Object {
  Remove-Item $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
}
Remove-Item (Join-Path $env:USERPROFILE '.android\avd\multiinstance.lock') -Recurse -Force -ErrorAction SilentlyContinue
& adb kill-server 2>&1 | Out-Null

$outLog = Join-Path $logDir 'emulator.out.log'
$errLog = Join-Path $logDir 'emulator.err.log'
$arguments = @('-avd', $AvdName, '-no-audio', '-no-boot-anim', '-no-metrics', '-gpu', $Gpu)
if ($Windowed) {
  # A visible emulator window needs snapshots allowed and no -no-window.
  $arguments += @('-netdelay', 'none', '-netspeed', 'full')
} else {
  $arguments += @('-no-window', '-no-snapshot', '-netdelay', 'none', '-netspeed', 'full')
}
# NOTE: do NOT use -WindowStyle Hidden here. It hides the console window, but for a
# windowed emulator it also prevents the emulator UI from being visible/foreground,
# which is exactly the "I can't see the app" symptom.
Start-Process -FilePath (Join-Path $SdkRoot 'emulator\emulator.exe') -ArgumentList $arguments `
  -RedirectStandardOutput $outLog -RedirectStandardError $errLog
Write-Host "Emulator $AvdName starting (gpu=$Gpu, windowed=$Windowed)..."

# Detect readiness with `adb devices`, not by substring-matching `get-state`:
# a missing device yields `error: device '...' not found`, which contains "device".
function Test-DeviceReady {
  param([string]$Serial = 'emulator-5554')
  foreach ($line in (& adb devices 2>&1)) {
    if ($line -match ('^' + [regex]::Escape($Serial) + '\s+device\s*$')) { return $true }
  }
  return $false
}

$deadline = (Get-Date).AddSeconds($BootTimeoutSec)
do {
  Start-Sleep -Seconds 5
  if (Test-DeviceReady) {
    $booted = (& adb -s 'emulator-5554' shell getprop sys.boot_completed 2>&1) -join ''
    if ($booted.Trim() -eq '1') {
      Write-Host 'Android booted: emulator-5554'
      & adb -s 'emulator-5554' shell input keyevent 82 2>&1 | Out-Null
      exit 0
    }
  }
} while ((Get-Date) -lt $deadline)
Write-Host 'Emulator did not finish booting in time. Logs:'
Get-Content $outLog -Tail 20 -ErrorAction SilentlyContinue
exit 1
