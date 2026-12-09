# 윈도우용 빌드 스크립트 (build.sh 와 같은 일을 한다). Gradle 없이 SDK 기본 도구로 빌드·서명·설치.
# 사용: powershell -ExecutionPolicy Bypass -File build.ps1 [install]
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$S   = if ($env:ANDROID_SDK) { $env:ANDROID_SDK } else { "$env:LOCALAPPDATA\Android\Sdk" }
$BT  = "$S\build-tools\35.0.0"
$JAR = "$S\platforms\android-35\android.jar"
$ADB = "$S\platform-tools\adb.exe"
$KS  = "$env:USERPROFILE\.android\debug.keystore"

function Run($exe, [string[]]$a) { & $exe @a; if ($LASTEXITCODE -ne 0) { throw "실패: $exe $a" } }

# 서명 키가 없으면 한 번 만든다 (Android Studio를 한 번 실행했으면 이미 있다)
if (-not (Test-Path $KS)) {
  New-Item -ItemType Directory -Force (Split-Path $KS) | Out-Null
  Run keytool @('-genkeypair','-v','-keystore',$KS,'-storepass','android','-keypass','android',
    '-alias','androiddebugkey','-dname','CN=Android Debug,O=Android,C=US','-keyalg','RSA','-keysize','2048','-validity','10000')
}

Remove-Item -Recurse -Force out -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force out\classes, out\dex | Out-Null

Run "$BT\aapt2.exe" @('compile','--dir','res','-o','out\res.zip')
Run "$BT\aapt2.exe" @('link','-I',$JAR,'--manifest','AndroidManifest.xml','-o','out\base.apk','out\res.zip','--java','out\gen')
$java = Get-ChildItem -Recurse src, out\gen -Filter *.java | ForEach-Object FullName
Run javac (@('-encoding','UTF-8','--release','11','-classpath',$JAR,'-d','out\classes') + $java)
$classes = Get-ChildItem -Recurse out\classes -Filter *.class | ForEach-Object FullName
Run "$BT\d8.bat" (@('--lib',$JAR,'--min-api','29','--output','out\dex') + $classes)

# classes.dex 를 apk(zip) 맨 위에 넣는다
Copy-Item out\base.apk out\unsigned.apk
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open("$PWD\out\unsigned.apk", 'Update')
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$PWD\out\dex\classes.dex", 'classes.dex') | Out-Null
$zip.Dispose()

Run "$BT\zipalign.exe" @('-f','-p','4','out\unsigned.apk','out\aligned.apk')
Run "$BT\apksigner.bat" @('sign','--ks',$KS,'--ks-pass','pass:android','--key-pass','pass:android','--out','out\kakao-bridge.apk','out\aligned.apk')
Write-Host "빌드 완료: out\kakao-bridge.apk"

if ($args[0] -eq 'install') {
  Run $ADB @('install','-r','out\kakao-bridge.apk')
  Run $ADB @('shell','cmd','notification','allow_listener','com.example.kakaobridge/com.example.kakaobridge.BridgeService')
}
