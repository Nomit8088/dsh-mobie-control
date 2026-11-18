param(
  [string]$JdkRoot = 'D:\dev\jdk-17',
  [string]$GradleCache = (Join-Path $env:USERPROFILE '.gradle\caches'),
  [string]$KotlinVersion = '2.2.21'
)
# Plain-JVM regression for the portable platform transport policy (no Android, no device).
# The real socket / system-CA / MagicDNS / SNI behaviour is Android/A-04 work compiled by Gradle.
$ErrorActionPreference = 'Stop'
$moduleRoot = Split-Path -Parent $PSScriptRoot
$output = Join-Path $moduleRoot ("android\build\platform-jvm\run-" + [guid]::NewGuid().ToString('N'))
$classes = Join-Path $output 'classes'
New-Item -ItemType Directory -Path $classes -Force | Out-Null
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
$compilerClasspath = @($compiler, $stdlib, $runtime, $reflect, $coroutines, $annotations) -join ';'
$classpath = @($stdlib, $annotations) -join ';'
$main = Join-Path $moduleRoot 'android\src\main\java\dev\dshmobile\nativemod'
$tests = Join-Path $moduleRoot 'android\src\test\java\dev\dshmobile\nativemod'
$sources = @(
  (Join-Path $main 'PlatformTransportPolicy.kt'),
  (Join-Path $tests 'PlatformTransportPolicyTest.kt')
)
& (Join-Path $JdkRoot 'bin\java.exe') -cp $compilerClasspath org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 17 -classpath $classpath -d $classes @sources
if ($LASTEXITCODE -ne 0) { throw "Platform transport policy JVM compilation failed ($LASTEXITCODE)" }
Write-Output "Offline JVM test output: $output"
& (Join-Path $JdkRoot 'bin\java.exe') -cp "$classes;$classpath" dev.dshmobile.nativemod.PlatformTransportPolicyTest
if ($LASTEXITCODE -ne 0) { throw "Platform transport policy JVM test failed ($LASTEXITCODE)" }
