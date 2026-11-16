param(
  [string]$JdkRoot = 'D:\dev\jdk-17',
  [string]$GradleCache = (Join-Path $env:USERPROFILE '.gradle\caches'),
  [string]$KotlinVersion = '2.2.10'
)
$ErrorActionPreference = 'Stop'
$moduleRoot = Split-Path -Parent $PSScriptRoot
$output = Join-Path $moduleRoot 'android\build\tailnet-jvm'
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
$source = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod\TailnetSocketFactory.kt'
$gate = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod\TailnetIntentGate.kt'
$recovery = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod\TailnetRecoveryState.kt'
$test = Join-Path $moduleRoot 'android\src\test\java\dev\dshmobile\nativemod\TailnetSocketFactoryTest.kt'
$classes = Join-Path $output 'classes'
& (Join-Path $JdkRoot 'bin\java.exe') -cp $compilerClasspath org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 17 -classpath $classpath -d $classes $source $gate $recovery $test
if ($LASTEXITCODE -ne 0) { throw "Native tailnet test compilation failed ($LASTEXITCODE)" }
& (Join-Path $JdkRoot 'bin\java.exe') -cp "$classes;$stdlib" dev.dshmobile.nativemod.TailnetSocketFactoryTest
if ($LASTEXITCODE -ne 0) { throw "Native tailnet socket tests failed ($LASTEXITCODE)" }
