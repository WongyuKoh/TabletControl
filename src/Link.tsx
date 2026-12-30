import {
  useState,
  useEffect,
  useRef,
  useCallback,
  useId,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { QRCodeSVG } from 'qrcode.react'
import {
  MonitorUp,
  Monitor,
  Camera,
  Unplug,
  Globe,
  Link2,
  Copy,
  Square,
  ChevronDown,
  Wifi,
  GripVertical,
  MousePointer2,
  RefreshCw,
  AppWindow,
  BookOpen,
  Save,
  FolderOpen,
  Trash2,
  Download,
  QrCode,
  X,
} from 'lucide-react'
import { Button, Modal, Switch } from './controls'
import { type Device, devices } from './example'
import { Scanner } from './Scanner'
import { InvitationTabs, invitationUrl } from './Invitation'
import { clamp, surface, type Tool } from './model'
import type { Output } from './DisplaySettings'
import { useProjection } from './Projection'
import {
  comparison,
  desktopApp,
  installed,
  Installer,
  type Comparison,
  type DesktopUpdateState,
  type InstallLink,
  type Releases,
} from './TabletUpdates'
import {
  nativeTablet,
  returnToScanner,
  initialKey,
  restoring,
  savedServerId,
  remember,
  isPairing,
  forgetKey,
} from './pairing'
export { nativeTablet, returnToScanner } from './pairing'

export type Target = { kind: 'web' | 'mac'; id: string; device: Device; viewOnly?: boolean }
type WindowOption = { id: number; title: string; app: string }
export type Shortcut =
  { kind: 'web'; url: string; device: Device } | { kind: 'mac'; appId: string; name: string }
type Choice = Shortcut | { kind: 'mac'; windowId: number; viewOnly?: boolean }
type PasteTarget = { id: string; name: string }
const t3: PasteTarget = { id: 'com.t3tools.t3code', name: 'T3 Code' }
interface Session {
  updates?: Releases
  participant?: { id: string; name: string }
  desktop?: boolean
  screenId?: number
  output?: Output
  pasteTarget?: PasteTarget
  control?: Target
  role: 'host' | 'guest'
  token: string
  urls: string[]
  guestPort: number
  pairKey?: string
  remembered?: boolean
  workspaceId?: string
  origin: string
  enabled: boolean
  autoPaste: boolean
  appUpdate?: DesktopUpdateState
}
const empty: Session = {
  role: 'guest',
  token: '',
  urls: [],
  guestPort: 0,
  origin: '',
  enabled: false,
  autoPaste: false,
}
export const reason = (e: unknown) => (e instanceof Error ? e.message : '작업을 완료하지 못했습니다.')
class ExpiredSession extends Error {}
export async function request(
  path: string,
  token = '',
  method = 'GET',
  body?: Blob | object,
  etag?: string,
  signal?: AbortSignal,
  destination?: string,
) {
  const headers = new Headers()
  if (token) headers.set('Authorization', 'Bearer ' + token)
  if (destination) headers.set('X-Attachment-Target', destination)
  if (etag) headers.set('If-None-Match', etag)
  const binary = body instanceof Blob || body instanceof FormData
  if (body && !binary) headers.set('Content-Type', 'application/json')
  let res: Response
  try {
    res = await fetch('/api/' + path, {
      method,
      headers,
      signal,
      body: binary ? body : JSON.stringify(body),
      cache: 'no-store',
      redirect: 'error',
    })
  } catch {
    throw Error('Mac에 연결할 수 없습니다. 네트워크와 실행 상태를 확인하세요.')
  }
  if (!res.ok && res.status !== 304) {
    const data = await res.json().catch(() => ({}))
    if (res.status === 401 && token) forgetKey(token)
    if (res.status === 401)
      throw new ExpiredSession('연결이 만료되었습니다. 태블릿으로 Mac의 새 QR 코드를 스캔하세요.')
    throw Object.assign(Error(data.message || 'Mac에서 TabletControl을 실행하고 연결해 주세요.'), {
      status: res.status,
    })
  }
  return res
}

async function installerLink(
  token: string,
  kind: 'link' | 'tablet-link',
  signal?: AbortSignal,
): Promise<InstallLink> {
  const issued = await request('updates/' + kind, token, 'POST', undefined, undefined, signal)
  const { path, lifetime } = await issued.json()
  if (
    typeof path !== 'string' ||
    !/^\/api\/updates\/install\/[\w-]{43}\/TabletControl\.apk$/.test(path) ||
    !Number.isSafeInteger(lifetime) ||
    lifetime <= 0
  )
    throw Error('설치 주소를 확인하지 못했습니다.')
  return { path, expires: Date.now() + lifetime }
}

async function getSession(key: string, inviteOnly = false, signal?: AbortSignal) {
  const s: Session = await (await request('session', '', 'GET', undefined, undefined, signal)).json()
  if (inviteOnly && s.role === 'host') throw Error('참여자용 주소에서 초대 링크를 여세요.')
  if (s.role === 'host') return s
  if (!key) return empty
  const serverId = savedServerId(key)
  if (serverId) {
    const remote = await (await request('pairing', '', 'GET', undefined, undefined, signal)).json()
    if (remote.serverId !== serverId)
      throw Error('이 주소의 Mac이 바뀌었습니다. 연결할 Mac의 QR 코드를 확인하세요.')
  }
  const status = await (await request('status', key, 'GET', undefined, undefined, signal)).json()
  if (inviteOnly && !status.participant) throw Error('메인 전용 주소입니다. 참여자 초대 링크를 사용하세요.')
  let device
  if (!nativeTablet && status.sharing && status.pairable && !status.participant) {
    // A read-only disk or a full device list must not prevent one-time QR access.
    const issued = await request('pairing', key, 'POST', undefined, undefined, signal)
      .then((res) => res.json())
      .catch((error) => {
        if (error instanceof ExpiredSession) throw error
      })
    if (isPairing(issued)) device = issued
  }
  signal?.throwIfAborted()
  return {
    ...empty,
    token: remember(key, device),
    remembered: !!device || status.remembered === true,
    workspaceId: status.workspaceId,
    participant: status.participant,
    desktop: status.desktop,
    screenId: status.screenId,
    autoPaste: status.autoPaste ?? false,
    pasteTarget: status.pasteTarget,
    output: status.output,
    enabled: true,
  }
}
// Resolve the invitation before restoring a local draft. A shared tablet may scan links
// for several people on the same Mac, each with a different unsent drawing.
export async function tabletStartup() {
  if (!nativeTablet) return
  const session = await getSession(initialKey, false, AbortSignal.timeout(10000))
  if (session.role !== 'guest' || !session.enabled)
    throw Error('Mac의 태블릿 연결 QR 코드를 다시 스캔하세요.')
  return { session, workKey: 'tablet/' + (session.participant?.id ?? 'main') }
}
export type TabletStartup = Awaited<ReturnType<typeof tabletStartup>>

export function useLink(notify: (s: string) => void, tablet?: TabletStartup) {
  const [shortcuts, setShortcuts] = useState<Shortcut[]>(() => {
    try {
      const list = JSON.parse(localStorage.getItem('shortcuts') || '[]')
      return Array.isArray(list) ? list : []
    } catch {
      return []
    }
  })
  function saveShortcut(shortcut: Shortcut, remove = false) {
    const rest = shortcuts.filter((v) =>
      v.kind === 'web'
        ? shortcut.kind !== 'web' || v.url !== shortcut.url || v.device !== shortcut.device
        : shortcut.kind !== 'mac' || v.appId !== shortcut.appId,
    )
    const list = remove ? rest : [shortcut, ...rest].slice(0, 12)
    localStorage.setItem('shortcuts', JSON.stringify(list))
    setShortcuts(list)
  }
  function moveShortcut(from: number, to: number) {
    if (to < 0 || to >= shortcuts.length || to === from) return
    const list = [...shortcuts]
    const [entry] = list.splice(from, 1)
    list.splice(to, 0, entry)
    localStorage.setItem('shortcuts', JSON.stringify(list))
    setShortcuts(list)
  }
  const [session, setSession] = useState<Session>(tablet?.session ?? empty)
  const [initializing, setInitializing] = useState(!tablet)
  const [online, setOnline] = useState(!!tablet)
  const [sharing, setSharing] = useState(false)
  const [hasFrame, setHasFrame] = useState(false)
  const [live, setLive] = useState(!!tablet?.session.participant)
  const [lastControl, setLastControl] = useState('')
  const owner = useRef('')
  const starting = useRef<AbortController | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const uploads = useRef<AbortController | null>(null)
  const { token, role } = session
  const tabletInstaller = useCallback(
    (signal: AbortSignal) => installerLink(token, 'tablet-link', signal),
    [token],
  )
  const [version, setVersion] = useState<Comparison>()
  useEffect(() => {
    setVersion(undefined)
    if (!installed || !token || role !== 'guest' || session.participant) return
    const controller = new AbortController()
    void request('updates', token, 'GET', undefined, undefined, controller.signal)
      .then((res) => res.json())
      .then((manifest) => {
        if (!controller.signal.aborted) setVersion(comparison(manifest))
      })
      .catch(() => {}) // An older Mac can still serve the editor.
    return () => controller.abort()
  }, [token, role, session.participant?.id, session.workspaceId])
  useEffect(() => {
    if (!desktopApp || role !== 'host' || !session.desktop || !session.appUpdate) return
    const status = session.appUpdate.status
    if (status !== 'checking' && status !== 'downloading' && status !== 'installing') return
    const controller = new AbortController()
    const timer = window.setInterval(() => {
      void request('app-update', token, 'GET', undefined, undefined, controller.signal)
        .then((res) => res.json())
        .then((appUpdate: DesktopUpdateState) => {
          if (!controller.signal.aborted) setSession((prev) => ({ ...prev, appUpdate }))
        })
        .catch(() => {})
    }, 800)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [role, token, session.desktop, session.appUpdate?.status])
  const activeToken = useRef(initialKey)
  const startup = useRef<AbortController | null>(null)
  if (token) activeToken.current = token
  const projection = useProjection(token, live, role === 'guest' ? session.output : undefined)
  const displayVersion = useRef(0)
  function setOutput(output?: Output) {
    displayVersion.current++
    setSession((prev) => ({ ...prev, output }))
  }
  async function connect(key: string, inviteOnly = false) {
    startup.current?.abort()
    startup.current = null
    const s = await getSession(key, inviteOnly)
    activeToken.current = s.token
    setSession(s)
    setOnline(true)
    setLastControl('')
    if (s.role === 'guest' && s.enabled) setLive(!!s.participant)
  }
  useEffect(() => {
    let timer = 0
    let delay = 1500
    async function reconnect() {
      clearTimeout(timer)
      startup.current?.abort()
      const controller = new AbortController()
      startup.current = controller
      const timeout = window.setTimeout(() => controller.abort(), 10000)
      const key = activeToken.current
      try {
        // A different tab can join with a different role. Never adopt its credential.
        const s = await getSession(key, false, controller.signal)
        if (controller.signal.aborted) return
        activeToken.current = s.token
        setSession(s)
        setOnline(true)
        if (s.participant) setLive(true)
      } catch (e) {
        if (controller !== startup.current) return
        setOnline(false)
        if (key && delay === 1500) notify(reason(e))
        if (e instanceof ExpiredSession) {
          activeToken.current = ''
          setSession(empty)
          setLive(false)
        } else if (restoring && key === initialKey && savedServerId(key)) {
          timer = window.setTimeout(() => {
            if (controller === startup.current) void reconnect()
          }, delay)
          delay = Math.min(delay * 2, 10000)
        }
      } finally {
        clearTimeout(timeout)
        if (controller === startup.current) setInitializing(false)
      }
    }
    if (!tablet) void reconnect()
    window.addEventListener('online', reconnect)
    return () => {
      startup.current?.abort()
      startup.current = null
      clearTimeout(timer)
      window.removeEventListener('online', reconnect)
    }
  }, [])
  useEffect(() => {
    function close() {
      starting.current?.abort()
      const id = owner.current
      owner.current = ''
      if (id)
        void fetch('/api/control', {
          method: 'DELETE',
          keepalive: true,
          body: JSON.stringify({ id }),
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        }).catch(() => {})
      uploads.current?.abort()
      stream.current?.getTracks().forEach((t) => t.stop())
      if (stream.current)
        fetch('/api/frame', {
          method: 'DELETE',
          headers: { Authorization: 'Bearer ' + token },
          keepalive: true,
        }).catch(() => {})
    }
    window.addEventListener('pagehide', close)
    return () => window.removeEventListener('pagehide', close)
  }, [token])
  // Keep the attachment label in sync and drop a revoked pairing even while drawing.
  useEffect(() => {
    if (!session.enabled || !token) return
    const controller = new AbortController()
    let checking = false
    async function sync() {
      if (checking || document.hidden) return
      checking = true
      const version = displayVersion.current
      try {
        const status = await (
          await request('status', token, 'GET', undefined, undefined, controller.signal)
        ).json()
        if (controller.signal.aborted || version !== displayVersion.current) return
        if (role === 'host' && !status.sharing) {
          setSession(await getSession(''))
          return
        }
        setSession((prev) =>
          prev.token !== token ||
          (prev.autoPaste === (status.autoPaste ?? false) &&
            prev.pasteTarget?.id === status.pasteTarget?.id &&
            prev.pasteTarget?.name === status.pasteTarget?.name &&
            prev.screenId === status.screenId &&
            prev.output?.session === status.output?.session &&
            prev.workspaceId === status.workspaceId)
            ? prev
            : {
                ...prev,
                autoPaste: status.autoPaste ?? false,
                pasteTarget: status.pasteTarget,
                output: status.output,
                screenId: status.screenId,
                workspaceId: status.workspaceId,
              },
        )
        setOnline(true)
      } catch (e) {
        if (controller.signal.aborted) return
        if (e instanceof ExpiredSession) {
          if (role === 'host') {
            void getSession('')
              .then(setSession)
              .catch(() => setOnline(false))
            return
          }
          activeToken.current = ''
          setSession(empty)
          setLastControl('')
          setLive(false)
          notify(reason(e))
        } else setOnline(false)
      } finally {
        checking = false
      }
    }
    const timer = window.setInterval(sync, 2500)
    document.addEventListener('visibilitychange', sync)
    return () => {
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [role, token, session.enabled])
  const controlId = session.control?.id
  useEffect(() => {
    if (!controlId || role !== 'host') return
    let cancelled = false
    const heartbeat = async () => {
      try {
        if (owner.current === controlId) await request('control', token, 'PUT', { id: controlId })
        else {
          const next = await getSession('')
          if (!cancelled) setSession(next)
        }
      } catch {
        try {
          const next = await getSession('')
          if (!cancelled) setSession(next)
        } catch {
          if (!cancelled) setOnline(false)
        }
      }
    }
    const timer = window.setInterval(heartbeat, 25000)
    window.addEventListener('pageshow', heartbeat)
    return () => {
      cancelled = true
      window.removeEventListener('pageshow', heartbeat)
      clearInterval(timer)
    }
  }, [token, controlId, role])
  async function beginControl(spec: Choice) {
    const controller = new AbortController()
    starting.current = controller
    try {
      const control: Target = await (
        await request('control', token, 'POST', spec, undefined, controller.signal)
      ).json()
      if (controller.signal.aborted) return
      owner.current = control.id
      await request('control', token, 'PUT', { id: control.id }, undefined, controller.signal)
      if (controller.signal.aborted) return
      setSession((prev) => ({ ...prev, control }))
      setHasFrame(false)
      setLive(true)
    } finally {
      starting.current = null
    }
  }
  async function endControl() {
    if (!controlId) return
    try {
      await request('control', token, 'DELETE', { id: controlId })
    } finally {
      setSession(await getSession(''))
      setLastControl('')
      setLive(false)
      owner.current = ''
    }
  }
  async function stop() {
    const old = stream.current
    stream.current = null
    uploads.current?.abort()
    old?.getTracks().forEach((t) => t.stop())
    setSharing(false)
    setHasFrame(false)
    setLive(false)
    await request('frame', token, 'DELETE')
  }
  async function configure(enabled: boolean, autoPaste: boolean, pasteTarget = t3.id) {
    if (!enabled && sharing) await stop()
    const next = await (await request('session', token, 'POST', { enabled, autoPaste, pasteTarget })).json()
    setSession(next)
    if (!enabled) setLive(false)
    if (!enabled || !session.enabled) {
      setHasFrame(false)
      setLastControl('')
    }
  }
  async function share() {
    if (!navigator.mediaDevices?.getDisplayMedia)
      throw Error('Mac의 Chrome에서 localhost 주소로 열어 주세요.')
    let source: MediaStream
    try {
      source = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 4 }, audio: false })
    } catch {
      throw Error('창 공유를 시작하지 못했습니다. 공유할 창과 Mac의 화면 기록 권한을 확인하세요.')
    }
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.srcObject = source
    stream.current = source
    const controller = new AbortController()
    uploads.current = controller
    const c = surface(1, 1)
    source.getVideoTracks()[0].onended = () => {
      if (stream.current === source) stop().catch((e) => notify(reason(e)))
    }
    async function push() {
      if (source !== stream.current) return
      try {
        if (!source.active) {
          await stop()
          return
        }
        if (video.videoWidth > 0) {
          const k = Math.min(1, 2560 / video.videoWidth, 2560 / video.videoHeight)
          c.width = Math.round(video.videoWidth * k)
          c.height = Math.round(video.videoHeight * k)
          c.getContext('2d')!.drawImage(video, 0, 0, c.width, c.height)
          const blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, 'image/jpeg', 0.92))
          if (blob && source === stream.current)
            await request('frame', token, 'PUT', blob, undefined, controller.signal)
        }
        window.setTimeout(push, 330)
      } catch (e) {
        if (source === stream.current) {
          notify(reason(e))
          await stop().catch(() => {})
        }
      }
    }
    try {
      await video.play()
      setSharing(true)
      setLive(true)
      void push()
    } catch {
      await stop()
      throw Error('선택한 화면을 재생할 수 없습니다. 다른 창을 선택하세요.')
    }
  }
  async function publish(url: string, device: Device) {
    const res = await request('preview', token, 'POST', { url, device })
    const png = await res.blob()
    await request('frame', token, 'PUT', png)
    setHasFrame(true)
    return png
  }
  const target = session.pasteTarget ?? t3
  const copyOnly = session.enabled && !session.autoPaste
  const attachLabel = copyOnly ? 'Mac에 복사' : target.name + '에 첨부'
  async function attach(blob: Blob) {
    return (
      await request('attach', token, 'POST', blob, undefined, undefined, copyOnly ? 'clipboard' : target.id)
    ).json() as Promise<{
      status: string
      message: string
    }>
  }
  async function forget() {
    startup.current?.abort()
    startup.current = null
    activeToken.current = ''
    forgetKey(token)
    setSession(empty)
    setLastControl('')
    setLive(false)
    if (!nativeTablet && session.remembered)
      await request('pairing', token, 'DELETE', undefined, undefined, AbortSignal.timeout(3000)).catch(() =>
        notify('이 기기에서 연결을 지웠습니다. Mac에서도 모든 등록을 취소하려면 연결 해제를 누르세요.'),
      )
    if (nativeTablet) returnToScanner()
  }
  async function installAppUpdate() {
    if (!desktopApp || role !== 'host' || !session.desktop || !session.appUpdate)
      throw Error('이 앱에서는 자동 업데이트를 사용할 수 없습니다.')
    const appUpdate: DesktopUpdateState = await (await request('app-update', token, 'POST')).json()
    setSession((prev) => ({ ...prev, appUpdate }))
  }
  return {
    session,
    version,
    tabletInstaller,
    initializing,
    participant: session.participant,
    shortcuts,
    saveShortcut,
    moveShortcut,
    appUpdate: session.appUpdate,
    installAppUpdate,
    projection,
    setOutput,
    lastControl,
    setLastControl,
    beginControl,
    endControl,
    attachLabel,
    copyOnly,
    online,
    sharing,
    hasFrame,
    live,
    setLive,
    connect,
    forget,
    stop,
    configure,
    share,
    publish,
    attach,
    host: role === 'host',
  }
}
export type Link = ReturnType<typeof useLink>
export type WebSource = { id: string } | { url: string }
export type Capture = (
  blob: Blob,
  name: string,
  device?: Device,
  source?: WebSource,
  tool?: Tool,
) => Promise<void>

