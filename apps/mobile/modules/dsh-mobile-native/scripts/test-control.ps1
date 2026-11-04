param(
  [string]$JdkRoot = 'D:\dev\jdk-17',
  [string]$GradleCache = (Join-Path $env:USERPROFILE '.gradle\caches'),
  [string]$KotlinVersion = '2.2.10'
)
$ErrorActionPreference = 'Stop'
$moduleRoot = Split-Path -Parent $PSScriptRoot
$output = Join-Path $moduleRoot 'android\build\control-jvm'
New-Item -ItemType Directory -Path $output -Force | Out-Null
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
$compilerClasspath = @($compiler,$stdlib,$runtime,$reflect,$coroutines,$annotations) -join ';'
$classpath = @($stdlib,$annotations) -join ';'
$guard = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod\DeviceControlGuard.kt'
$test = Join-Path $moduleRoot 'android\src\test\java\dev\dshmobile\nativemod\DeviceControlGuardTest.kt'
$connections = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod\DeviceControlConnections.kt'
$paging = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod\DeviceControlPaging.kt'
$permissionPolicy = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod\DevicePermissionPolicy.kt'
$permissionTest = Join-Path $moduleRoot 'android\src\test\java\dev\dshmobile\nativemod\DevicePermissionPolicyTest.kt'
$notificationPolicy = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod\NotificationActionPolicy.kt'
$notificationTest = Join-Path $moduleRoot 'android\src\test\java\dev\dshmobile\nativemod\NotificationActionPolicyTest.kt'
$verification = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod\DeviceActionVerification.kt'
$verificationTest = Join-Path $moduleRoot 'android\src\test\java\dev\dshmobile\nativemod\DeviceActionVerificationTest.kt'
$classes = Join-Path $output 'classes'
$privacy = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod\ScreenPrivacy.kt'
$privacyTest = Join-Path $moduleRoot 'android\src\test\java\dev\dshmobile\nativemod\ScreenPrivacyTest.kt'
$diagnostics = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod\DiagnosticExportPolicy.kt'
$diagnosticsTest = Join-Path $moduleRoot 'android\src\test\java\dev\dshmobile\nativemod\DiagnosticExportPolicyTest.kt'
$conversation = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod\ConversationExportPolicy.kt'
$conversationTest = Join-Path $moduleRoot 'android\src\test\java\dev\dshmobile\nativemod\ConversationExportPolicyTest.kt'
$nodeSelection = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod\DeviceNodeSelection.kt'
$nodeSelectionTest = Join-Path $moduleRoot 'android\src\test\java\dev\dshmobile\nativemod\DeviceNodeSelectionTest.kt'
$networkPolicy = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod\NetworkStatusPolicy.kt'
$networkPolicyTest = Join-Path $moduleRoot 'android\src\test\java\dev\dshmobile\nativemod\NetworkStatusPolicyTest.kt'
& (Join-Path $JdkRoot 'bin\java.exe') -cp $compilerClasspath org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 17 -classpath $classpath -d $classes $guard $connections $paging $test $permissionPolicy $permissionTest $notificationPolicy $notificationTest $verification $verificationTest $privacy $privacyTest $diagnostics $diagnosticsTest $conversation $conversationTest $nodeSelection $nodeSelectionTest $networkPolicy $networkPolicyTest
if ($LASTEXITCODE -ne 0) { throw "Native control test compilation failed ($LASTEXITCODE)" }
& (Join-Path $JdkRoot 'bin\java.exe') -cp "$classes;$stdlib" dev.dshmobile.nativemod.DeviceControlGuardTest
if ($LASTEXITCODE -ne 0) { throw "Native control fence tests failed ($LASTEXITCODE)" }
& (Join-Path $JdkRoot 'bin\java.exe') -cp "$classes;$stdlib" dev.dshmobile.nativemod.DevicePermissionPolicyTest
if ($LASTEXITCODE -ne 0) { throw "Native permission tests failed ($LASTEXITCODE)" }
& (Join-Path $JdkRoot 'bin\java.exe') -cp "$classes;$stdlib" dev.dshmobile.nativemod.NotificationActionPolicyTest
if ($LASTEXITCODE -ne 0) { throw "Native notification policy tests failed ($LASTEXITCODE)" }
& (Join-Path $JdkRoot 'bin\java.exe') -cp "$classes;$stdlib" dev.dshmobile.nativemod.DeviceActionVerificationTest
if ($LASTEXITCODE -ne 0) { throw "Native action verification tests failed ($LASTEXITCODE)" }
& (Join-Path $JdkRoot 'bin\java.exe') -cp "$classes;$stdlib" dev.dshmobile.nativemod.ScreenPrivacyTest
if ($LASTEXITCODE -ne 0) { throw "Native screen privacy tests failed ($LASTEXITCODE)" }
& (Join-Path $JdkRoot 'bin\java.exe') -cp "$classes;$stdlib" dev.dshmobile.nativemod.DiagnosticExportPolicyTest
if ($LASTEXITCODE -ne 0) { throw "Native diagnostic policy tests failed ($LASTEXITCODE)" }
& (Join-Path $JdkRoot 'bin\java.exe') -cp "$classes;$stdlib" dev.dshmobile.nativemod.ConversationExportPolicyTest
if ($LASTEXITCODE -ne 0) { throw "Native conversation export policy tests failed ($LASTEXITCODE)" }
& (Join-Path $JdkRoot 'bin\java.exe') -cp "$classes;$stdlib" dev.dshmobile.nativemod.DeviceNodeSelectionTest
if ($LASTEXITCODE -ne 0) { throw "Native node selection tests failed ($LASTEXITCODE)" }
& (Join-Path $JdkRoot 'bin\java.exe') -cp "$classes;$stdlib" dev.dshmobile.nativemod.NetworkStatusPolicyTest
if ($LASTEXITCODE -ne 0) { throw "Native network status policy tests failed ($LASTEXITCODE)" }
