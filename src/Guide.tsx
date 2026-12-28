import { useState, type ToggleEvent } from 'react'
import { Link2, MousePointer2, Paperclip, Tablet } from 'lucide-react'
import { Button, Modal } from './controls'
import './guide.css'

function revealSteps({ currentTarget }: ToggleEvent<HTMLDetailsElement>) {
  if (currentTarget.open) currentTarget.scrollIntoView({ block: 'start' })
}

function TabletGuide({ port }: { port: number }) {
  return (
    <>
      <h3>같은 Wi-Fi에서 연결하기</h3>
      <p>Mac과 태블릿에서 TabletControl을 여세요. 태블릿에 앱이 없으면 브라우저로도 연결할 수 있습니다.</p>
      <ol>
        <li>
          두 기기를 같은 개인 Wi-Fi에 연결하세요. Mac에서 <strong>태블릿 연결 → 연결 시작</strong>을 누르고 QR
          코드 옆에서 태블릿과 같은 네트워크의 <strong>Wi-Fi</strong> 주소를 고르세요.
        </li>
        <li>
          태블릿 앱에서 <strong>QR 코드 스캔</strong>을 누르세요. Mac에서 <strong>주소 복사</strong>를 누르고
          태블릿 앱에 붙여넣어도 됩니다. 브라우저로 열려면 태블릿 기본 카메라로 스캔하세요.
        </li>
        <li>
          Mac 앱이나 웹에서 작업 중인 화면이 태블릿에 열립니다. 어느 쪽에서 그리거나 레이어를 수정해도 두
          화면에 함께 반영됩니다. 숨긴 레이어도 전송되므로 메인 QR 코드는 본인만 사용하세요.
        </li>
      </ol>
      <h3>다음부터 자동으로 연결하기</h3>
      <p>
        처음 한 번만 메인 QR 코드를 스캔하세요. 다음부터는 같은 주소에서 Mac과 태블릿 앱을 열면 자동으로
        연결됩니다. 태블릿을 먼저 켜도 Mac이 켜질 때까지 다시 시도합니다. USB를 쓰면 포트 전달도 켜세요.
      </p>
      <p>
        연결을 유지하려면 앱만 닫으세요. Mac에서 <strong>연결 해제</strong>를 누르면 모든 기기의 등록이
        삭제됩니다. Mac 주소가 바뀌거나 등록을 지웠다면 새 QR 코드를 스캔하세요. 참여자 초대는 저장되지
        않습니다.
      </p>
      <p className="tip">
        Wi-Fi의 HTTP 연결은 암호화되지 않습니다. QR 코드와 주소에는 연결 키가 있으니 다른 사람과 공유하지
        마세요.
      </p>
      <details onToggle={revealSteps}>
        <summary>갤럭시 탭과 iPad에 앱 설치하기</summary>
        <ul>
          <li>
            갤럭시 탭에서는 Mac에서 받은 <code>TabletControl.apk</code>를 내 파일에서 열어 설치하세요.
          </li>
          <li>
            iPad에서는 Mac의 Xcode에서 iPad용 프로젝트를 여세요. 서명 팀과 연결한 iPad를 선택하고
            <strong> Run</strong>을 누르세요. 로컬 네트워크 접근을 허용하세요.
          </li>
        </ul>
        <p>
          앱을 열고 메인 QR 코드나 본인에게 온 참여자 초대 링크로 연결하세요. 다른 기기로 전환하려면
          편집기에서 <strong>Mac 연결됨 → 다른 Mac에 연결</strong>을 누르세요. 참여자에게는 이름이 표시됩니다.
        </p>
      </details>
      <details onToggle={revealSteps}>
        <summary>태블릿 앱 설치와 업데이트</summary>
        <ol>
          <li>
            갤럭시 탭에서 Mac에 연결하면 새 버전이 있을 때만 업데이트 창이 열립니다. 자동 연결도 지원합니다.
            창을 닫았다면 <strong>Mac 연결됨 → 앱 업데이트</strong>를 누르세요.
          </li>
          <li>
            <strong>업데이트</strong>를 누르면 설치 파일을 받아 검증한 뒤 Android 설치 화면이 열립니다.
            1.1에서는 버튼 이름이 <strong>다운로드</strong>입니다. 설치 권한을 요청하면 연결한 Mac을 확인하고
            설정에서 <strong>이 출처 허용</strong>을 켠 뒤 돌아오세요.
          </li>
          <li>
            <strong>1.0을 쓰는 경우</strong> 한 번만 <strong>설치 주소 복사</strong>를 눌러 Chrome 주소창에
            붙여넣고, 받은 <code>TabletControl.apk</code>를 열어 업데이트하세요. 주소는 10분간 유효합니다.
          </li>
          <li>
            앱을 처음 설치할 때는 Mac의 <strong>태블릿 연결 → 갤럭시 탭 설치 QR</strong>을 기본 카메라로
            스캔하세요. 연결 중에는 <strong>연결 관리</strong>에서 열 수 있습니다.
          </li>
          <li>
            iPad는 Xcode에서 같은 서명 팀과 번들 ID로 다시 실행하세요. Apple 배포 링크가 설정되어 있으면{' '}
            <strong>Apple에서 열기</strong>를 선택할 수 있습니다.
          </li>
        </ol>
        <p>
          설치 전 작업을 저장하세요. 기존 앱을 삭제할 필요는 없습니다. 웹 편집기는 Mac에 연결해 다시 열면
          갱신됩니다.
        </p>
      </details>
      <details onToggle={revealSteps}>
        <summary>갤럭시 탭 · USB로 연결하기</summary>
        <ol>
          <li>
            갤럭시 탭의 설정 → 태블릿 정보 → 소프트웨어 정보에서 빌드번호를 7번 눌러 개발자 옵션을 열고 USB
            디버깅을 켜세요. 데이터 전송용 케이블로 Mac에 연결하고 신뢰하는 Mac에만 디버깅을 허용하세요.
          </li>
          <li>
            Mac의 Chrome에서 <code>chrome://inspect/#devices</code>를 열고{' '}
            <strong>Discover USB devices</strong>를 켜세요. 태블릿 이름이 보이면{' '}
            <strong>Port forwarding</strong>을 누르세요.
          </li>
          <li>
            왼쪽에는 <code>{port}</code>, 오른쪽에는 <code>127.0.0.1:{port}</code> 주소를 입력하세요.
            <strong> Enable port forwarding</strong>을 켜고 <strong>Done</strong>을 누르세요.
          </li>
          <li>
            Mac의 TabletControl에서 연결을 시작하고 <strong>Android USB</strong>를 고르세요. 갤럭시 탭의
            Chrome에서 <code>http://localhost:{port}</code>를 열고 <strong>Mac 연결 → QR 코드 스캔</strong>
            으로 연결하세요.
          </li>
        </ol>
        <p>사용 후 포트 전달과 USB 디버깅을 끄세요. iPad에서는 Wi-Fi나 HTTPS를 이용하세요.</p>
      </details>
      <details onToggle={revealSteps}>
        <summary>인터넷 · HTTPS로 연결하기</summary>
        <ol>
          <li>
            외부 접속에는 Tailscale Serve를 사용할 수 있습니다. Wi-Fi와 USB 연결에는 필요하지 않습니다. 두
            기기를 같은 Tailscale 네트워크에 연결하세요. Mac에서 기존 서버를 중지하고 태블릿 포트만
            공유하세요. Mac 관리 포트 <code>4173</code>은 공유하지 마세요.
            <code className="guide-command">tailscale serve {port}</code>
          </li>
          <li>
            Serve를 켜 둔 채 프로젝트 폴더에서 새 터미널을 여세요. 아래 예시 주소를 Serve에 표시된 HTTPS
            주소로 바꾸고 끝의 슬래시는 빼세요.
            <code className="guide-command">
              {port !== 4174 && `TABLET_PORT=${port} `}TABLET_BIND=127.0.0.1
              TABLET_ORIGIN=https://my-mac.example.ts.net npm start
            </code>
          </li>
          <li>
            Mac에서 <code>http://localhost:4173</code>을 다시 열고 연결을 시작하세요.{' '}
            <strong>인터넷 · HTTPS</strong>를 고르고 태블릿으로 새 QR 코드를 스캔하세요.
          </li>
        </ol>
      </details>
      <details onToggle={revealSteps}>
        <summary>iPad와 Android 홈 화면에 설치하기</summary>
        <p>태블릿에서 HTTPS 주소나 Android USB의 localhost 주소로 여세요.</p>
        <ul>
          <li>
            <strong>iPad</strong>는 Safari의 공유 메뉴에서 <strong>홈 화면에 추가</strong>를 누르고 웹 앱으로
            열기를 켜세요.
          </li>
          <li>
            <strong>Android</strong>는 Chrome 메뉴에서 <strong>앱 설치</strong> 또는{' '}
            <strong>홈 화면에 추가</strong>를 누르세요.
          </li>
        </ul>
        <p>
          설치한 앱에서 연결이 풀렸다면 <strong>Mac 연결 → QR 코드 스캔</strong>으로 설치할 때와 같은 주소의
          QR 코드를 읽으세요. 연결 주소를 붙여넣고 <strong>Mac에 연결</strong>을 눌러도 됩니다.
        </p>
      </details>
    </>
  )
}