function parseWebAddress(url: string) {
  let site: URL
  try {
    site = new URL(url)
  } catch {
    return
  }
  if (site.username || site.password) return
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(site.hostname)
  if (site.protocol === 'https:' || (local && site.protocol === 'http:'))
    return { local, origin: site.origin }
}

function WebSession({
  origin,
  token,
  run,
}: {
  origin: string
  token: string
  run: (fn: () => Promise<void>) => Promise<void>
}) {
  const [state, setState] = useState<'idle' | 'confirm' | 'cleared' | 'conflict' | 'failed'>('idle')
  async function clear() {
    try {
      const response = await request('web-session', token, 'DELETE', { url: origin })
      setState(response.status === 204 ? 'cleared' : 'failed')
    } catch (error) {
      setState(error instanceof Error && 'status' in error && error.status === 409 ? 'conflict' : 'failed')
    }
  }
  if (state === 'confirm')
    return (
      <div className="web-session" role="group" aria-labelledby="reset-question">
        <p id="reset-question">
          이 Mac의 TabletControl에서 <strong>{origin}</strong>의 로그인 정보와 사이트 데이터를 삭제할까요?
          모든 경로와 기기에 적용되며 되돌릴 수 없습니다.
        </p>
        <div className="row">
          <Button label="취소" icon={X} autoFocus onClick={() => setState('idle')}>
            취소
          </Button>
          <Button label="삭제 확인" icon={Trash2} className="stop" onClick={() => run(clear)}>
            삭제 확인
          </Button>
        </div>
      </div>
    )
  return (
    <div className="web-session">
      <div className="row">
        <strong>TabletControl 전용 로그인 유지</strong>
        <Button label="로그인 초기화" icon={Trash2} onClick={() => setState('confirm')}>
          로그인 초기화
        </Button>
      </div>
      {state === 'cleared' && <p role="status">{origin}의 로그인 정보와 사이트 데이터를 삭제했습니다.</p>}
      {state === 'conflict' && <p role="alert">웹 조작을 종료한 뒤 다시 시도하세요.</p>}
      {state === 'failed' && <p role="alert">초기화하지 못했습니다. Mac 연결과 웹 주소를 확인하세요.</p>}
      <p className="small">
        같은 웹 주소와 포트에 다시 연결하면 이 Mac에 저장된 로그인을 이어 씁니다. 사이트에 따라 앱을 종료하면
        다시 로그인해야 합니다. 개인 Chrome과 웹 캡처에는 적용되지 않습니다.
      </p>
    </div>
  )
}

