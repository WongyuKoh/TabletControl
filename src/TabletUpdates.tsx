import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, Download, RefreshCw, X } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { Button, Modal } from './controls'
import './updates.css'

declare global {
  interface Window {
    TabletControlUpdate?: { postMessage(action: 'check'): void }
  }
}

type Release = { versionCode: number; versionName: string }
type Platform = 'android' | 'ipad'
export type Releases = {
  android?: Release & { packageName: string; size: number; sha256: string }
  ipad?: Release & { url?: string }
}
type Installed = Release & { platform: Platform; legacy?: boolean }

function installedBuild(): Installed | undefined {
  const agent = navigator.userAgent
  if (!/\bTabletControlTablet\/1\.0\b/.test(agent)) return
  const match = /\bTabletControl(Android|IPad)\/(\d+)\/(\d+(?:\.\d+){1,3})(?:\s|$)/.exec(agent)
  if (match)
    return {
      platform: match[1] === 'Android' ? 'android' : 'ipad',
      versionCode: Number(match[2]),
      versionName: match[3],
    }
  // The first native builds only advertised the WebView protocol version.
  if (/\bTabletControl(?:Android|IPad)\//.test(agent)) return
  const platform = /\bAndroid\b/.test(agent)
    ? 'android'
    : /\b(iPad|Macintosh)\b/.test(agent)
      ? 'ipad'
      : undefined
  if (platform) return { platform, versionCode: 1, versionName: '1.0', legacy: true }
}
export const installed = installedBuild()

export function comparison(manifest: Releases) {
  if (!installed) return
  const available = manifest[installed.platform]
  if (
    !available ||
    !Number.isSafeInteger(available.versionCode) ||
    available.versionCode < 1 ||
    typeof available.versionName !== 'string' ||
    !/^\d+(?:\.\d+){1,3}$/.test(available.versionName)
  )
    return
  if (installed.platform === 'android' && manifest.android?.packageName !== 'local.tabletcontrol.tablet')
    return
  return {
    installed,
    available,
    newer: available.versionCode > installed.versionCode,
    canInstall: !installed.legacy && (installed.platform === 'android' || !!manifest.ipad?.url),
  }
}
export type Comparison = NonNullable<ReturnType<typeof comparison>>

export function UpdateDialog({
  info,
  close,
  saving,
  failed,
}: {
  info: Comparison
  close: () => void
  saving: boolean
  failed: boolean
}) {
  const { installed: current, available, canInstall } = info
  const android = current.platform === 'android'
  const [flushed, setFlushed] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    void Promise.resolve(window.tabletControlFlush?.()).then(() => setFlushed(true))
  }, [])
  const action = android ? '업데이트' : 'Apple에서 열기'
  return (
    <Modal title="태블릿 앱 업데이트" close={close}>
      <p>이 Mac에 {android ? '갤럭시 탭' : 'iPad'}용 새 버전이 있습니다.</p>
      <div className="versions">
        <div>
          <span>설치됨</span>
          <strong>
            {current.versionName} <small>({current.versionCode})</small>
          </strong>
        </div>
        <ArrowRight size={18} aria-hidden="true" />
        <div>
          <span>새 버전</span>
          <strong>
            {available.versionName} <small>({available.versionCode})</small>
          </strong>
        </div>
      </div>
      {canInstall ? (
        <p>
          {android
            ? '설치 파일을 받은 뒤 Android에서 업데이트를 확인하세요. 설치 중에는 앱이 닫힙니다.'
            : 'Apple의 배포 페이지에서 업데이트를 확인하세요.'}
        </p>
      ) : android ? (
        <p>
          처음 한 번은 Mac에서 <strong>연결 관리 → 갤럭시 탭 설치 QR</strong>을 여세요. 태블릿의 기본 카메라로
          스캔한 뒤 받은 APK를 열고 업데이트하세요.
        </p>
      ) : (
        <p>
          Mac에서 Xcode로 TabletControl iPad 프로젝트를 열고 이 iPad를 선택한 뒤 <strong>Run</strong>을
          누르세요. 기존 앱과 같은 서명 팀과 번들 ID를 사용하세요.
        </p>
      )}
      {failed && <p role="alert">작업을 저장하지 못했습니다. 먼저 그림을 PNG로 저장하세요.</p>}
      {unavailable && (
        <p role="alert">
          앱에서 설치를 시작하지 못했습니다. Mac의 갤럭시 탭 설치 QR을 기본 카메라로 스캔하세요.
        </p>
      )}
      <div className="update-actions">
        <Button label={canInstall ? '나중에' : '확인'} icon={X} onClick={close}>
          {canInstall ? '나중에' : '확인'}
        </Button>
        {canInstall && (
          <Button
            label={action}
            icon={Download}
            className="primary"
            disabled={!flushed || saving || failed}
            onClick={() => {
              if (android) {
                if (!window.TabletControlUpdate) return setUnavailable(true)
                window.TabletControlUpdate.postMessage('check')
              } else window.location.assign('tabletcontrol://update')
              close()
            }}
          >
            {action}
          </Button>
        )}
      </div>
    </Modal>
  )
}

export type InstallLink = { path: string; expires: number }
export function Installer({
  release,
  link,
  origins,
  renew,
  back,
  close,
  busy,
  error,
}: {
  release: NonNullable<Releases['android']>
  link: InstallLink
  origins: string[]
  renew: () => void
  back: () => void
  close: () => void
  busy: boolean
  error: string
}) {
  const [choice, setChoice] = useState(origins[0])
  const [now, setNow] = useState(Date.now)
  const origin = origins.includes(choice) ? choice : origins[0]
  const seconds = Math.max(0, Math.ceil((link.expires - now) / 1000))
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <Modal title="갤럭시 탭 설치 QR" close={close}>
      <div className="install-qr">
        {seconds ? (
          <QRCodeSVG title="APK 다운로드 전용 QR 코드" value={origin + link.path} size={206} marginSize={4} />
        ) : (
          <p>설치 QR이 만료되었습니다.</p>
        )}
        <strong>
          TabletControl {release.versionName} · {(release.size / 1048576).toFixed(1)} MB
        </strong>
        <p className="small">
          {seconds
            ? '남은 시간 ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
            : '새 QR을 발급해 주세요.'}
        </p>
      </div>
      <select aria-label="설치 파일 연결 경로" value={origin} onChange={(e) => setChoice(e.target.value)}>
        {origins.map((url) => (
          <option key={url} value={url}>
            {url.startsWith('https:')
              ? 'HTTPS'
              : url.startsWith('http://localhost:')
                ? 'Android USB'
                : 'Wi-Fi'}{' '}
            · {new URL(url).host}
          </option>
        ))}
      </select>
      <p>
        갤럭시 탭의 <strong>기본 카메라</strong>로 스캔한 뒤 다운로드한 APK를 열고 설치 또는 업데이트를
        누르세요.
      </p>
      <p className="small">
        설치 파일만 받을 수 있습니다. 앱 안에서는 메인 연결 QR을 스캔하면 버전을 자동으로 확인합니다.
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="update-actions">
        <Button label="연결 설정으로 돌아가기" icon={ArrowLeft} onClick={back}>
          돌아가기
        </Button>
        <Button label="새 QR 발급" icon={RefreshCw} disabled={busy} onClick={renew}>
          새 QR 발급
        </Button>
      </div>
    </Modal>
  )
}
