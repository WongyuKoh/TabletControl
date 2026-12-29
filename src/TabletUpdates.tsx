import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Copy, Download, RefreshCw, X } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { Button, Modal } from './controls'
import './updates.css'

declare global {
  interface Window {
    TabletControlUpdate?: { postMessage(action: 'check'): void }
    tabletControlPlatform?: 'darwin' | 'win32'
  }
}

// WKWebView와 Electron preload가 관리 화면에만 주입한다. 일반 브라우저에서는 표시하지 않는다.
export const desktopApp =
  typeof window !== 'undefined' &&
  (window.tabletControlPlatform === 'darwin' || window.tabletControlPlatform === 'win32')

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

export type InstallLink = { path: string; expires: number }
type IssueLink = (signal: AbortSignal) => Promise<InstallLink>

export type DesktopUpdateState = {
  currentVersion: string
  latestVersion?: string
  available: boolean
  status: 'checking' | 'idle' | 'available' | 'downloading' | 'installing' | 'error'
  progress?: number
  error?: string
}

// The 1.0 WebView blocks both external navigation and APK downloads.
// Prepare a short-lived file URL so the tap itself can copy it on unencrypted LANs.
function BrowserInstall({ issueLink, close }: { issueLink: IssueLink; close: () => void }) {
  const [attempt, setAttempt] = useState(0)
  const [link, setLink] = useState<InstallLink>()
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    let timer: number
    setError('')
    setStatus('')
    setLink(undefined)
    issueLink(controller.signal).then(
      (issued) => {
        if (controller.signal.aborted) return
        setLink(issued)
        timer = window.setTimeout(() => {
          setLink(undefined)
          setStatus('')
          setError('설치 주소가 만료되었습니다.')
        }, issued.expires - Date.now())
      },
      () => {
        if (!controller.signal.aborted) setError('설치 주소를 받지 못했습니다. Mac 연결을 확인하세요.')
      },
    )
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [issueLink, attempt])

  async function copy() {
    const field = input.current
    if (!field || !link) return
    if (link.expires <= Date.now()) return setAttempt((value) => value + 1)
    field.focus()
    field.select()
    let copied = false
    try {
      copied = document.execCommand('copy')
    } catch {
      /* Some WebViews expose only the asynchronous clipboard API. */
    }
    if (!copied && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(field.value)
        copied = true
      } catch {
        /* Keep the URL selected for manual copy. */
      }
    }
    setStatus(
      copied
        ? '복사했습니다. Chrome 주소창에 붙여넣으세요.'
        : '주소를 길게 눌러 복사한 뒤 Chrome에 붙여넣으세요.',
    )
  }
  return (
    <>
      <p>
        이번 한 번만 설치 주소를 <strong>Chrome 주소창</strong>에 붙여넣고 받은{' '}
        <strong>TabletControl.apk</strong>를 열어 업데이트하세요. 다음부터는 앱에서 바로 설치할 수 있습니다.
      </p>
      {link && (
        <input
          ref={input}
          aria-label="APK 설치 주소"
          readOnly
          value={location.origin + link.path}
          onClick={(e) => e.currentTarget.select()}
        />
      )}
      {error ? (
        <p role="alert">{error}</p>
      ) : (
        <p className="small" role="status">
          {status || (link ? '설치 주소는 10분간 유효합니다.' : '설치 주소를 준비하고 있습니다.')}
        </p>
      )}
      <div className="update-actions">
        <Button label="나중에" icon={X} onClick={close}>
          나중에
        </Button>
        {error ? (
          <Button
            label="새 주소 받기"
            icon={RefreshCw}
            className="primary"
            onClick={() => setAttempt(attempt + 1)}
          >
            새 주소 받기
          </Button>
        ) : (
          <Button label="설치 주소 복사" icon={Copy} className="primary" disabled={!link} onClick={copy}>
            설치 주소 복사
          </Button>
        )}
      </div>
    </>
  )
}

