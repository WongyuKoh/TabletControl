# TabletControl · 갤럭시 탭

Android 8.0(API 26) 이상과 최신 Android 시스템 WebView를 사용하세요. 앱은 Mac 또는 Windows PC에서 실행 중인 TabletControl의 웹 편집기를 엽니다. 앱 없이 쓰려면 Chrome에서 [웹 연결 시작](https://wongyukoh.github.io/TabletControl/)을 열거나 호스트의 연결 QR을 기본 카메라로 읽으세요. [설치 안내](../../README.md)

## APK 빌드

JDK 21과 Android SDK Platform 36, Build Tools 36.0.0을 설치하고 `ANDROID_HOME`을 SDK 경로로 지정합니다. 저장소 루트에서 실행하세요.

```sh
npm run tablet:android
```

단위 테스트가 통과하면 디버그 APK가 `release/TabletControl.apk`에 생성됩니다. 앱 ID는 `local.tabletcontrol.tablet`입니다. 첫 빌드에는 인터넷 연결이 필요합니다.

기본 버전은 `mobile/android/gradle.properties`의 `tabletVersionCode=4`, `tabletVersionName=1.3`입니다. 새 버전을 배포할 때마다 정수 코드와 표시 이름을 바꾸세요. 다음 버전을 시험하려면 `mobile/android`에서 `./gradlew assembleDebug -PtabletVersionCode=5 -PtabletVersionName=1.4`로 일시적으로 덮어쓸 수 있습니다.

## 릴리스 APK

`npm run tablet:android:release`는 macOS 또는 Linux에서 실행하고, `ANDROID_HOME`에 Android SDK를 지정하세요. 배포용 키와 다음 환경 변수가 필요합니다. 비밀번호와 키 파일은 Git에 넣지 않습니다.

| 환경 변수 | 값 |
| --- | --- |
| `TABLET_ANDROID_KEYSTORE` | 키 저장소 파일 경로 |
| `TABLET_ANDROID_KEY_ALIAS` | 배포용 키 별칭 |
| `TABLET_ANDROID_STORE_PASSWORD` | 키 저장소 비밀번호 |
| `TABLET_ANDROID_KEY_PASSWORD` | 배포 키 비밀번호 |

GitHub Actions에서 서명할 때는 키 파일을 `ANDROID_KEYSTORE_BASE64`라는 저장소 Secret으로 설정합니다. 나머지 세 환경 변수도 같은 이름의 Secret으로 설정하세요. 한 번 공개한 APK의 키를 바꾸면 기존 설치본에 업데이트할 수 없습니다.

## 호스트에서 앱 업데이트

1.2 이상 앱과 최신 Mac 편집기를 함께 쓰면 별도 설치 QR 없이 **업데이트** 한 번으로 Android 설치 화면을 열 수 있습니다. 설치된 앱보다 Mac의 Android 버전 코드가 높을 때만 업데이트 창이 뜹니다.

1. 메인 연결 QR을 스캔하거나 저장한 Mac에 자동으로 연결합니다. 작업 저장이 끝나면 앱에서 새 버전을 확인합니다.
2. 업데이트 창에서 현재 버전, 새 버전과 Mac 주소를 확인하고 **업데이트**를 누릅니다. 탭이 APK를 받아 검증합니다.
3. 출처 허용 안내가 뜨면 **설정 열기**를 누르고 TabletControl의 **이 출처 허용**을 켠 뒤 돌아옵니다.
4. Android 설치 화면에서 앱 이름을 확인하고 업데이트를 승인합니다. 취소하면 기존 앱과 저장된 연결을 그대로 사용할 수 있습니다.
5. 설치 후 TabletControl을 다시 엽니다. 필요하면 Android 설정의 **알 수 없는 앱 설치**에서 TabletControl의 허용을 다시 끕니다.

**나중에**를 누르면 파일을 받지 않습니다. 다시 확인하려면 **Mac 연결됨 → 앱 업데이트**를 여세요.

### 이전 버전을 쓰는 경우

- 1.0 앱에서는 업데이트 창의 **설치 주소 복사**를 누르고 Chrome 주소창에 붙여넣으세요. 받은 APK를 열어 한 번만 직접 업데이트합니다. 설치 주소는 10분간 유효하며 편집기 연결 키를 담지 않습니다.
- 1.1 앱에서는 업데이트 창의 **다운로드**를 누르세요. 최신 Mac 편집기에서는 창이 한 번만 열립니다.
- 이전 Mac 편집기에서 **업데이트**를 눌렀다면 1.2 이상 앱의 업데이트 창에서 한 번 더 눌러야 합니다.

### 설치 파일 검증

앱은 연결한 편집기의 메인 프레임에서 `check` 메시지를 받으면 같은 Mac의 `/api/updates`에서 배포 정보를 확인합니다. 사용자가 앱에서 **업데이트**를 누른 뒤에만 `/api/updates/android.apk`에서 파일을 받습니다. 두 요청 모두 연결 키로 인증하며 다른 주소로 이동하지 않습니다.

앱은 128 MiB 이하인 파일만 받아 크기, SHA-256, 앱 ID, 버전 코드와 이름, 현재 설치된 앱과의 서명 일치를 확인합니다. 디버그 APK는 빌드한 Mac마다 서명 키가 다를 수 있습니다. 서명 오류가 나면 기존 앱을 설치할 때 쓴 키로 새 APK를 빌드하세요.

## 연결

1. APK를 갤럭시 탭으로 옮겨 설치한 후 Mac과 같은 신뢰할 수 있는 Wi-Fi에 연결합니다.
2. Mac에서 태블릿 연결을 켭니다. 탭의 **QR 코드 스캔**으로 Mac에 표시된 코드를 읽거나, **연결 주소**에 전체 링크를 붙여넣고 **연결하기**를 누릅니다. 참여자는 초대 링크를 사용합니다.
3. 기기 등록을 지원하는 Mac과 메인 연결을 맺으면 다음 실행부터 마지막에 등록한 Mac에 자동으로 연결합니다. 탭을 먼저 열었다면 Mac에서 TabletControl을 켜세요. 탭은 최대 30초 간격으로 다시 시도합니다.
4. 다른 Mac이나 초대 링크를 열려면 연결 중에 **연결 취소**를 누르거나 편집기에서 Android 뒤로가기를 누릅니다. 기존 연결은 유지되며 **저장한 Mac에 다시 연결**로 돌아갈 수 있습니다.
5. 자동 연결을 해제하려면 첫 화면에서 **저장한 연결 삭제**를 누릅니다. Mac에 연결할 수 있으면 해당 기기의 등록도 해제합니다. 주소가 바뀌었거나 등록이 만료되면 새 QR 코드를 스캔하세요.

메인 QR 코드와 초대 링크는 저장하지 않습니다. Mac 주소, 기기 전용 키, 서버 ID만 Android Keystore의 키로 암호화해 백업에서 제외된 앱 저장소에 보관합니다. 초대로 참여하거나 기기 등록을 지원하지 않는 Mac에 연결해도 기존에 저장한 Mac은 바뀌지 않습니다.

QR 코드는 기기 안에서 읽습니다. HTTP는 사설 IPv4와 루프백에서만 사용하며 암호화되지 않습니다. 네트워크 밖에서 연결할 때는 HTTPS 주소를 사용하세요. 연결 주소에는 인증 키가 포함되어 있으므로 공개하지 마세요.

웹 조작 중 사이트에 첨부할 파일은 Android 파일 선택기에서 고릅니다. 사이트에서 여러 파일을 허용하면 한 번에 최대 20개, 합계 20MB까지 첨부할 수 있습니다. 20개를 넘게 선택하면 첨부가 취소됩니다.

편집기에서 사진 가져오기와 PNG 저장도 Android 파일 선택기를 사용합니다. 저장할 수 있는 PNG 크기는 최대 20 MiB입니다.
