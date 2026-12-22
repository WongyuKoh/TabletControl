# TabletControl · iPad

iPadOS 17 이상에서 Mac이 제공하는 편집기를 엽니다. 별도 프로젝트 생성기나 외부 패키지는 필요 없습니다.

1. Mac에서 `TabletControl.xcodeproj`를 Xcode로 엽니다. 실기기는 **Signing & Capabilities → Team**에서 개발 팀을 선택하고, 필요하면 번들 ID `local.tabletcontrol.ipad`를 고유한 값으로 바꿉니다.
2. 연결한 iPad를 실행 대상으로 선택하고 **Run**을 누릅니다. iPad에서 요청하면 개발자 모드를 켭니다.
3. Mac의 TabletControl에서 **태블릿 연결 → 연결 시작**을 누릅니다. 같은 네트워크의 iPad에서 **QR 코드 스캔**을 누르고 카메라와 로컬 네트워크 접근을 허용합니다. 카메라를 쓸 수 없으면 **연결 주소**에 전체 주소를 붙여넣습니다.
4. 직접 조작할 때는 메인 전용 주소를 사용합니다. 공동 편집자는 참여자 초대 링크를 사용합니다. 메인 전용 QR 코드와 주소는 공유하지 마세요.

## 다시 연결하기

자동 연결을 지원하는 Mac의 메인 QR 코드나 주소로 한 번 연결하면 다음 실행부터 마지막으로 등록한 Mac에 자동으로 연결합니다. Mac 앱이 늦게 켜지거나 네트워크가 끊기면 최대 30초 간격으로 다시 시도합니다. Mac 주소가 바뀌면 **취소하고 다른 Mac에 연결**을 누르고 새 QR 코드를 스캔하세요.

- iPad는 Mac 주소와 서버 ID, 기기 전용 키만 이 기기의 키체인에 저장합니다. 원래 QR 코드와 초대 링크는 저장하지 않습니다. 초대 링크를 사용해도 등록한 메인 Mac은 그대로 유지됩니다.
- 편집기 왼쪽 가장자리에서 오른쪽으로 쓸거나 외장 키보드에서 ⇧⌘K를 누르면 연결 화면으로 돌아갑니다. **저장한 Mac에 다시 연결**을 누르거나 다른 Mac의 QR 코드를 스캔할 수 있습니다.
- **저장한 연결 삭제**를 누르면 이 iPad에서 자동 연결 정보를 지웁니다. Mac을 확인할 수 있으면 해당 기기 키 해제도 요청합니다.

같은 Mac 주소에서도 메인 작업과 참여자별 마지막 작업은 따로 저장됩니다. 초대를 해제하기 전에 필요한 수정안을 **PNG 저장**으로 파일 앱에 내보내세요.

## 연결할 때 업데이트 확인하기

버전 1.1(빌드 2)부터 연결 QR을 스캔하거나 자동으로 다시 연결하면 편집기가 iPad에 설치된 빌드 번호와 Mac에서 제공하는 iPad 빌드 번호를 비교합니다. 1.0 앱은 설치 버전을 보내지 않으므로 위의 Xcode 절차로 먼저 업데이트하세요.

- **Xcode로 직접 설치하는 경우**에는 더 높은 빌드가 있다는 안내를 받으면 최신 프로젝트를 열고 기존 앱과 같은 개발 팀과 번들 ID로 다시 실행하세요. 이 방식이 기본입니다.
- **TestFlight나 App Store로 배포하는 경우**에는 Mac에 해당 앱의 배포 링크를 설정하세요. 편집기에서 **업데이트**를 누르면 iPad가 현재 연결로 버전과 링크를 다시 확인합니다. 표시된 빌드와 주소를 확인하고 **열기**를 누른 뒤 배포 화면에서 설치를 진행하세요. **취소**를 누르면 편집기에 머뭅니다.

허용하는 주소는 `https://testflight.apple.com/join/<영숫자 8자>`와 `https://apps.apple.com/app/id<숫자>` 두 형식입니다. 사용자 정보, 포트, 쿼리, 프래그먼트가 붙은 주소는 열지 않습니다. 앱에서 설치 파일을 직접 내려받거나 자동으로 설치하지 않습니다.

새 빌드를 배포할 때는 Debug와 Release의 `CURRENT_PROJECT_VERSION`을 같은 양의 정수로 올리고 `MARKETING_VERSION`에 표시할 버전을 지정한 뒤 Mac 앱도 다시 빌드하세요. 설치된 빌드와 같거나 더 낮으면 배포 링크를 열지 않습니다.

## 서명 없이 빌드 확인

저장소 루트에서 실행합니다. 아래 실기기용 빌드는 컴파일 확인용입니다. iPad에 설치할 때는 Xcode에서 서명하세요.

```sh
cd mobile/ipad
xcodebuild -project TabletControl.xcodeproj -scheme TabletControl -configuration Debug -destination 'generic/platform=iOS Simulator' -derivedDataPath build CODE_SIGNING_ALLOWED=NO build
xcodebuild -project TabletControl.xcodeproj -scheme TabletControl -configuration Release -destination 'generic/platform=iOS' -derivedDataPath build CODE_SIGNING_ALLOWED=NO build
node --test Tests/connection.test.mjs
```

테스트는 Mac에서 Swift와 Node.js 22.12 이상으로 주소 검증, 메인·참여자 인증, 자동 연결과 삭제, 리디렉션 차단과 WebKit 구성을 확인합니다. 테스트용 번들 버전으로 웹뷰의 버전 전달, 업데이트 요청, 빌드 비교와 배포 링크 검증도 확인합니다. 실제 키체인과 외부 배포 서비스는 사용하지 않습니다.

시뮬레이터에서는 QR 스캔 대신 연결 주소를 붙여넣으세요.
