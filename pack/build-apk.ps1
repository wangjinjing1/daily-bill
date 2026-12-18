param(
  [string]$ApiBaseUrl = "https://daily-bill-backend.luisa.top:16814/api",
  [ValidateSet("release", "debug")]
  [string]$BuildType = "release",
  [string]$AndroidSdkDir = "D:\Job Tools\Android Studio\Sdk",
  [string]$JavaHome = "",
  [string]$VersionName = "",
  [int]$VersionCode = 0,
  [switch]$NonInteractive,
  [switch]$Clean
)

$ErrorActionPreference = "Stop"

$PackDir = $PSScriptRoot
$RepoRoot = Split-Path -Parent $PackDir
$FrontendDir = Join-Path $RepoRoot "frontend"
$AndroidDir = Join-Path $PackDir "android"
$OutputDir = Join-Path $PackDir "output"
$KeystoreDir = Join-Path $PackDir "keystore"

function Assert-PathExists([string]$Path, [string]$Label) {
  if (-not (Test-Path $Path)) {
    throw "$Label not found: $Path"
  }
}

function Resolve-JavaHome([string]$Requested) {
  $candidates = @(
    $Requested,
    $env:JAVA_HOME,
    "D:\Job Tools\jdk-21.0.10",
    "D:\Job Tools\Android Studio\jbr"
  ) | Where-Object { $_ -and $_.Trim() -ne "" }

  foreach ($candidate in $candidates) {
    $javaExe = Join-Path $candidate "bin\java.exe"
    if (Test-Path $javaExe) {
      return $candidate
    }
  }

  $cmd = Get-Command java -ErrorAction SilentlyContinue
  if ($cmd) {
    return Split-Path -Parent (Split-Path -Parent $cmd.Source)
  }

  throw "JDK not found. Set -JavaHome or JAVA_HOME (JDK 17/21 required)."
}

function Resolve-LatestBuildTools([string]$SdkDir) {
  $buildToolsRoot = Join-Path $SdkDir "build-tools"
  Assert-PathExists $buildToolsRoot "Android build-tools directory"
  $latest = Get-ChildItem $buildToolsRoot -Directory |
    Sort-Object { [version]($_.Name -replace "[^0-9.]", "") } -Descending |
    Select-Object -First 1
  if (-not $latest) {
    throw "No Android build-tools versions found under $buildToolsRoot"
  }
  return $latest.FullName
}

function Ensure-ReleaseKeystore([string]$Dir, [string]$KeytoolExe) {
  New-Item -ItemType Directory -Path $Dir -Force | Out-Null
  $jksPath = Join-Path $Dir "daily-bill-release.jks"
  $propsPath = Join-Path $Dir "keystore.properties"

  if ((Test-Path $jksPath) -and (Test-Path $propsPath)) {
    $props = @{}
    Get-Content $propsPath | ForEach-Object {
      if ($_ -match "^([^=]+)=(.*)$") {
        $props[$matches[1].Trim()] = $matches[2].Trim()
      }
    }
    return @{
      KeystorePath = $jksPath
      Alias        = $props["alias"]
      Password     = $props["password"]
    }
  }

  $alias = "dailybill"
  $bytes = New-Object byte[] 18
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $password = [Convert]::ToBase64String($bytes) -replace "[^a-zA-Z0-9]", "A"

  if (Test-Path $jksPath) {
    Remove-Item $jksPath -Force
  }

  Write-Host "[Pack] Generating local release signing keystore at $jksPath ..."
  & $KeytoolExe -genkeypair -v `
    -keystore $jksPath `
    -alias $alias `
    -keyalg RSA `
    -keysize 2048 `
    -validity 10000 `
    -storepass $password `
    -keypass $password `
    -dname "CN=DailyBill, OU=App, O=DailyBill, L=Local, S=Local, C=CN"
  if ($LASTEXITCODE -ne 0) {
    throw "keytool failed with exit code $LASTEXITCODE"
  }

  $propsContent = "alias=$alias`r`npassword=$password`r`n"
  [System.IO.File]::WriteAllText($propsPath, $propsContent, (New-Object System.Text.UTF8Encoding($false)))

  return @{
    KeystorePath = $jksPath
    Alias        = $alias
    Password     = $password
  }
}

