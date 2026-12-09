#!/bin/zsh
# Gradle 없이 SDK 기본 도구로 빌드·서명·설치한다: ./build.sh [install]
set -e
cd "$(dirname "$0")"
S=~/Library/Android/sdk; BT=$S/build-tools/35.0.0; JAR=$S/platforms/android-35/android.jar
rm -rf out && mkdir -p out/classes out/dex
$BT/aapt2 compile --dir res -o out/res.zip
$BT/aapt2 link -I $JAR --manifest AndroidManifest.xml -o out/base.apk out/res.zip --java out/gen
javac -encoding UTF-8 --release 11 -classpath $JAR -d out/classes $(find src out/gen -name '*.java')
$BT/d8 --lib $JAR --min-api 29 --output out/dex $(find out/classes -name '*.class')
cp out/base.apk out/unsigned.apk
(cd out/dex && zip -q ../unsigned.apk classes.dex)
$BT/zipalign -f -p 4 out/unsigned.apk out/aligned.apk
$BT/apksigner sign --ks ~/.android/debug.keystore --ks-pass pass:android --key-pass pass:android --out out/kakao-bridge.apk out/aligned.apk
echo "빌드 완료: out/kakao-bridge.apk"
if [ "$1" = "install" ]; then
  $S/platform-tools/adb install -r out/kakao-bridge.apk
  $S/platform-tools/adb shell cmd notification allow_listener com.example.kakaobridge/com.example.kakaobridge.BridgeService
fi