function ScreenGuide() {
  return (
    <>
      <h3>Mac에서 공유할 화면 고르기</h3>
      <p>Mac에서 연결을 시작한 뒤 TabletControl 창을 열어 두세요.</p>
      <ul>
        <li>
          <strong>웹</strong>에서 localhost 또는 HTTPS 주소와 기기 크기를 지정하고{' '}
          <strong>웹 조작 시작</strong>을 누르세요. 별도 Chrome 세션이 열리며 이 주소와 다른 출처의 리소스는
          차단됩니다. 개인 Chrome의 로그인을 쓰려면 앱 · 데스크톱에서 해당 창을 고르세요.
        </li>
        <li>
          <strong>앱 · 데스크톱 → 창 목록 불러오기</strong>에서 실행 중인 앱이나 에뮬레이터 창을 고르세요.
          <strong> 앱 조작 시작</strong>을 누른 뒤 그 창을 맨 앞으로 가져와야 입력할 수 있습니다.
        </li>
        <li>
          <strong>보기 전용 → 창 공유</strong>로 탭이나 창을 고르면 Mac에서 조작하고 태블릿에서 화면을 보거나
          고정해 편집할 수 있습니다.
        </li>
      </ul>
      <p className="tip">
        앱 조작에는 macOS 14.2 이상과 Xcode 명령줄 도구가 필요합니다. Mac의 시스템 설정 → 개인정보 보호 및
        보안에서 서버를 실행한 앱에
        <strong> 화면 기록</strong>과 <strong>손쉬운 사용</strong>을 허용하세요. T3 Code (Beta)에서 서버를
        실행했다면 해당 앱을, 터미널에서 직접 실행했다면 터미널을 확인하세요.
      </p>
      <details onToggle={revealSteps}>
        <summary>로컬 웹 로그인 유지와 초기화</summary>
        <p>
          <code>localhost</code>, <code>127.0.0.1</code>, <code>[::1]</code>의 HTTP·HTTPS 사이트에서
          로그인하면 이 Mac의 TabletControl이 로그인 상태를 저장합니다. 프로토콜·호스트·포트가 같으면 경로나
          기기가 달라도 이어서 쓸 수 있습니다. 사이트에서 세션 쿠키만 사용하면 Mac 앱이나 서버를 종료할 때
          로그인이 풀립니다.
        </p>
        <p>
          개인 Chrome, 다른 출처, 한 장만 찍는 웹 캡처와는 로그인을 공유하지 않습니다. 외부 HTTPS 사이트의
          로그인은 웹 조작을 끝내면 사라집니다.
        </p>
        <p>
          조작을 종료하고 Mac의 <strong>서비스 연결</strong> 또는 <strong>연결 관리</strong>에서 웹 주소를
          입력하세요. 바로가기가 있으면 태블릿 연결 창에서도 서비스 연결을 열 수 있습니다.
        </p>
        <p>
          <strong>로그인 초기화</strong>를 누르고 주소를 확인한 뒤 <strong>삭제 확인</strong>을 누르면 해당
          주소의 로그인 정보와 사이트 데이터가 삭제됩니다.
        </p>
      </details>
      <details onToggle={revealSteps}>
        <summary>웹 주소와 앱 파일을 저장해 바로 연결하기</summary>
        <p>
          Mac에서 웹 주소를 입력하고 <strong>웹 주소 저장</strong>을 누르거나 앱 · 데스크톱에서{' '}
          <strong>앱 파일 선택</strong>으로 .app을 고르세요. 편집기의 <strong>바로 연결</strong>은 마지막에
          저장한 대상을 엽니다. 다른 대상은 연결 설정의 목록에서 고르세요.
        </p>
        <p>
          창이 여럿이면 창 목록에서 선택하세요. <strong>보기 전용 공유</strong>는 화면 기록 권한만 사용합니다.
        </p>
      </details>
      <details onToggle={revealSteps}>
        <summary>참여자 초대와 레이어 가져오기</summary>
        <ol>
          <li>
            Mac에서 <strong>화면 공유</strong>를 열고 이름별로 초대 링크를 만드세요. 메인 전용 QR은 본인
            기기에만 사용하세요.
          </li>
          <li>
            갤럭시 탭과 iPad 앱에서는 첫 화면에서 참여자 QR 코드를 스캔하거나 초대 링크를 붙여넣으세요.
            브라우저에서는 링크를 열고, Mac 앱에서는 <strong>화면 공유 → 초대 링크로 참여</strong>를
            선택하세요.
          </li>
          <li>
            메인이 <strong>현재 화면으로 공동 편집 시작</strong>을 누르면 초대 링크를 연 참여자의 편집기에
            펜이 선택됩니다. 자신의 레이어에 바로 그리거나 도형과 텍스트를 추가하세요.
          </li>
          <li>
            개인 작업이 남아 있으면 자동으로 전환하지 않습니다. 필요한 작업을 PNG로 저장한 뒤{' '}
            <strong>공동 편집 열기</strong>를 누르세요.
          </li>
          <li>
            레이어 패널에서 사람 이름 옆의 눈 아이콘으로 표시를 바꾸세요. 이름을 펼치면 개별 항목이나 전체를
            내 레이어로 복사할 수 있습니다.
          </li>
          <li>
            참여자도 화면을 캡처하고 PNG로 저장할 수 있습니다. 실제 조작과 T3 Code 입력은 메인만 할 수
            있습니다.
          </li>
          <li>초대를 해제하면 해당 참여자의 서버 레이어가 사라집니다. 필요한 항목은 미리 가져오세요.</li>
        </ol>
      </details>
      <details onToggle={revealSteps}>
        <summary>Mac 앱 창 옮기기와 웹 화면 표시</summary>
        <p>
          <strong>화면 설정</strong>은 메인 태블릿과 Mac에서만 사용할 수 있습니다. 초대된 참여자에게는 버튼이
          보이지 않습니다.
        </p>
        <ol>
          <li>
            Mac이나 메인 태블릿에서 <strong>화면 설정</strong>을 열고 모니터를 선택하세요. Mac 앱에서는
            <strong> 앱 창 이동</strong>으로 창을 옮깁니다. 웹에서는 <strong>모니터에 표시</strong>로 별도
            표시 창을 엽니다.
          </li>
          <li>
            웹에서 연 표시 창은 태블릿의 모니터 아이콘으로 일시 정지하거나 재개할 수 있습니다.
            <strong> 화면 설정 → 표시 종료</strong>로 창을 닫아도 편집은 계속 동기화됩니다.
          </li>
        </ol>
        <p>저장하거나 첨부하는 PNG의 내용과 해상도는 그대로입니다.</p>
        <p>
          웹에서 별도 표시 창을 열려면 Mac에 Xcode 명령줄 도구가 필요합니다. 조작할 앱은 TabletControl과
          겹치지 않는 화면에 두세요.
        </p>
      </details>
      <h3>태블릿에서 조작하고 편집하기</h3>
      <ol>
        <li>
          <strong>화면 조작</strong>을 누르면 그리던 자리에서 웹이나 앱을 조작할 수 있습니다. 웹 화면 위에서
          휴대폰이나 태블릿을 고르면 페이지가 해당 기기 크기에 맞게 바뀝니다.
        </li>
        <li>
          웹 화면에서 메뉴나 버튼 위에 마우스를 올리면 클릭하지 않아도 사이트의 메뉴나 도움말이 나타납니다.
          펜을 화면에 가까이 댔을 때 위치를 감지하는 기기에서는 펜으로도 볼 수 있습니다.
        </li>
        <li>
          <strong>자동</strong>에서는 펜이나 마우스로 글자를 쓸어 선택하고 손가락으로 스크롤합니다. 손가락으로
          글자를 고르려면 <strong>텍스트 선택</strong>을 누르세요. Mac 앱에서는 손을 뗀 뒤 선택됩니다. 선택한
          글자는 <strong>복사</strong>로 복사하세요.
        </li>
        <li>
          화면 위의 화살표로 이전 페이지와 다음 페이지를 오가고, 원형 화살표로 새로고침하세요. Mac 앱에서는
          선택한 창의 메뉴에서 사용할 수 있는 기능만 실행됩니다.
        </li>
        <li>
          웹사이트에서 새 탭 링크를 누르면 같은 출처의 페이지가 열립니다. <strong>현재 탭 닫기</strong>를
          누르면 원래 탭으로 돌아갑니다.
        </li>
        <li>
          사이트의 첨부 버튼을 누르고 이 기기의 파일을 고르세요. 선택기가 바로 열리지 않으면{' '}
          <strong>파일 선택</strong>을 누르세요. 한 번에 최대 20개, 합계 20MB까지 전달할 수 있습니다.
        </li>
        <li>
          입력란을 누르고 <kbd>⌘V</kbd>, <kbd>Ctrl+V</kbd> 또는 <strong>붙여넣기</strong>를 누르세요. Mac에서
          복사한 글이나 이미지를 넣을 수 있습니다. 웹 화면에서 더 최근에 복사하거나 잘라낸 글이 있으면 그 글을
          붙여넣습니다.
        </li>
        <li>
          지금 보이는 장면에 그리려면 <strong>화면 고정 후 편집</strong>을 누르세요. 이전 그림을 이어서
          그리려면 <strong>편집기로 돌아가기</strong>를 누르세요.
        </li>
        <li>
          상단에서 <strong>손가락 그리기</strong>를 켜면 한 손가락으로 바로 그릴 수 있습니다.{' '}
          <strong>펜 전용</strong>에서는 손가락으로 화면을 이동합니다. 두 손가락으로는 어느 모드에서나
          확대하거나 이동할 수 있습니다.
        </li>
        <li>
          펜을 떼고 다시 그려도 같은 레이어에 이어집니다. 오른쪽 <strong>+</strong>로 빈 레이어를 만들거나
          레이어 이름을 눌러 그릴 곳을 바꾸세요. 직선·화살표·텍스트는 만들 때마다 새 레이어에 들어갑니다.
        </li>
        <li>
          레이어 왼쪽의 점 여섯 개를 잡고 위아래로 끌어 보라색 선이 원하는 위치에 오면 놓으세요. 목록 위에
          있는 레이어가 화면에서 더 앞에 보입니다. 한 칸씩 옮길 때는 목록 아래 화살표를 누르세요.
        </li>
        <li>
          <strong>색상</strong> 옆의 스포이트를 누르고 화면에서 원하는 색을 짚으세요. 누른 채 움직이며 색을
          확인하고 손을 떼면 사용 중인 도구나 선택한 항목에 적용됩니다.
        </li>
        <li>
          <strong>텍스트</strong>를 고르고 글자를 넣을 곳을 한 번 누르세요. 손을 뗀 뒤 문구를 입력하고
          <strong> 텍스트 적용</strong>을 누르세요.
        </li>
        <li>
          <strong>선택 · 이동</strong>으로 글자를 누르면 그 문구만 옮기거나 수정할 수 있습니다. 빈 곳을 누르면
          선택이 풀리고 그리던 레이어는 유지됩니다. 레이어 전체를 옮기려면 오른쪽에서 레이어 이름을 누르세요.
        </li>
        <li>
          <strong>영역 선택</strong>으로 상자를 그리거나 레이어 이름을 누르면 흰 사각형이 나타납니다. 좌우 변
          가운데를 끌면 너비만, 위아래 변 가운데를 끌면 높이만 바뀝니다. 모서리를 끌면 비율이 유지됩니다.
          <strong> 선택 · 이동</strong>에서 오른쪽 아래 원은 중심을 고정한 채 크기를 바꾸고 위쪽 원은
          회전합니다.
        </li>
        <li>
          <strong>복사</strong>를 누른 뒤 원하는 지점을 0.5초간 누르고 <strong>붙여넣기</strong>를 선택하세요.
          바로 붙이려면 복사 옆의 버튼을 누르세요. 글자와 레이어는 계속 편집할 수 있고,{' '}
          <strong>영역 선택</strong>으로 복사한 부분은 배경을 포함한 이미지로 붙습니다.
        </li>
        <li>
          <strong>자</strong>로 두 점을 누르거나 드래그하면 편집 중인 이미지의 픽셀로 거리가 표시됩니다.
          가로나 세로로 고정할 수도 있습니다. 첫 점을 취소하려면 안내 옆의 ×를 누르세요.
        </li>
        <li>
          측정할 때마다 새 레이어가 생깁니다. <strong>선택 · 이동</strong>으로 양 끝점을 조절하세요. PNG나
          첨부 이미지에서 뺄 측정선은 오른쪽 눈 아이콘으로 숨기세요.
        </li>
        <li>
          <strong>실행 취소</strong>와 <strong>다시 실행</strong>은 선택한 레이어에만 적용됩니다. 다른
          레이어에 그려도 이 레이어의 다시 실행 기록은 남습니다. 레이어를 삭제한 직후에는 실행 취소로 복원할
          수 있습니다.
        </li>
        <li>
          같은 기기에서 앱을 다시 열거나 같은 브라우저 주소로 돌아오면 마지막 그림과 편집 기록이 복원됩니다.
          태블릿은 같은 Mac에 다시 연결하고, Mac에 다른 그림이 열려 있다면 그 그림으로 시작합니다.
        </li>
        <li>
          왼쪽 <strong>지우개</strong>를 누르세요. <strong>영역 삭제</strong>는 선택한 레이어에서 지나간
          부분만 지우고, <strong>레이어별 삭제</strong>는 닿은 레이어 전체를 지웁니다. 잠그거나 숨긴 레이어는
          레이어별 삭제에서 제외됩니다.
        </li>
        <li>
          갤럭시 탭 앱 1.3부터는 S펜을 화면 가까이에서 띄운 채 옆 버튼을 누르면 지우개로 바뀝니다. 지우기
          시작한 뒤에는 버튼을 놓아도 펜촉을 뗄 때까지 계속 지워집니다. 브라우저에서 버튼이 인식되지 않으면
          왼쪽 지우개를 누르세요.
        </li>
        <li>
          <strong>영역 선택</strong>으로 상자를 그린 뒤 휴지통을 누르면 선택한 레이어에서 상자 안만 지웁니다.
          원본 화면만 있으면 상자 왼쪽 위의 색으로 가립니다. 상자 안을 끌어 옮기거나
          <strong> 선택 취소</strong>를 눌러 상자를 닫을 수 있습니다.
        </li>
        <li>
          레이어 옆 휴지통은 그 항목만 지웁니다. 아래 <strong>전체 삭제</strong>는 확인 후 잠근 항목을 포함해
          내 레이어를 모두 지웁니다. 원본은 그대로 남습니다.
        </li>
        <li>
          다른 앱에 첨부했다면 조작할 창을 다시 맨 앞으로 가져오고 <strong>화면 조작</strong>을 누르세요.
          작업을 마치면 Mac에서 <strong>조작 종료</strong>를 누르세요.
        </li>
      </ol>
    </>
  )
}