export function UpdateDialog({
  info,
  close,
  saving,
  failed,
  issueLink,
}: {
  info: Comparison
  close: () => void
  saving: boolean
  failed: boolean
  issueLink: IssueLink
}) {
  const { installed: current, available, canInstall } = info
  const android = current.platform === 'android'
  const [flushed, setFlushed] = useState(false)
  const [flushFailed, setFlushFailed] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const sent = useRef(false)
  const native = android && canInstall && !!window.TabletControlUpdate && !unavailable
  const blocked = failed || flushFailed
  useEffect(() => {
    void Promise.resolve()
      .then(() => window.tabletControlFlush?.())
      .then(
        () => setFlushed(true),
        () => setFlushFailed(true),
      )
  }, [])

  // Android owns the one confirmation dialog. Its bridge only accepts messages after page load.
  useEffect(() => {
    if (!native || !flushed || saving || blocked || sent.current) return
    let timer: number
    function ready() {
      timer = window.setTimeout(() => {
        if (sent.current) return
        sent.current = true
        try {
          window.TabletControlUpdate!.postMessage('check')
          close()
        } catch {
          setUnavailable(true)
        }
      }, 0)
    }
    if (document.readyState === 'complete') ready()
    else window.addEventListener('load', ready, { once: true })
    return () => {
      clearTimeout(timer)
      window.removeEventListener('load', ready)
    }
  }, [native, flushed, saving, blocked, close])
  if (native && !blocked) return null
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
      {blocked ? (
        <p role="alert">작업을 저장하지 못했습니다. 먼저 그림을 PNG로 저장하세요.</p>
      ) : android ? (
        flushed && !saving && <BrowserInstall issueLink={issueLink} close={close} />
      ) : canInstall ? (
        <p>Apple의 배포 페이지에서 업데이트를 확인하세요.</p>
      ) : (
        <p>
          Mac에서 Xcode로 TabletControl iPad 프로젝트를 열고 이 iPad를 선택한 뒤 <strong>Run</strong>을
          누르세요. 기존 앱과 같은 서명 팀과 번들 ID를 사용하세요.
        </p>
      )}
      {(!android || blocked) && (
        <div className="update-actions">
          <Button label={canInstall ? '나중에' : '확인'} icon={X} onClick={close}>
            {canInstall ? '나중에' : '확인'}
          </Button>
          {!android && canInstall && (
            <Button
              label="Apple에서 열기"
              icon={Download}
              className="primary"
              disabled={!flushed || saving || blocked}
              onClick={() => {
                window.location.assign('tabletcontrol://update')
                close()
              }}
            >
              Apple에서 열기
            </Button>
          )}
        </div>
      )}
    </Modal>
  )
}

export function DesktopUpdateDialog({
  state,
  close,
  install,
  saving,
  failed,
}: {
  state: DesktopUpdateState
  close: () => void
  install: () => Promise<void>
  saving: boolean
  failed: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = state.status === 'downloading' || state.status === 'installing'
  const percent =
    state.progress === undefined ? undefined : Math.max(0, Math.min(100, Math.round(state.progress * 100)))
  useEffect(() => {
    if (state.status === 'error' || state.status === 'available') setBusy(false)
  }, [state.status])
  async function start() {
    setBusy(true)
    setError('')
    try {
      const saved = await window.tabletControlFlush?.()
      if (saved === 'failed') {
        setError('작업을 저장하지 못했습니다. 먼저 그림을 PNG로 저장하세요.')
        setBusy(false)
        return
      }
      await install()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '업데이트하지 못했습니다.')
      setBusy(false)
    }
  }
  const message = error || state.error
  return (
    <Modal title="TabletControl 업데이트" close={close} locked={active || busy}>
      <p>새 버전이 있습니다. 업데이트를 누르면 자동으로 내려받아 설치하고 다시 시작합니다.</p>
      <div className="versions">
        <div>
          <span>설치됨</span>
          <strong>{state.currentVersion}</strong>
        </div>
        <ArrowRight size={18} aria-hidden="true" />
        <div>
          <span>새 버전</span>
          <strong>{state.latestVersion}</strong>
        </div>
      </div>
      {state.status === 'downloading' ? (
        <p className="update-status" role="status">
          업데이트를 다운로드하고 있습니다.{percent === undefined ? '' : ` ${percent}%`}
        </p>
      ) : state.status === 'installing' ? (
        <p className="update-status" role="status">
          업데이트를 설치하고 있습니다. 잠시 후 앱이 다시 시작됩니다.
        </p>
      ) : busy ? (
        <p className="update-status" role="status">
          업데이트를 준비하고 있습니다.
        </p>
      ) : message ? (
        <p role="alert">{message}</p>
      ) : failed ? (
        <p role="alert">작업을 저장하지 못했습니다. 먼저 그림을 PNG로 저장하세요.</p>
      ) : null}
      <div className="update-actions">
        {!active && (
          <Button label="나중에" icon={X} onClick={close}>
            나중에
          </Button>
        )}
        {!active && (
          <Button
            label={message ? '다시 시도' : '업데이트'}
            icon={Download}
            className="primary"
            disabled={busy || saving || failed}
            onClick={() => void start()}
          >
            {message ? '다시 시도' : '업데이트'}
          </Button>
        )}
      </div>
    </Modal>
  )
}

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
