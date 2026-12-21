import { useState, useEffect, useRef } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { MonitorUp, Camera, Unplug, Globe, Link2, Copy, Square, ChevronDown, Wifi, MousePointer2, RefreshCw, AppWindow } from 'lucide-react'
import { Button, Modal, Switch } from './controls'
import { type Device, devices } from './example'
import { Scanner } from './Scanner'
import { surface } from './model'

export type Target = { kind: 'web'|'mac', id:string, device:Device }
type WindowOption = {id:number, title:string, app:string}
type Choice = {kind:'web',url:string,device:Device}|{kind:'mac',windowId:number}
interface Session {
  control?: Target
  role: 'host' | 'guest'
  token: string
  urls: string[]
  guestPort: number
  pairKey?: string
  origin: string
  enabled: boolean
  autoPaste: boolean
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
const fragment = new URLSearchParams(location.hash.slice(1)).get('key')
if (fragment) history.replaceState(null, '', location.pathname)
export async function request(
  path: string,
  token = '',
  method = 'GET',
  body?: Blob | object,
  etag?: string,
  signal?: AbortSignal,
) {
  const headers = new Headers()
  if (token) headers.set('Authorization', 'Bearer ' + token)
  if (etag) headers.set('If-None-Match', etag)
  if (body && !(body instanceof Blob)) headers.set('Content-Type', 'application/json')
  let res: Response
  try {
    res = await fetch('/api/' + path, {
      method,
      headers,
      signal,
      body: body instanceof Blob ? body : JSON.stringify(body),
      cache: 'no-store',
    })
  } catch {
    throw Error('Mac에 연결할 수 없습니다. 네트워크와 실행 상태를 확인하세요.')
  }
  if (!res.ok && res.status !== 304) {
    const data = await res.json().catch(() => ({}))
    if (res.status === 401 && localStorage.getItem('paired') === token) localStorage.removeItem('paired')
    throw Error(data.message || 'Mac에서 TabletControl을 실행하고 연결해 주세요.')
  }
  return res
}
async function getSession(key: string) {
  const s: Session = await (await request('session')).json()
  if (s.role === 'host') return s
  if (!key) return empty
  const status = await (await request('status', key)).json()
  localStorage.setItem('paired', key)
  return { ...empty, token: key, autoPaste: status.autoPaste, enabled: true }
}
export function useLink(notify: (s: string) => void) {
  const [session, setSession] = useState<Session>(empty)
  const [online, setOnline] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [hasFrame, setHasFrame] = useState(false)
  const [live, setLive] = useState(false)
  const [interactive,setInteractive] = useState(false)
  const stream = useRef<MediaStream | null>(null)
  const uploads = useRef<AbortController | null>(null)
  const { token, role } = session
  async function connect(key: string) {
    const s = await getSession(key)
    setSession(s)
    setOnline(true)
    if (s.role === 'guest' && s.enabled) setLive(true)
  }
  useEffect(() => {
    const savedKey = fragment || localStorage.getItem('paired') || ''
    connect(savedKey).catch((e) => {
      if (savedKey) notify(reason(e))
    })
    const reconnect = () => {
      getSession(localStorage.getItem('paired') || '')
        .then((s) => {
          setSession(s)
          setOnline(true)
        })
        .catch(() => setOnline(false))
    }
    window.addEventListener('online', reconnect)
    return () => window.removeEventListener('online', reconnect)
  }, [])
  useEffect(() => {
    function close() {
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
  const controlId=session.control?.id
  useEffect(()=>{
    if(!controlId||role!=='host')return
    const heartbeat=async()=>{
      try {await request('control',token,'PUT',{id:controlId})}
      catch {
        try {setSession(await getSession(''))}catch{setOnline(false)}
      }
    }
    const timer=window.setInterval(heartbeat,25000)
    function release(){
      void fetch('/api/control',{
        method:'DELETE',keepalive:true,body:JSON.stringify({id:controlId}),
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      }).catch(()=>{})
    }
    window.addEventListener('pagehide',release)
    window.addEventListener('pageshow',heartbeat)
    return ()=>{
      window.removeEventListener('pagehide',release)
      window.removeEventListener('pageshow',heartbeat)
      clearInterval(timer)
    }
  },[token,controlId,role])
  async function beginControl(spec:Choice){
    const control:Target=await (await request('control',token,'POST',spec)).json()
    setSession(prev=>({...prev,control}));setHasFrame(false)
  }
  async function endControl(){
    if(!controlId)return
    try{await request('control',token,'DELETE',{id:controlId})}
    finally{setSession(await getSession(''));setInteractive(false)}
  }
  async function stop() {
    const old = stream.current
    stream.current = null
    uploads.current?.abort()
    old?.getTracks().forEach((t) => t.stop())
    setSharing(false)
    setHasFrame(false)
    await request('frame', token, 'DELETE')
  }
  async function configure(enabled: boolean, autoPaste: boolean) {
    if (!enabled && sharing) await stop()
    const next = await (await request('session', token, 'POST', { enabled, autoPaste })).json()
    setSession(next)
    if (!enabled || !session.enabled){setHasFrame(false);setInteractive(false)}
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
  async function attach(blob: Blob) {
    return (await request('attach', token, 'POST', blob)).json() as Promise<{
      status: string
      message: string
    }>
  }
  function forget() {
    localStorage.removeItem('paired')
    setSession(empty)
    setInteractive(false)
    setLive(false)
  }
  return {
    session,
    interactive,setInteractive,beginControl,endControl,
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
export type Capture = (blob: Blob, name: string, device?: Device) => Promise<void>
export function Connection({
  link,
  close,
  capture,
  device,
}: {
  link: Link
  close: () => void
  capture: Capture
  device: Device
}) {
  const { session: s, host, sharing } = link
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState('')
  const [scan, setScan] = useState(false)
  const [method, setMethod] = useState('0')
  const [tab,setTab]=useState<'web'|'mac'>('web')
  const [windows,setWindows]=useState<WindowOption[]>([])
  const [windowId,setWindowId]=useState(0)
  async function refreshWindows(){
    const list:WindowOption[]=await (await request('windows',s.token)).json()
    setWindows(list)
    setWindowId(0)
    if(!list.length)throw Error('선택할 수 있는 창이 없습니다. 앱을 열고 다시 불러오세요.')
  }
  const [url, setUrl] = useState('http://localhost:3000')
  const [mode, setMode] = useState<Device>(device === 'original' ? 'web' : device)
  const [auto, setAuto] = useState(s.autoPaste || !s.enabled)
  const [copied, setCopied] = useState(false)
  const urls = [
    ...(s.origin ? [s.origin + '/#key=' + s.pairKey] : []),
    ...s.urls,
    'http://localhost:' + s.guestPort + '/#key=' + s.pairKey,
  ]
  const address = urls[Number(method)]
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
  function pair(address: string) {
    setScan(false)
    void run(async () => {
      if (address.includes('://') && new URL(address).origin !== location.origin)
        throw Error('설치한 앱과 같은 주소의 QR 코드를 사용하세요.')
      const token = address.split('#key=').pop()?.trim()
      if (!token || !/^[-_a-zA-Z0-9]{43}$/.test(token)) throw Error('Mac에 표시된 연결 주소를 입력하세요.')
      await link.connect(token)
      close()
    })
  }
  return (
    <Modal title={host ? '태블릿 연결' : 'Mac 연결'} close={close}>
      {!link.online && (
        <p>
          연결을 확인하지 못했습니다. Mac에서 <code>npm start</code>로 실행한 주소를 사용하세요.
        </p>
      )}
      {host ? (
        <fieldset disabled={busy}>
          {!s.enabled ? (
            <p>
              QR 코드를 가진 기기는 직접 조작을 시작한 웹이나 앱에 입력하고, Mac 클립보드로 이미지를 보낼 수 있습니다. 신뢰하는 기기만 연결하세요.
            </p>
          ) : (
            <div className="pair">
              <QRCodeSVG value={address} size={148} marginSize={2} />
              <div>
                <strong>태블릿 카메라로 스캔하세요</strong>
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
          )}
          <Switch
            label="T3 Code 자동 붙여넣기"
            value={s.enabled ? s.autoPaste : auto}
            onChange={(v) => {
              setAuto(v)
              if (s.enabled) void run(() => link.configure(true, v))
            }}
          />
          <p className="small">
            Mac에서 원하는 T3 Code 채팅 입력창을 클릭해 두세요. 권한이나 포커스가 없으면 클립보드에만
            복사합니다.
          </p>
          {!s.enabled ? (
            <Button
              label="연결 시작"
              className="primary full"
              icon={Link2}
              onClick={() => run(() => link.configure(true, auto))}
            >
              연결 시작
            </Button>
          ) : (
            <>
              <hr />
              {s.control ? <>
                <div className="row">
                  <strong>{s.control.kind==='web'?'웹':'앱 창'} 조작 중</strong>
                  <Button label="조작 종료" className="stop" icon={Square} onClick={()=>run(link.endControl)}>조작 종료</Button>
                </div>
                <p className="small">{s.control.kind==='web'?'Mac의 이 탭을 열어 두세요. 편집하는 동안에도 페이지가 유지됩니다.':'선택한 앱 창을 Mac에서 맨 앞으로 가져오세요. 다른 창이 가리면 입력이 차단됩니다.'}</p>
              </> : sharing ?
                <div className="row"><strong>창 공유 중 · 보기 전용</strong>
                <Button label="공유 중지" icon={Square} className="stop" onClick={()=>run(link.stop)}>공유 중지</Button></div>:
                <>
                  <strong>태블릿에서 직접 조작</strong>
                  <div className="source-tabs">
                  <Button label="웹" icon={Globe} active={tab==='web'} onClick={()=>{setTab('web');setError('')}}>웹</Button>
                  <Button label="앱 · 데스크톱" icon={AppWindow} active={tab==='mac'} onClick={()=>{setTab('mac');setError('')}}>앱 · 데스크톱</Button>
                  </div>
                  {tab==='web'?<>
                    <input aria-label="localhost 웹 주소" value={url} onChange={e=>setUrl(e.target.value)} type="url" placeholder="http://localhost:3000"/>
                    <div className="row">
                     <select aria-label="캡처 기기" value={mode} onChange={e=>setMode(e.target.value as Device)}>
                       {Object.entries(devices).filter(([k])=>k!=='original').map(([k,d])=><option key={k} value={k}>{d.title} · {d.width} × {d.height}</option>)}
                     </select>
                     <Button label="웹 조작 시작" className="primary" icon={MousePointer2} onClick={()=>run(()=>link.beginControl({kind:'web',url,device:mode}))}>{busy?'불러오는 중':'웹 조작 시작'}</Button>
                    </div>
                    <p className="small">이 주소를 별도 Chrome 세션에서 엽니다. 기존 로그인 상태는 가져오지 않습니다.</p>
                    <details>
                      <summary>localhost 웹을 기기 크기로 캡처</summary>
                      <p className="small">위 주소의 화면 한 장만 가져옵니다.</p>
                      <Button label="웹 캡처" icon={Camera} onClick={()=>run(async()=>{const blob=await link.publish(url,mode);await capture(blob,'웹 캡처',mode);close()})}>웹 캡처</Button>
                    </details>
                  </>:<>
                    <p className="small">Mac에서 실행한 앱이나 에뮬레이터 창을 고르세요. 화면 기록과 손쉬운 사용 권한이 필요합니다.</p>
                    <div className="row">
                      {windows.length>0&&<select aria-label="조작할 창" value={windowId} onChange={e=>setWindowId(Number(e.target.value))}>
                        <option value={0}>창 선택</option>
                        {windows.map(w=><option key={w.id} value={w.id}>{w.app}{w.title?' · '+w.title:''}</option>)}
                      </select>}
                      <Button label="창 목록 불러오기" icon={RefreshCw} onClick={()=>run(refreshWindows)}>{windows.length?'새로고침':busy?'창 확인 중':'창 목록 불러오기'}</Button>
                    </div>
                    {windows.length>0&&<Button label="앱 조작 시작" icon={MousePointer2} className="primary" disabled={!windowId} onClick={()=>run(()=>link.beginControl({kind:'mac',windowId}))}>앱 조작 시작</Button>}
                  </>}
                  <div className="row"><span>보기 전용</span>
                  <Button label="창 공유" icon={MonitorUp} onClick={()=>run(link.share)}>창 공유</Button></div>
                </>}
              <div className="row">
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
                    label="공유 화면 보기"
                    icon={Camera}
                    onClick={() => {
                      link.setLive(true)
                      close()
                    }}
                  >
                    {s.control?'조작 화면 열기':'공유 화면 보기'}
                  </Button>
                )}
              </div>
            </>
          )}
        </fieldset>
      ) : s.enabled ? (
        <>
          <p>Mac에 연결했습니다. 수정안은 Mac 클립보드로 전달되며 채팅은 직접 전송합니다.</p>
          <div className="row">
            <Button
              label="연결 끊기"
              icon={Unplug}
              onClick={() => {
                link.forget()
                close()
              }}
            >
              연결 끊기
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
      ) : (
        <>
          <p>
            Mac의 TabletControl에서 ‘태블릿 연결’을 켜고 QR 코드를 스캔하세요. 설치한 앱에서는 여기서 직접
            스캔하거나 연결 주소를 붙여넣으세요.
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
            aria-label="연결 주소"
            placeholder="Mac에서 복사한 연결 주소"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <Button
            label="Mac에 연결"
            className="primary full"
            icon={Link2}
            disabled={busy}
            onClick={() => pair(key)}
          >
            Mac에 연결
          </Button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <details>
        <summary>앱 설치와 인터넷 · 유선 연결</summary>
        <p>
          설치하려면 HTTPS 또는 localhost로 여세요. iPad는 Safari의 공유 메뉴에서 ‘홈 화면에 추가’, 갤럭시
          탭은 Chrome 메뉴에서 ‘앱 설치’를 선택합니다.
        </p>
        <p>
          인터넷은 Tailscale Serve로 태블릿 포트만 연결하세요. Android USB는 Chrome 포트 전달에서 태블릿
          포트를 같은 번호로 연결하세요. 자세한 설정은 README에 있습니다.
        </p>
        <p>Wi-Fi의 일반 HTTP 주소는 암호화되지 않습니다. 개인 네트워크에서만 사용하세요.</p>
      </details>
    </Modal>
  )
}