export function Connection({
  showUpdate,
  direct: initialDirect,
  guide,
  displaySettings,
  link,
  close,
  capture,
  device,
}: {
  showUpdate: () => void
  direct: boolean
  link: Link
  guide: () => void
  displaySettings: () => void
  close: () => void
  capture: Capture
  device: Device
}) {
  const { session: s, host, sharing } = link
  const [direct, setDirect] = useState(initialDirect)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState('')
  const [scan, setScan] = useState(false)
  const [joining, setJoining] = useState(false)
  const [method, setMethod] = useState('0')
  const [installer, setInstaller] = useState<InstallLink>()
  const [tab, setTab] = useState<'web' | 'mac'>('web')
  const [windows, setWindows] = useState<WindowOption[]>([])
  const [windowId, setWindowId] = useState(0)
  async function refreshWindows() {
    const list: WindowOption[] = await (await request('windows', s.token)).json()
    setWindows(list)
    setWindowId(0)
    if (!list.length) throw Error('선택할 수 있는 창이 없습니다. 앱을 열고 다시 불러오세요.')
  }
  const [chosen, setChosen] = useState<Extract<Shortcut, { kind: 'mac' }>>()
  const [url, setUrl] = useState('http://localhost:3000')
  const [mode, setMode] = useState<Device>(device === 'original' ? 'web' : device)
  const web = { kind: 'web' as const, url: url.trim(), device: mode }
  const saved = link.shortcuts.some((v) => v.kind === 'web' && v.url === web.url && v.device === mode)
  const site = parseWebAddress(web.url)
  function saveWeb() {
    if (!site) throw Error('localhost 또는 HTTPS 주소를 입력하세요.')
    link.saveShortcut(web)
  }
  const [auto, setAuto] = useState(s.autoPaste || !s.enabled)
  const [selected, setSelected] = useState(s.pasteTarget ?? t3)
  const [apps, setApps] = useState<PasteTarget[]>([])
  const target = s.enabled ? (s.pasteTarget ?? t3) : selected
  const options = [t3, ...apps]
  if (!options.some((a) => a.id === target.id)) options.push(target)
  async function refreshApps() {
    const running: PasteTarget[] = await (await request('paste-targets', s.token)).json()
    setApps(running)
    if (!running.length) throw Error('다른 앱을 실행한 후 목록을 다시 불러오세요.')
  }
  const [copied, setCopied] = useState(false)
  const urls = [
    ...(s.origin ? [s.origin + '/#key=' + s.pairKey] : []),
    ...s.urls,
    'http://localhost:' + s.guestPort + '/#key=' + s.pairKey,
  ]
  const address = urls[Number(method)] ?? urls[0]
  function createLink() {
    void run(async () => {
      setInstaller(await installerLink(s.token, 'link'))
    })
  }
  async function run(fn: () => Promise<void>) {
    setError('')
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(false)
    }
  }
  async function begin(choice: Choice) {
    if (direct) return quick(choice)
    await link.beginControl(choice)
  }
  async function quick(choice: Choice) {
    if (!s.enabled) await link.configure(true, auto, target.id)
    await link.beginControl(choice)
    link.setLive(true)
    close()
  }
  function pair(address: string) {
    setScan(false)
    void run(async () => {
      if (joining) {
        const url = invitationUrl(address.trim())
        if (url.origin !== location.origin)
          throw Error('다른 서버의 초대입니다. 받은 링크를 브라우저에서 직접 여세요.')
        await link.connect(url.hash.slice('#key='.length), true)
        close()
        return
      }
      if (address.includes('://') && new URL(address).origin !== location.origin)
        throw Error('설치한 앱과 같은 주소의 QR 코드를 사용하세요.')
      const token = address.split('#key=').pop()?.trim()
      if (!token || !/^[-_a-zA-Z0-9]{43}$/.test(token)) throw Error('Mac에 표시된 연결 주소를 입력하세요.')
      await link.connect(token)
      close()
    })
  }
  if (installer && host && s.updates?.android) {
    const origins = [...new Set([...(s.enabled ? [address] : []), ...urls].map((url) => new URL(url).origin))]
    return (
      <Installer
        release={s.updates.android}
        link={installer}
        origins={origins}
        renew={createLink}
        back={() => setInstaller(undefined)}
        {...{ close, busy, error }}
      />
    )
  }
  return (
    <Modal
      title={direct ? '서비스 연결' : host ? '태블릿 연결' : nativeTablet ? '컴퓨터 연결' : 'Mac 연결'}
      close={close}
      action={
        <Button icon={BookOpen} label="연결 가이드" className="guide-link" disabled={busy} onClick={guide}>
          연결 가이드
        </Button>
      }
    >
      {!link.online && (
        <p>연결을 확인하지 못했습니다. Mac에서 TabletControl을 실행하고 연결 주소를 확인하세요.</p>
      )}
      {host ? (
        <fieldset disabled={busy} className={direct ? 'direct-settings' : s.enabled ? 'mac-settings' : ''}>
          {!direct && (
            <div className="pairing-settings">
              {!s.control && !sharing && link.shortcuts.length > 0 && (
                <>
                  <Shortcuts link={link} start={(v) => run(() => quick(v))} />
                  {!s.enabled && (
                    <Button label="서비스 연결" icon={Link2} onClick={() => setDirect(true)}>
                      서비스 연결
                    </Button>
                  )}
                </>
              )}
              {!s.enabled ? (
                <p>
                  메인 태블릿은 이 화면의 원본과 숨긴 레이어까지 보고 편집할 수 있습니다. Mac 클립보드로
                  이미지를 보내거나 조작 중인 웹과 앱에 붙여넣을 수 있으니 신뢰하는 기기만 연결하세요.
                </p>
              ) : (
                <>
                  <strong>메인 전용 · 조작 및 붙여넣기 허용</strong>
                  <p className="small">
                    등록한 태블릿은 앱을 다시 열면 자동으로 연결됩니다. 연결 해제 시 모든 등록이 삭제됩니다.
                    다른 사람은 ‘화면 공유’에서 초대하세요.
                  </p>
                  <div className="pair">
                    <QRCodeSVG value={address} size={148} marginSize={2} />
                    <div>
                      <strong>
                        {address.includes('://localhost:')
                          ? 'USB 포트 전달 후 스캔하세요'
                          : '태블릿 앱 또는 카메라로 스캔하세요'}
                      </strong>
                      <label className="selectbox">
                        <select
                          aria-label="연결 경로"
                          value={method}
                          onChange={(e) => {
                            setMethod(e.target.value)
                            setCopied(false)
                          }}
                        >
                          {urls.map((url, i) => (
                            <option value={i} key={i}>
                              {url.includes('://localhost:')
                                ? 'Android USB'
                                : url.startsWith('https:')
                                  ? '인터넷 · HTTPS'
                                  : 'Wi-Fi'}{' '}
                              · {new URL(url).host}
                            </option>
                          ))}
                        </select>
                        <ChevronDown size={16} />
                      </label>
                      <Button
                        label="연결 주소 복사"
                        icon={Copy}
                        onClick={() =>
                          run(async () => {
                            await navigator.clipboard.writeText(address)
                            setCopied(true)
                          })
                        }
                      >
                        {copied ? '복사됨' : '주소 복사'}
                      </Button>
                    </div>
                  </div>
                </>
              )}
              {s.updates?.android && (
                <Button label="갤럭시 탭 설치 QR" icon={QrCode} onClick={createLink}>
                  갤럭시 탭 설치 QR · {s.updates.android.versionName}
                </Button>
              )}
              <div className="paste-options">
                <Switch
                  label="자동 붙여넣기"
                  value={s.enabled ? s.autoPaste : auto}
                  onChange={(v) => {
                    setAuto(v)
                    if (s.enabled) void run(() => link.configure(true, v, target.id))
                  }}
                />
                {(s.enabled ? s.autoPaste : auto) ? (
                  <>
                    <label htmlFor="paste-target">이미지 받을 앱</label>
                    <div className="row">
                      <select
                        id="paste-target"
                        value={target.id}
                        onChange={(e) => {
                          const choice = options.find((a) => a.id === e.target.value)!
                          setSelected(choice)
                          if (s.enabled) void run(() => link.configure(true, true, choice.id))
                        }}
                      >
                        {options.map((app) => (
                          <option value={app.id} key={app.id}>
                            {app.name}
                          </option>
                        ))}
                      </select>
                      <Button label="앱 목록 불러오기" icon={RefreshCw} onClick={() => run(refreshApps)}>
                        {apps.length ? '새로고침' : '앱 목록 불러오기'}
                      </Button>
                    </div>
                    <p className="small">
                      Mac에서 {target.id === t3.id ? 'T3 Code 채팅' : target.name} 입력창을 클릭해 두세요.
                      입력창을 확인할 수 없으면 클립보드에만 복사합니다.
                    </p>
                  </>
                ) : (
                  <p className="small">Mac 클립보드에만 복사합니다. 원하는 앱에서 ⌘V로 붙여넣으세요.</p>
                )}
              </div>
            </div>
          )}
          {!s.enabled && !direct ? (
            <Button
              label="연결 시작"
              className="primary full"
              icon={Link2}
              onClick={() => run(() => link.configure(true, auto, target.id))}
            >
              연결 시작
            </Button>
          ) : (
            <>
              <div className="control-settings">
                {s.control ? (
                  <>
                    <div className="row">
                      <strong>
                        {s.control.viewOnly
                          ? '창 공유 중 · 보기 전용'
                          : s.control.kind === 'web'
                            ? '웹 조작 중'
                            : '앱 창 조작 중'}
                      </strong>
                      <Button
                        label={s.control.viewOnly ? '공유 중지' : '조작 종료'}
                        className="stop"
                        icon={Square}
                        onClick={() => run(link.endControl)}
                      >
                        {s.control.viewOnly ? '공유 중지' : '조작 종료'}
                      </Button>
                    </div>
                    <p className="small">
                      {s.control.viewOnly
                        ? 'Mac에서 직접 조작하세요. 연결한 기기는 화면을 보고 캡처할 수 있습니다.'
                        : s.control.kind === 'web'
                          ? '조작을 시작한 Mac 탭을 열어 두세요. 편집하는 동안에도 페이지가 유지됩니다.'
                          : '선택한 앱 창을 Mac에서 맨 앞으로 가져오세요. 다른 창이 가리면 입력이 차단됩니다.'}
                    </p>
                  </>
                ) : sharing ? (
                  <div className="row">
                    <strong>창 공유 중 · 보기 전용</strong>
                    <Button label="공유 중지" icon={Square} className="stop" onClick={() => run(link.stop)}>
                      공유 중지
                    </Button>
                  </div>
                ) : (
                  <>
                    {direct ? (
                      <p className="small">
                        웹 주소나 Mac 앱을 저장해 두면 편집기에서 바로 연결할 수 있습니다. 조작을 시작하면
                        기기 연결도 켜집니다.
                      </p>
                    ) : (
                      <strong>태블릿에서 직접 조작</strong>
                    )}
                    <div className="source-tabs">
                      <Button
                        label="웹"
                        icon={Globe}
                        active={tab === 'web'}
                        onClick={() => {
                          setTab('web')
                          setError('')
                        }}
                      >
                        웹
                      </Button>
                      <Button
                        label="앱 · 데스크톱"
                        icon={AppWindow}
                        active={tab === 'mac'}
                        onClick={() => {
                          setTab('mac')
                          setError('')
                        }}
                      >
                        앱 · 데스크톱
                      </Button>
                    </div>
                    {tab === 'web' ? (
                      <>
                        <input
                          aria-label="localhost 웹 주소 또는 HTTPS 주소"
                          value={url}
                          onChange={(e) => setUrl(e.target.value)}
                          type="url"
                          placeholder="http://localhost:3000"
                        />
                        <div className="row">
                          <select
                            aria-label="캡처 기기"
                            value={mode}
                            onChange={(e) => setMode(e.target.value as Device)}
                          >
                            {Object.entries(devices)
                              .filter(([k]) => k !== 'original')
                              .map(([k, d]) => (
                                <option key={k} value={k}>
                                  {d.title} · {d.width} × {d.height}
                                </option>
                              ))}
                          </select>
                          <Button
                            label="웹 조작 시작"
                            className="primary"
                            icon={MousePointer2}
                            onClick={() => run(() => begin(web))}
                          >
                            {busy ? '불러오는 중' : '웹 조작 시작'}
                          </Button>
                        </div>
                        <Button
                          label="웹 주소 저장"
                          icon={Save}
                          disabled={saved || !web.url}
                          onClick={() => run(async () => saveWeb())}
                        >
                          {saved ? '바로 연결에 저장됨' : '웹 주소 저장'}
                        </Button>
                        {site?.local ? (
                          <WebSession key={url} origin={site.origin} token={s.token} run={run} />
                        ) : site ? (
                          <p className="small">
                            외부 HTTPS 사이트는 웹 조작을 끝내면 로그인 상태가 사라집니다. 개인 Chrome의
                            로그인을 쓰려면 앱 · 데스크톱에서 해당 창을 선택하세요.
                          </p>
                        ) : (
                          <p className="small">localhost 또는 HTTPS 주소를 입력하세요.</p>
                        )}
                        {!direct && (
                          <details>
                            <summary>localhost 웹을 기기 크기로 캡처</summary>
                            <p className="small">
                              웹 조작의 로그인 정보를 쓰지 않고 화면 한 장만 가져옵니다.
                            </p>
                            <Button
                              label="웹 캡처"
                              icon={Camera}
                              onClick={() =>
                                run(async () => {
                                  const blob = await link.publish(url, mode)
                                  await capture(blob, '웹 캡처', mode, { url })
                                  close()
                                })
                              }
                            >
                              웹 캡처
                            </Button>
                          </details>
                        )}
                      </>
                    ) : (
                      <>
                        <Button
                          label="앱 파일 선택"
                          icon={FolderOpen}
                          onClick={() =>
                            run(async () => {
                              const app = await (await request('choose-app', s.token, 'POST')).json()
                              const item = { kind: 'mac' as const, appId: app.id, name: app.name }
                              link.saveShortcut(item)
                              setChosen(item)
                            })
                          }
                        >
                          앱 파일 선택 · .app
                        </Button>
                        {chosen && (
                          <Button
                            className="primary"
                            icon={AppWindow}
                            label="선택한 앱 연결"
                            onClick={() => run(() => quick(chosen))}
                          >
                            {chosen.name} 연결
                          </Button>
                        )}
                        <p className="small">
                          선택한 앱은 바로 연결에 저장됩니다. 창이 여럿이면 아래 목록에서 골라 주세요.
                        </p>
                        <p className="small">
                          Mac에서 앱이나 에뮬레이터를 연 뒤 창을 고르세요. 화면 기록과 손쉬운 사용 권한이
                          필요합니다. 보기 전용 공유에는 화면 기록 권한만 사용합니다.
                        </p>
                        <div className="row">
                          {windows.length > 0 && (
                            <select
                              aria-label="조작할 창"
                              value={windowId}
                              onChange={(e) => setWindowId(Number(e.target.value))}
                            >
                              <option value={0}>창 선택</option>
                              {windows.map((w) => (
                                <option key={w.id} value={w.id}>
                                  {w.app}
                                  {w.title ? ' · ' + w.title : ''}
                                </option>
                              ))}
                            </select>
                          )}
                          <Button
                            label="창 목록 불러오기"
                            icon={RefreshCw}
                            onClick={() => run(refreshWindows)}
                          >
                            {windows.length ? '새로고침' : busy ? '창 확인 중' : '창 목록 불러오기'}
                          </Button>
                        </div>
                        {windows.length > 0 && (
                          <div className="row">
                            <Button
                              label="보기 전용 창 공유"
                              icon={MonitorUp}
                              disabled={!windowId}
                              onClick={() => run(() => begin({ kind: 'mac', windowId, viewOnly: true }))}
                            >
                              보기 전용 공유
                            </Button>
                            <Button
                              label="앱 조작 시작"
                              icon={MousePointer2}
                              className="primary"
                              disabled={!windowId}
                              onClick={() => run(() => begin({ kind: 'mac', windowId }))}
                            >
                              앱 조작 시작
                            </Button>
                          </div>
                        )}
                      </>
                    )}
                    {!direct && (
                      <div className="row">
                        <span>보기 전용</span>
                        <Button
                          label="창 공유"
                          icon={MonitorUp}
                          onClick={() => {
                            if (typeof navigator.mediaDevices?.getDisplayMedia === 'function')
                              return run(link.share)
                            setTab('mac')
                            return run(refreshWindows)
                          }}
                        >
                          창 공유
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </div>
              {!direct && (
                <div className="row connection-actions">
                  <Button label="화면 설정" icon={Monitor} onClick={displaySettings}>
                    화면 설정
                  </Button>
                  <Button
                    label="연결 해제"
                    className="stop"
                    icon={Unplug}
                    onClick={() => run(() => link.configure(false, false))}
                  >
                    연결 해제
                  </Button>
                  {(sharing || link.hasFrame || s.control) && (
                    <Button
                      label={s.control && !s.control.viewOnly ? '화면 조작' : '공유 화면 보기'}
                      icon={Camera}
                      onClick={() => {
                        link.setLive(true)
                        close()
                      }}
                    >
                      {s.control && !s.control.viewOnly ? '화면 조작' : '공유 화면 보기'}
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
        </fieldset>
      ) : s.enabled ? (
        <>
          <p>
            {link.participant ? (
              <>
                {link.participant.name} 님은 참여자입니다. 화면을 보고 캡처하거나 공동 편집에서 내 레이어를
                수정할 수 있습니다.
              </>
            ) : (
              <>
                컴퓨터에 연결했습니다.{' '}
                {s.autoPaste ? (
                  <>
                    이미지를 받을 앱은 <strong>{target.name}</strong>입니다. Mac에서 입력창을 선택하세요.
                  </>
                ) : (
                  '이미지는 Mac 클립보드에 복사됩니다.'
                )}{' '}
                메시지는 직접 전송하세요.
              </>
            )}
          </p>
          {s.remembered && (
            <p className="small">
              {nativeTablet
                ? '마지막으로 선택한 컴퓨터에 자동으로 연결됩니다. 컴퓨터 선택에서 다른 컴퓨터를 추가하거나 선택하세요.'
                : '다음부터 이 주소에서 자동으로 연결됩니다. 연결 끊기를 누르면 이 기기의 등록이 삭제됩니다.'}
            </p>
          )}
          {link.version &&
            !link.participant &&
            (link.version.newer ? (
              <Button label="태블릿 앱 업데이트" icon={Download} onClick={showUpdate}>
                앱 업데이트 · {link.version.installed.versionName} → {link.version.available.versionName}
              </Button>
            ) : (
              <p className="small">
                태블릿 앱 {link.version.installed.versionName} ·{' '}
                {link.version.installed.versionCode === link.version.available.versionCode
                  ? '최신 버전입니다.'
                  : 'Mac에서 제공하는 버전보다 최신입니다.'}
              </p>
            ))}
          <div className="row connection-actions">
            {!link.participant && (
              <Button label="화면 설정" icon={Monitor} onClick={displaySettings}>
                화면 설정
              </Button>
            )}
            <Button
              label={nativeTablet ? '컴퓨터 선택' : '연결 끊기'}
              icon={Unplug}
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await link.forget()
                  close()
                })
              }
            >
              {nativeTablet ? '컴퓨터 선택' : '연결 끊기'}
            </Button>
            <Button
              label="공유 화면 열기"
              className="primary"
              icon={Wifi}
              onClick={() => {
                close()
                link.setLive(true)
              }}
            >
              공유 화면 열기
            </Button>
          </div>
        </>
      ) : nativeTablet ? (
        <>
          <p>저장한 컴퓨터를 선택하거나 새 QR 코드를 스캔하세요.</p>
          <Button label="다시 연결" icon={Camera} className="primary full" onClick={returnToScanner}>
            다시 연결
          </Button>
        </>
      ) : (
        <>
          <InvitationTabs
            label="내 Mac 연결"
            joining={joining}
            select={(join) => {
              setJoining(join)
              setScan(false)
              setError('')
              setKey('')
            }}
          />
          <p>
            {joining
              ? '받은 참여자 초대 링크를 붙여넣거나 QR 코드를 스캔하세요. 공동 편집에서 내 레이어에 그릴 수 있습니다.'
              : 'Mac의 TabletControl에서 ‘태블릿 연결’을 켜고 QR 코드를 스캔하거나 연결 주소를 붙여넣으세요.'}
          </p>
          {window.isSecureContext && navigator.mediaDevices && (
            <Button icon={Camera} label="QR 코드 스캔" onClick={() => setScan(!scan)}>
              {scan ? '스캔 중지' : 'QR 코드 스캔'}
            </Button>
          )}
          {scan && (
            <Scanner
              done={pair}
              fail={(e) => {
                setError(e)
                setScan(false)
              }}
            />
          )}
          <input
            type="password"
            autoComplete="off"
            aria-label={joining ? '참여자 초대 링크' : '연결 주소'}
            placeholder={joining ? '참여자 초대 링크' : 'Mac에서 복사한 연결 주소'}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <Button
            label={joining ? '참여하기' : 'Mac에 연결'}
            className="primary full"
            icon={Link2}
            disabled={busy || !key.trim()}
            onClick={() => pair(key)}
          >
            {joining ? '참여하기' : 'Mac에 연결'}
          </Button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </Modal>
  )
}

type ShortcutDrag = {
  handle: HTMLButtonElement
  pointerId: number
  from: number
  startY: number
  y: number
  active: boolean
}

export function Shortcuts({ link, start }: { link: Link; start: (choice: Shortcut) => void }) {
  const hintId = useId()
  const list = useRef<HTMLDivElement>(null)
  const drag = useRef<ShortcutDrag | null>(null)
  const [preview, setPreview] = useState<{ from: number; to?: number }>()

  function cancel() {
    const d = drag.current
    if (!d) return
    drag.current = null
    if (d.handle.hasPointerCapture(d.pointerId)) d.handle.releasePointerCapture(d.pointerId)
    setPreview(undefined)
  }
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape' || !drag.current) return
      e.preventDefault()
      cancel()
    }
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', cancel)
      cancel()
    }
  }, [])

  // The rows stay in place until release. Crossing a neighbour's midpoint
  // moves the drop line past it.
  function target(d: ShortcutDrag) {
    const rows = list.current?.querySelectorAll<HTMLElement>('.shortcut-row')
    if (!rows?.length) return
    let to = 0
    rows.forEach((row, i) => {
      if (i === d.from) return
      const { top, height } = row.getBoundingClientRect()
      if (d.y > top + height / 2) to++
    })
    return clamp(to, 0, rows.length - 1)
  }

  function begin(e: ReactPointerEvent<HTMLButtonElement>, from: number) {
    if (drag.current || !e.isPrimary || e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = {
      handle: e.currentTarget,
      pointerId: e.pointerId,
      from,
      startY: e.clientY,
      y: e.clientY,
      active: false,
    }
  }

  function track(e: ReactPointerEvent) {
    const d = drag.current
    if (!d || d.pointerId !== e.pointerId) return
    d.y = e.clientY
    if (Math.abs(d.y - d.startY) >= 4) d.active = true
    if (e.type === 'pointermove') {
      if (!d.active) return
      const to = target(d)
      setPreview((prev) => (prev?.from === d.from && prev.to === to ? prev : { from: d.from, to }))
      return
    }
    const to = e.type === 'pointerup' && d.active ? target(d) : undefined
    cancel()
    if (to !== undefined && to !== d.from) link.moveShortcut(d.from, to)
  }

  const events = {
    onPointerMove: track,
    onPointerUp: track,
    onPointerCancel: track,
    onLostPointerCapture: track,
  }

  return (
    <div className="shortcuts" ref={list}>
      <div className="shortcut-heading">
        <strong>바로 연결</strong>
        <p className="shortcut-hint" id={hintId}>
          맨 위 항목이 우선 연결됩니다.
        </p>
      </div>
      {link.shortcuts.map((entry, i) => {
        const name = entry.kind === 'web' ? entry.url + ' · ' + devices[entry.device].title : entry.name
        const key = entry.kind === 'web' ? `web:${entry.device}:${entry.url}` : `mac:${entry.appId}`
        const drop = preview?.to === i && i !== preview.from
        return (
          <div
            className="row shortcut-row"
            key={key}
            data-dragging={preview?.from === i || undefined}
            data-drop={drop ? (i < preview.from ? 'before' : 'after') : undefined}
          >
            <Button
              className="shortcut-grip"
              icon={GripVertical}
              label={name + ' 순서 변경'}
              title="위아래로 끌거나 방향키로 순서 변경"
              disabled={link.shortcuts.length < 2}
              onPointerDown={(e) => begin(e, i)}
              onContextMenu={(e) => e.preventDefault()}
              aria-keyshortcuts="ArrowUp ArrowDown"
              onKeyDown={(e) => {
                if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                e.preventDefault()
                link.moveShortcut(i, i + (e.key === 'ArrowUp' ? -1 : 1))
              }}
              {...events}
            />
            <Button
              icon={entry.kind === 'web' ? Globe : AppWindow}
              label={name + ' 바로 연결'}
              aria-describedby={i === 0 ? hintId : undefined}
              onClick={() => start(entry)}
            >
              <span>{name}</span>
              {i === 0 && <small className="shortcut-rank">1순위</small>}
            </Button>
            <Button
              icon={Trash2}
              label={name + ' 저장 삭제'}
              onClick={() => link.saveShortcut(entry, true)}
            />
          </div>
        )
      })}
    </div>
  )
}
