# TabletControl · iPad

iPadOS 17 이상에서 Mac이 제공하는 편집기를 엽니다. 별도 프로젝트 생성기나 외부 패키지는 필요 없습니다.

1. Mac에서 `TabletControl.xcodeproj`를 Xcode로 엽니다. 실기기는 **Signing & Capabilities → Team**에서 개발 팀을 선택하고, 필요하면 번들 ID `local.tabletcontrol.ipad`를 고유한 값으로 바꿉니다.
2. 연결한 iPad를 실행 대상으로 선택하고 **Run**을 누릅니다. iPad에서 요청하면 개발자 모드를 켭니다.
3. Mac의 TabletControl에서 **태블릿 연결 → 연결 시작**을 누릅니다. 같은 네트워크의 iPad에서 **QR 코드 스캔**을 누르고 카메라와 로컬 네트워크 접근을 허용합니다. 카메라를 쓸 수 없으면 **연결 주소**에 전체 주소를 붙여넣습니다.
4. 직접 조작할 때는 메인 전용 주소를 사용합니다. 공동 편집자는 참여자 초대 링크를 사용합니다. 메인 전용 QR 코드와 주소는 공유하지 마세요.

**기기 연결 → 다른 Mac에 연결**을 누르거나 화면 왼쪽 가장자리에서 오른쪽으로 쓸어 연결 화면으로 돌아갑니다. 외장 키보드에서는 ⇧⌘K를 누릅니다. 연결 키는 편집 창을 닫으면 사라집니다. 같은 Mac 주소에서도 메인 작업과 참여자별 마지막 작업은 따로 저장됩니다. 초대를 해제하기 전에 필요한 수정안을 **PNG 저장**으로 파일 앱에 내보내세요.

## 서명 없이 빌드 확인

저장소 루트에서 실행합니다. 아래 실기기용 빌드는 컴파일 확인용입니다. iPad에 설치할 때는 Xcode에서 서명하세요.

```sh
cd mobile/ipad
xcodebuild -project TabletControl.xcodeproj -scheme TabletControl -configuration Debug -destination 'generic/platform=iOS Simulator' -derivedDataPath build CODE_SIGNING_ALLOWED=NO build
xcodebuild -project TabletControl.xcodeproj -scheme TabletControl -configuration Release -destination 'generic/platform=iOS' -derivedDataPath build CODE_SIGNING_ALLOWED=NO build
node --test Tests/connection.test.mjs
```

테스트는 Mac에서 Swift와 Node.js 22.12 이상으로 주소 검증, 기존 서버의 메인·참여자 인증, 리디렉션 차단과 WebKit 구성을 확인합니다. 시뮬레이터에서는 QR 스캔 대신 연결 주소를 붙여넣으세요.
