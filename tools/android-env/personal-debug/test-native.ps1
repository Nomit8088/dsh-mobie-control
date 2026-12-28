# Compile the current Android module against one explicit Tailnet AAR. All outputs are private to this run.
param(
  [Parameter(Mandatory = $true)][string]$Aar,
  [string]$JdkRoot = 'D:\dev\jdk-17',
  [string]$SdkRoot = 'D:\dev\android-sdk',
  [string]$GradleCache = '.tmp\gradle-home\caches'
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
if ((Get-Location).Path -ne $repo) { throw 'Run from the repository root' }
$cache = Join-Path (Resolve-Path -LiteralPath $GradleCache).Path 'modules-2\files-2.1'
$source = (Resolve-Path -LiteralPath $Aar).Path
$work = (New-Item -ItemType Directory -Path (Join-Path $repo ('.tmp\cet078-native-' + [guid]::NewGuid().ToString('N')))).FullName
$base = Join-Path $repo 'apps\mobile\modules\dsh-mobile-native\android'
$java = Join-Path $JdkRoot 'bin\java.exe'
$jvm = @('-XX:-UsePerfData', "-Djava.io.tmpdir=$work", "-Duser.home=$work")
function Get-OneArtifact([string]$Pattern) {
  $files = @(Get-Item -Path $Pattern -ErrorAction SilentlyContinue)
  if ($files.Count -ne 1 -or $files[0].PSIsContainer) { throw "Expected one local dependency matching $Pattern" }
  $files[0].FullName
}
function Get-CachedJar([string]$Name) {
  $artifact = $Name -replace '-[0-9.]+$', ''
  Get-OneArtifact "$cache\*\$artifact\*\*\$Name.jar"
}
function Expand-ClassesJar([string]$Archive, [string]$Name) {
  $zip = [System.IO.Compression.ZipFile]::OpenRead($Archive)
  try {
    $entry = $zip.GetEntry('classes.jar')
    if (-not $entry) { throw "Missing classes.jar for $Name" }
    $dest = Join-Path $work "$Name.jar"
    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $false)
    $dest
  } finally { $zip.Dispose() }
}
$compiler = foreach ($name in 'kotlin-compiler-embeddable-2.2.21','kotlin-stdlib-2.2.21','kotlin-script-runtime-2.2.21',
  'kotlin-reflect-1.6.10','kotlinx-coroutines-core-jvm-1.8.0','annotations-13.0') { Get-CachedJar $name }
$libs = foreach ($name in 'kotlin-stdlib-2.2.21','annotations-13.0','annotation-jvm-1.9.1','okhttp-4.12.0',
  'okio-jvm-3.6.0','bcprov-jdk15to18-1.78.1','hamcrest-core-1.3','junit-4.13.2') { Get-CachedJar $name }
$libs += Expand-ClassesJar (Get-OneArtifact "$cache\androidx.core\core\1.13.1\*\core-1.13.1.aar") 'core'
$libs += Expand-ClassesJar (Get-OneArtifact "$cache\androidx.appcompat\appcompat\1.7.1\*\appcompat-1.7.1.aar") 'appcompat'
$react = "$cache\com.facebook.react\react-android\0.88.0\*\react-android-0.88.0"
$variant = if (Test-Path "$react-debug.aar") { 'debug' } else { 'release' }
$libs += Expand-ClassesJar (Get-OneArtifact "$react-$variant.aar") 'react'
$libs += Get-OneArtifact "$base\build\intermediates\compile_r_class_jar\debug\generateDebugRFile\R.jar"
$libs += Get-OneArtifact 'node_modules\.pnpm\expo-modules-core@*\node_modules\expo-modules-core\android\build\intermediates\compile_library_classes_jar\debug\bundleLibCompileToJarDebug\classes.jar'
$libs += Get-OneArtifact "$SdkRoot\platforms\android-36\android.jar"
$tailnet = Expand-ClassesJar $source 'tailnet'
$libs += $tailnet
$classes = Join-Path $work 'classes'
$runtime = @($classes, (Get-CachedJar 'json-20180813')) + $libs
foreach ($jar in $runtime[1..($runtime.Length - 1)]) {
  $zip = [System.IO.Compression.ZipFile]::OpenRead($jar)
  try {
    foreach ($type in 'Node','Tailnet') {
      if ([bool]$zip.GetEntry("dev/cetus/tailnet/tailnet/$type.class") -ne ($jar -eq $tailnet)) { throw 'Missing or duplicate Tailnet dependency' }
    }
  } finally { $zip.Dispose() }
}
$package = 'java\dev\dshmobile\nativemod'
$main = (Get-ChildItem "$base\src\main\$package\*.kt", "$base\src\pushNone\$package\*.kt").FullName
$test = "$base\src\test\$package"
$junit = Get-ChildItem "$test\Install*Test.kt", "$test\Personal*Test.kt", "$test\ApprovalTapInboxTest.kt"
$suites = 'PublicWssPolicyTest','PlatformTransportPolicyTest','CetusPushPolicyTest','CetusBackgroundPolicyTest'
$sources = $main + $junit.FullName + @("$base\src\test\tailnet-tls\Base64.kt")
foreach ($suite in $suites) { $sources += "$test\$suite.kt" }
Write-Output "Isolated JVM output $work"
Write-Output "Compiling $($main.Count) native sources with Tailnet classes $((Get-FileHash -LiteralPath $tailnet -Algorithm SHA256).Hash)"
& $java @jvm -cp ($compiler -join ';') org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 17 -classpath ($libs -join ';') -d $classes @sources
if ($LASTEXITCODE -ne 0) { throw 'Kotlin compilation failed' }
$tests = foreach ($group in $junit) { 'dev.dshmobile.nativemod.' + $group.BaseName }
& $java @jvm -cp ($runtime -join ';') org.junit.runner.JUnitCore @tests
if ($LASTEXITCODE -ne 0) { throw 'Native JUnit checks failed' }
foreach ($suite in $suites) {
  & $java @jvm -cp ($runtime -join ';') "dev.dshmobile.nativemod.$suite"
  if ($LASTEXITCODE -ne 0) { throw "$suite failed" }
}
