# TabletControl · 갤럭시 탭

Android 8.0(API 26) 이상과 최신 Android 시스템 WebView를 사용하세요. 앱은 Mac에서 실행 중인 TabletControl의 웹 편집기를 엽니다.

## APK 빌드

JDK 21과 Android SDK Platform 36, Build Tools 36.0.0을 설치하고 `ANDROID_HOME`을 SDK 경로로 지정합니다. 저장소 루트에서 실행하세요.

```sh
npm run tablet:android
```

단위 테스트가 통과하면 디버그 APK가 `release/TabletControl.apk`에 생성됩니다. 앱 ID는 `local.tabletcontrol.tablet`입니다. 첫 빌드에는 인터넷 연결이 필요합니다.

## 연결

1. APK를 갤럭시 탭으로 옮겨 설치한 후 Mac과 같은 신뢰할 수 있는 Wi-Fi에 연결합니다.
2. Mac에서 태블릿 연결을 켭니다. 탭의 **QR 코드 스캔**으로 Mac에 표시된 코드를 읽거나, **연결 주소**에 전체 링크를 붙여넣고 **연결하기**를 누릅니다. 참여자는 초대 링크를 사용합니다.
3. 다른 Mac으로 전환할 때는 Android 뒤로가기 또는 편집기의 **다른 Mac에 연결**을 누릅니다.

QR 코드는 기기 안에서 읽습니다. HTTP는 사설 IPv4와 루프백에서만 사용하며 암호화되지 않습니다. 네트워크 밖에서 연결할 때는 HTTPS 주소를 사용하세요. 연결 주소에는 인증 키가 포함되어 있으므로 공개하지 마세요.

웹 조작 중 사이트에 첨부할 파일은 Android 파일 선택기에서 고릅니다. 사이트에서 여러 파일을 허용하면 한 번에 최대 20개, 합계 20MB까지 첨부할 수 있습니다. 20개를 넘게 선택하면 첨부가 취소됩니다.

편집기에서 사진 가져오기와 PNG 저장도 Android 파일 선택기를 사용합니다. 저장할 수 있는 PNG 크기는 최대 20 MiB입니다.
