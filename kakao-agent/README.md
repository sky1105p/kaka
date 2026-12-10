# 카톡 업무 에이전트 (윈도우)

단톡방에 올라온 업무 카톡을 놓치지 않게 모아 주고, 골라서 업무일지 할일 목록에 넣는 에이전트입니다.
받은 「카톡봇 만들기 AI용 설명서」의 브리지 앱·서버를 그대로 쓰고, 그 위에 **업무 저장 → 카톡 업무 탭 → 할일 추가**를 붙였습니다.

```
카카오톡 (안드로이드 에뮬레이터 또는 공기계, 봇 전용 계정)
  └─ 새 메시지 알림 ─▶ 브리지 앱 "카톡 다리" (android/)
        │ POST http://10.0.2.2:8787/event
        ▼
     이 PC의 server.mjs (127.0.0.1:8787)
        ├─ 메시지 저장 (data/messages.json), 업무인지 판정 (키워드, 또는 claude -p)
        └─ http://localhost:8787  카톡 업무 화면 ─▶ [할일에 추가] ─▶ 업무일지 앱
```

- 지금은 **읽기만** 합니다. 방에 답하는 기능(`REPLY=1`)과 먼저 보내기(`/outbox`)도 서버에 들어 있지만 기본은 꺼져 있습니다.
- 카카오는 자동화를 금지합니다. **본인 계정 말고 봇 전용 계정**(알뜰폰 저가 번호)을 쓰세요.

## 1. 준비물

- Node.js 20 이상: `node -v`
- JDK 17 이상: `javac -version` (Android Studio에 들어 있는 JDK를 써도 됩니다)
- Android Studio: SDK가 `%LOCALAPPDATA%\Android\Sdk`에 깔립니다.
- Claude Code (`claude -p`가 되는 상태): AI 판정을 쓸 때만 필요합니다.

PowerShell에서 SDK 도구와 에뮬레이터 이미지를 받습니다. 인텔·AMD PC는 `x86_64` 이미지를 씁니다.

```powershell
$SDK = "$env:LOCALAPPDATA\Android\Sdk"
& "$SDK\cmdline-tools\latest\bin\sdkmanager.bat" "platform-tools" "emulator" "build-tools;35.0.0" "platforms;android-35" "system-images;android-35;google_apis_playstore;x86_64"
& "$SDK\cmdline-tools\latest\bin\avdmanager.bat" create avd -n KakaoBot_API_35 -k "system-images;android-35;google_apis_playstore;x86_64" -d pixel_6
& "$SDK\emulator\emulator.exe" -avd KakaoBot_API_35 -port 5554 -no-boot-anim
```

## 2. 카카오톡 (사람이 직접)

1. 에뮬레이터의 Play 스토어에서 카카오톡을 설치하고 **봇 전용 계정**으로 로그인합니다.
2. 업무 단톡방에 그 계정을 초대합니다.
3. 카톡 설정에서 **알림 켜기**와 **미리보기(내용 표시) 켜기**를 합니다. 미리보기가 꺼져 있으면 내용이 오지 않습니다.
4. 에뮬레이터는 **늘 홈 화면에** 둡니다. 열려 있는 채팅방은 알림이 오지 않습니다.
5. Android 15에서 숫자가 든 메시지(전화번호 등)가 비어서 오면, 알림 도우미를 끕니다. 에뮬레이터를 켤 때마다 해야 합니다.
   ```powershell
   adb shell cmd notification disallow_assistant com.google.android.as/com.google.android.apps.miphone.aiai.common.notification.service.AiAiNotificationAssistantService
   ```

## 3. 브리지 앱 빌드·설치

```powershell
cd kakao-agent\android
powershell -ExecutionPolicy Bypass -File build.ps1 install
```

에뮬레이터에서 "카톡 다리" 앱을 열어 **알림 접근: 켜짐**인지 봅니다. 알림이 올 때마다 기록이 찍히는지도 확인할 수 있습니다.

```powershell
adb logcat -s KakaoBridge
```

서버 주소는 앱 화면의 **서버 주소** 칸에서 바꿉니다(기본 `http://10.0.2.2:8787`). 같은 앱을 친구 단톡방 봇(`../friend-bot`, 8788) 기기에도 깔아 주소만 바꿔 씁니다.

### 에뮬레이터 대신 공기계를 쓸 때

`10.0.2.2`는 에뮬레이터에서만 PC를 가리킵니다. 공기계는 USB로 연결하고 아래처럼 바꿉니다.

1. 앱의 서버 주소를 `http://127.0.0.1:8787`로 바꿔 저장합니다.
2. 폰을 연결할 때마다 `adb reverse tcp:8787 tcp:8787`을 실행합니다.

## 4. 서버 실행

```powershell
cd kakao-agent
node server.mjs
```

| 설정 | 뜻 |
| --- | --- |
| (없음) | 업무 캐치만. 키워드로 업무 판정 |
| `$env:AI=1` | 메시지마다 `claude -p` (기본 haiku)로 업무 여부·할 일·기한 판정 |
| `$env:REPLY=1; $env:ECHO=1` | 방에서 "비서야"라고 부르면 따라 말하기 (받기·보내기 시험용) |
| `$env:REPLY=1` | "비서야"라고 부르면 Claude가 답함 |

브라우저에서 http://localhost:8787 을 열면 **카톡 업무** 화면이 나옵니다.

- 방별로 묶여 보이고, 사람·검색·"업무만"으로 거를 수 있습니다.
- 체크하고 **할일에 추가**를 누르면 그 메시지는 처리됨으로 바뀝니다.
- **무시**를 누르면 목록에서 빠집니다.

## 5. 업무일지 앱에 붙이기

업무일지 앱의 카톡 업무 칸에 아래를 넣고, `onAdd`에서 앱의 할일 추가 함수를 부르면 됩니다.
토큰은 `kakao-agent\data\token.txt`의 값입니다. 다른 웹사이트가 카톡 내용을 읽어 가지 못하게 막는 비밀값이라 남에게 주지 마세요.

```html
<div id="kakao-tab"></div>
<script src="http://localhost:8787/kakao-tab.js"></script>
<script>
  KakaoTab.mount(document.getElementById('kakao-tab'), {
    token: 'data/token.txt 의 값',
    onAdd: items => items.forEach(it => {
      // it.title(할 일), it.memo(방·보낸 사람·시각·원문), it.sender, it.room, it.due
      기존할일추가함수({ title: it.title, memo: it.memo });
    }),
  });
</script>
```

## 보안

- 서버는 이 PC(127.0.0.1)에서만 받습니다.
- 폰용 주소(`/event`, `/outbox`)는 브라우저가 보낸 요청을 거절합니다. 아무 웹페이지가 단톡방에 글을 올리지 못하게 하기 위해서입니다.
- 업무일지용 주소(`/api/*`)는 토큰이 맞아야 응답합니다.
- `data/` 폴더(메시지·토큰)는 git에 올라가지 않습니다.