function Get-NextPatchVersion([string]$CurrentVersion) {
  $trimmed = if ($CurrentVersion) { $CurrentVersion.Trim() } else { "" }
  if (-not $trimmed) {
    return "1.0.0"
  }

  $parts = $trimmed.Split(".")
  $lastIndex = $parts.Length - 1
  if ($parts[$lastIndex] -match '^\d+$') {
    $parts[$lastIndex] = ([int]$parts[$lastIndex] + 1).ToString()
    return ($parts -join ".")
  }

  return "$trimmed.1"
}

Assert-PathExists $FrontendDir "Frontend directory"
Assert-PathExists $AndroidDir "Android directory"
Assert-PathExists $AndroidSdkDir "Android SDK directory"

$resolvedJavaHome = Resolve-JavaHome $JavaHome
$env:JAVA_HOME = $resolvedJavaHome
$env:Path = (Join-Path $resolvedJavaHome "bin") + ";" + $env:Path
$env:ANDROID_HOME = $AndroidSdkDir
$env:ANDROID_SDK_ROOT = $AndroidSdkDir

$escapedSdk = $AndroidSdkDir.Replace("\", "\\").Replace(":", "\:")
$localPropsPath = Join-Path $AndroidDir "local.properties"
[System.IO.File]::WriteAllText($localPropsPath, "sdk.dir=$escapedSdk`r`n", (New-Object System.Text.UTF8Encoding($false)))

$buildGradlePath = Join-Path $AndroidDir "app\build.gradle"
Assert-PathExists $buildGradlePath "Android app build.gradle"

$gradleText = Get-Content $buildGradlePath -Raw
$currentVersionName = "1.0.0"
$currentVersionCode = 1
if ($gradleText -match 'versionName\s+"([^"]+)"') {
  $currentVersionName = $matches[1]
}
if ($gradleText -match 'versionCode\s+(\d+)') {
  $currentVersionCode = [int]$matches[1]
}

$suggestedVersionName = Get-NextPatchVersion $currentVersionName
if ($VersionName.Trim() -ne "") {
  $versionName = $VersionName.Trim()
} elseif ($NonInteractive) {
  $versionName = $suggestedVersionName
} else {
  Write-Host "Current version : $currentVersionName (versionCode $currentVersionCode)"
  $inputVersion = Read-Host "Enter version name (press Enter for $suggestedVersionName)"
  $versionName = if ([string]::IsNullOrWhiteSpace($inputVersion)) {
    $suggestedVersionName
  } else {
    $inputVersion.Trim()
  }
}

if ($versionName -notmatch '^[0-9A-Za-z][0-9A-Za-z._-]*$') {
  throw "Invalid version name: '$versionName'. Use letters, digits, '.', '-', or '_'."
}

$versionCode = if ($VersionCode -gt 0) { $VersionCode } else { $currentVersionCode + 1 }

$updatedGradle = [regex]::Replace($gradleText, '(?m)^(\s*versionCode\s+)\d+', "`${1}$versionCode")
$updatedGradle = [regex]::Replace($updatedGradle, '(?m)^(\s*versionName\s+)"[^"]+"', "`${1}`"$versionName`"")
if ($updatedGradle -ne $gradleText) {
  [System.IO.File]::WriteAllText($buildGradlePath, $updatedGradle, (New-Object System.Text.UTF8Encoding($false)))
}

Write-Host "=================================================="
Write-Host "Daily Bill Android APK Packager"
Write-Host "API Base URL : $ApiBaseUrl"
Write-Host "Build Type   : $BuildType"
Write-Host "Version      : $versionName (versionCode $versionCode)"
Write-Host "Android SDK  : $AndroidSdkDir"
Write-Host "JAVA_HOME    : $resolvedJavaHome"
Write-Host "Output Dir   : $OutputDir"
Write-Host "=================================================="

$previousApiUrl = $env:VITE_API_BASE_URL
$hasPreviousApiUrl = Test-Path Env:VITE_API_BASE_URL

try {
  Push-Location $FrontendDir
  try {
    if (-not (Test-Path (Join-Path $FrontendDir "node_modules"))) {
      Write-Host "[1/4] Installing frontend dependencies..."
      & npm.cmd install
      if ($LASTEXITCODE -ne 0) { throw "npm install failed with exit code $LASTEXITCODE" }
    }

    Write-Host "[2/4] Building frontend bundle (VITE_API_BASE_URL=$ApiBaseUrl)..."
    $env:VITE_API_BASE_URL = $ApiBaseUrl
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw "Frontend build failed with exit code $LASTEXITCODE" }

    Write-Host "[3/4] Syncing web assets to Android project..."
    & npx.cmd cap sync android
    if ($LASTEXITCODE -ne 0) { throw "Capacitor sync failed with exit code $LASTEXITCODE" }
  } finally {
    Pop-Location
  }

  Push-Location $AndroidDir
  try {
    $gradlew = Join-Path $AndroidDir "gradlew.bat"
    if ($Clean) {
      Write-Host "[Gradle] Running clean..."
      & $gradlew clean
      if ($LASTEXITCODE -ne 0) { throw "Gradle clean failed with exit code $LASTEXITCODE" }
    }

    $gradleTask = if ($BuildType -eq "debug") { "assembleDebug" } else { "assembleRelease" }
    Write-Host "[4/4] Building Android APK ($gradleTask)..."
    & $gradlew $gradleTask
    if ($LASTEXITCODE -ne 0) { throw "Gradle $gradleTask failed with exit code $LASTEXITCODE" }
  } finally {
    Pop-Location
  }

  New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
  $targetApk = Join-Path $OutputDir "daily-bill-v$versionName-$BuildType.apk"

  if ($BuildType -eq "debug") {
    $debugApk = Join-Path $AndroidDir "app\build\outputs\apk\debug\app-debug.apk"
    Assert-PathExists $debugApk "Debug APK"
    Copy-Item $debugApk $targetApk -Force
  } else {
    $signedGradleApk = Join-Path $AndroidDir "app\build\outputs\apk\release\app-release.apk"
    $unsignedApk = Join-Path $AndroidDir "app\build\outputs\apk\release\app-release-unsigned.apk"

    if (Test-Path $signedGradleApk) {
      Copy-Item $signedGradleApk $targetApk -Force
    } elseif (Test-Path $unsignedApk) {
      $buildToolsDir = Resolve-LatestBuildTools $AndroidSdkDir
      $zipalignExe = Join-Path $buildToolsDir "zipalign.exe"
      $apksignerBat = Join-Path $buildToolsDir "apksigner.bat"
      $keytoolExe = Join-Path $resolvedJavaHome "bin\keytool.exe"

      Assert-PathExists $zipalignExe "zipalign.exe"
      Assert-PathExists $apksignerBat "apksigner.bat"
      Assert-PathExists $keytoolExe "keytool.exe"

      $ks = Ensure-ReleaseKeystore $KeystoreDir $keytoolExe
      $alignedApk = Join-Path $OutputDir "daily-bill-v$versionName-aligned.apk"

      Write-Host "[Sign] Aligning and signing release APK..."
      & $zipalignExe -f -p 4 $unsignedApk $alignedApk
      if ($LASTEXITCODE -ne 0) { throw "zipalign failed with exit code $LASTEXITCODE" }

      & $apksignerBat sign `
        --ks $ks.KeystorePath `
        --ks-key-alias $ks.Alias `
        --ks-pass "pass:$($ks.Password)" `
        --key-pass "pass:$($ks.Password)" `
        --out $targetApk `
        $alignedApk
      if ($LASTEXITCODE -ne 0) { throw "apksigner sign failed with exit code $LASTEXITCODE" }

      Remove-Item $alignedApk -Force -ErrorAction SilentlyContinue
      $idsig = "$targetApk.idsig"
      if (Test-Path $idsig) {
        Remove-Item $idsig -Force -ErrorAction SilentlyContinue
      }

      & $apksignerBat verify $targetApk
      if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed with exit code $LASTEXITCODE" }
    } else {
      throw "Release APK output not found under $AndroidDir\app\build\outputs\apk\release"
    }
  }

  $apkInfo = Get-Item $targetApk
  $sizeMb = [Math]::Round($apkInfo.Length / 1MB, 2)
  Write-Host ""
  Write-Host "Build succeeded!"
  Write-Host "APK Path : $($apkInfo.FullName)"
  Write-Host "APK Size : $sizeMb MB"
} finally {
  if ($hasPreviousApiUrl) {
    $env:VITE_API_BASE_URL = $previousApiUrl
  } else {
    Remove-Item Env:VITE_API_BASE_URL -ErrorAction SilentlyContinue
  }
}