function AttachmentGuide() {
  return (
    <>
      <h3>이미지를 받을 Mac 앱 고르기</h3>
      <p>
        Mac의 <strong>태블릿 연결</strong> 창에서 <strong>자동 붙여넣기</strong>를 켜고{' '}
        <strong>이미지 받을 앱</strong>을 확인하세요. 연결 후에는 <strong>연결 관리</strong> 또는{' '}
        <strong>조작 관리</strong>에서 바꿀 수 있습니다.
      </p>
      <ul>
        <li>
          기본값은 <strong>T3 Code</strong>입니다. Mac 클립보드로 이미지를 전달하므로 T3 Code API 연결은 필요
          없습니다.
        </li>
        <li>
          <strong>다른 앱</strong>에 첨부하려면 Mac에서 그 앱을 열고 <strong>앱 목록 불러오기</strong>를 눌러
          선택하세요. 이미지 붙여넣기를 지원하는 앱을 고르세요.
        </li>
      </ul>
      <h3>화면 일부만 첨부하기</h3>
      <p>
        편집기 상단에서 <strong>부분 첨부</strong>를 누르고 원하는 범위를 드래그하세요. 밝게 남은 영역을
        확인한 뒤 <strong>T3 Code에 첨부</strong>를 누르세요. 다시 드래그하면 범위가 바뀌고, 취소하면 편집기로
        돌아갑니다. 자동 붙여넣기를 껐다면 <strong>부분 복사</strong>를 선택하세요.
      </p>
      <h3>요청 문구 작성하기</h3>
      <p>
        메인은 편집기 위 말풍선 버튼에서 <strong>T3 Code 문구 작성</strong>을 엽니다. 이미지와 문구를 각각
        붙여넣고 확인한 뒤 직접 전송하세요. 자동 붙여넣기를 끄면 문구만 클립보드로 복사할 수 있습니다.
      </p>
      <h3>입력창에 자동으로 붙여넣기</h3>
      <ol>
        <li>
          Mac의 시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에서 TabletControl을 실행한 앱에 권한을
          허용하세요.
        </li>
        <li>
          선택한 앱을 Mac에서 맨 앞으로 가져와 일반 입력창을 클릭하세요. T3 Code에서는 원하는 채팅의 입력창을
          클릭하세요.
        </li>
        <li>
          태블릿에서 <strong>T3 Code에 첨부</strong> 또는 선택한 앱 이름이 표시된 첨부 버튼을 누르세요.
          TabletControl은 메시지를 자동 전송하지 않습니다. 이미지를 확인한 뒤 직접 보내세요.
        </li>
      </ol>
      <p className="tip">
        <strong>직접 붙여넣으려면</strong> 자동 붙여넣기를 끄고 태블릿에서 <strong>Mac에 복사</strong>를
        누르세요. 자동 첨부가 안 되고 복사만 됐을 때도 Mac 입력창에서 <kbd>⌘V</kbd>를 누르세요.
      </p>
    </>
  )
}

export function Guide({
  close,
  connect,
  guestPort = 4174,
}: {
  close: () => void
  connect: () => void
  guestPort?: number
}) {
  const [current, setCurrent] = useState(0)
  const topics = [
    { label: '태블릿 연결', icon: Tablet, content: <TabletGuide port={guestPort || 4174} /> },
    { label: '화면 조작', icon: MousePointer2, content: <ScreenGuide /> },
    { label: 'T3 Code · 앱 첨부', icon: Paperclip, content: <AttachmentGuide /> },
  ]
  return (
    <Modal title="연결 가이드" close={close}>
      <div className="guide-topics" role="group" aria-label="가이드 주제">
        {topics.map(({ label, icon }, index) => (
          <Button
            key={label}
            label={label}
            icon={icon}
            active={current === index}
            onClick={() => setCurrent(index)}
          >
            {label}
          </Button>
        ))}
      </div>
      <section className="guide" key={current} aria-label={topics[current].label} tabIndex={0}>
        {topics[current].content}
      </section>
      <Button label="연결 설정 열기" icon={Link2} className="primary full" onClick={connect}>
        연결 설정 열기
      </Button>
    </Modal>
  )
}
