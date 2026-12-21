import { useEffect, useRef, useState, type PointerEvent as PE } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  RotateCw,
  PenLine,
  Keyboard,
  MousePointer2,
  ArrowUpDown,
  Move,
  MousePointerClick,
  Mouse,
  Monitor,
  Globe,
  Send,
  CornerDownLeft,
  Delete,
  ChevronLeft,
  ChevronRight,
  Wifi,
  BookOpen,
  Users,
} from 'lucide-react'
import { Button } from './controls'
import { request, reason, type Link, type Capture, type Target } from './Link'
import { devices, type Device } from './example'
import { clamp, decode } from './model'
import { ProjectionButton } from './Projection'
import type { Team } from './useTeam'
import './live.css'

type Shot = { src: string; blob: Blob; target?: Target }
type Point = { x: number; y: number }
type Action = 'scroll' | 'drag' | 'double' | 'secondary'
type Input =
  | ({ type: 'tap' | 'double' | 'secondary' } & Point)
  | ({ type: 'scroll'; dx: number; dy: number } & Point)
  | ({ type: 'drag'; toX: number; toY: number; duration: number } & Point)
  | { type: 'text'; text: string }
  | { type: 'key'; key: string }
  | { type: 'back' | 'forward' | 'reload' }

function useFrame(link: Link) {
  const [frame, setFrame] = useState<Shot>()
  const [error, setError] = useState('')
  const refresh = useRef(() => {})
  const token = link.session.token
  const displayHeaders = link.projection.headers
  const accepted = useRef(link.lastControl)
  accepted.current = link.lastControl
  useEffect(() => {
    let etag: string | undefined
    let timer = 0,
      reading = false,
      again = false
    const ctl = new AbortController()
    async function poll() {
      clearTimeout(timer)
      if (ctl.signal.aborted || document.hidden) return
      if (reading) {
        again = true
        return
      }
      reading = true
      let delay = 400
      try {
        const res = await request(
          'frame',
          token,
          'GET',
          undefined,
          etag,
          ctl.signal,
          undefined,
          displayHeaders ? { ...displayHeaders(), 'X-Display-Control': accepted.current } : undefined,
        )
        const id = link.participant ? null : res.headers.get('X-Control-Id')
        if (id) delay = 95
        if (res.status !== 304) {
          if (res.status === 204) {
            setFrame(undefined)
          } else {
            const target: Target | undefined = id
              ? {
                  id,
                  kind: res.headers.get('X-Control-Kind') === 'mac' ? 'mac' : 'web',
                  device: res.headers.get('X-Control-Device') as Device,
                }
              : undefined
            const blob = await res.blob()
            const src = URL.createObjectURL(blob)
            try {
              await decode(src)
            } catch {
              URL.revokeObjectURL(src)
              throw Error('화면을 불러오지 못했습니다.')
            }
            if (ctl.signal.aborted) {
              URL.revokeObjectURL(src)
              return
            }
            setFrame({ blob, src, target })
          }
          etag = res.headers.get('etag') || undefined
        }
        setError('')
      } catch (e) {
        if (ctl.signal.aborted) return
        setError(reason(e))
        delay = 1300
      } finally {
        reading = false
        if (!ctl.signal.aborted) timer = window.setTimeout(poll, again ? 0 : delay)
        again = false
      }
    }
    refresh.current = poll
    document.addEventListener('visibilitychange', poll)
    void poll()
    return () => {
      ctl.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', poll)
    }
  }, [token, displayHeaders])
  useEffect(
    () => () => {
      if (frame) URL.revokeObjectURL(frame.src)
    },
    [frame],
  )
  return { frame, error, refresh }
}

function bounds(img: HTMLImageElement) {
  const r = img.getBoundingClientRect()
  const scale = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight)
  const w = scale * img.naturalWidth,
    h = scale * img.naturalHeight
  return { w, h, left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2 }
}
function local(r: ReturnType<typeof bounds>, e: { clientX: number; clientY: number }, clip = false) {
  const x = (e.clientX - r.left) / r.w,
    y = (e.clientY - r.top) / r.h
  if (!Number.isFinite(x + y) || (!clip && (x < 0 || x > 1 || y < 0 || y > 1))) return
  return { x: clamp(x, 0, 1), y: clamp(y, 0, 1) }
}
type Gesture = {
  id: number
  start: Point
  previous: Point
  bounds: ReturnType<typeof bounds>
  action: Action
  time: number
  moved: boolean
}

// The rendered image can have letterboxing on either axis. Only its content accepts taps.
function Remote({
  collaboration,
  projection,
  frame,
  token,
  refresh,
  freeze,
  busy,
  exit,
  offline,
}: {
  collaboration: React.ReactNode
  projection: Link['projection']
  frame: Shot
  token: string
  refresh: () => void
  freeze: () => void
  busy: boolean
  exit: () => void
  offline: string
}) {
  const target = frame.target
  const [mode, setMode] = useState<Action>('scroll')
  const [keyboard, setKeyboard] = useState(false)
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const pointer = useRef<Gesture | undefined>(undefined)
  const queue = useRef<Input[]>([])
  const active = useRef(false)
  const controller = useRef(new AbortController())
  const web = target?.kind === 'web'
  const controls = !!target && !busy && !offline
  useEffect(() => {
    if (offline) pointer.current = undefined
  }, [offline])
  useEffect(
    () => () => {
      controller.current.abort()
      queue.current = []
    },
    [],
  )
  async function send(event: Input) {
    if (!controls || controller.current.signal.aborted) return
    const pending = queue.current
    const last = pending.at(-1)
    if (event.type === 'scroll' && last?.type === 'scroll') {
      last.dx = clamp(last.dx + event.dx, -2400, 2400)
      last.dy = clamp(last.dy + event.dy, -2400, 2400)
    } else if (pending.length < 8) pending.push(event)
    else return
    if (active.current) return
    active.current = true
    setSending(true)
    setError('')
    try {
      while (pending.length) {
        const item = pending.shift()!
        await request(
          'input',
          token,
          'POST',
          { id: target.id, event: item },
          undefined,
          controller.current.signal,
        )
        if (item.type === 'text') setValue((v) => (v === item.text ? '' : v))
        refresh()
      }
    } catch (e) {
      pending.length = 0
      if (!controller.current.signal.aborted) setError(reason(e))
    } finally {
      active.current = false
      setSending(false)
    }
  }
  function down(e: PE<HTMLImageElement>) {
    if (!controls || !e.isPrimary || ![0, 2].includes(e.button)) return
    const r = bounds(e.currentTarget)
    const p = local(r, e)
    if (!p) return
    e.currentTarget.setPointerCapture(e.pointerId)
    pointer.current = {
      id: e.pointerId,
      start: p,
      previous: p,
      bounds: r,
      action: e.button === 2 ? 'secondary' : mode,
      time: performance.now(),
      moved: false,
    }
  }
  function move(e: PE<HTMLImageElement>) {
    const g = pointer.current
    if (!g || g.id !== e.pointerId) return
    const p = local(g.bounds, e, true)
    if (!p) return
    const distance = Math.hypot((g.start.x - p.x) * g.bounds.w, (g.start.y - p.y) * g.bounds.h)
    if (!g.moved && distance < 6) return
    g.moved = true
    if (g.action === 'scroll' && target) {
      const { width, height } = devices[target.device]
      const dx = Math.round((g.previous.x - p.x) * (width || g.bounds.w))
      const dy = Math.round((g.previous.y - p.y) * (height || g.bounds.h))
      if (dx || dy) {
        g.previous = p
        void send({ type: 'scroll', ...g.start, dx: clamp(dx, -2400, 2400), dy: clamp(dy, -2400, 2400) })
      }
    }
  }
  function up(e: PE<HTMLImageElement>) {
    const g = pointer.current
    if (!g || g.id !== e.pointerId) return
    move(e)
    pointer.current = undefined
    const p = local(g.bounds, e, true)
    if (!p) return
    if (!g.moved) {
      void send({ type: g.action === 'double' || g.action === 'secondary' ? g.action : 'tap', ...p })
      if (g.action === 'double' || g.action === 'secondary') setMode('scroll')
    } else if (g.action === 'drag') {
      void send({
        type: 'drag',
        ...g.start,
        toX: p.x,
        toY: p.y,
        duration: clamp(Math.round(performance.now() - g.time), 60, 1200),
      })
    }
  }
  const nav = web && (
    <>
      <Button label="웹 뒤로" icon={ArrowLeft} onClick={() => send({ type: 'back' })} />
      <Button label="웹 앞으로" icon={ArrowRight} onClick={() => send({ type: 'forward' })} />
      <Button label="웹 새로고침" icon={RotateCw} onClick={() => send({ type: 'reload' })} />
    </>
  )
  const tools = [
    ['scroll', '스크롤', ArrowUpDown],
    ['drag', '드래그', Move],
    ['double', '더블 클릭', MousePointerClick],
    ['secondary', '우클릭', Mouse],
  ] as const
  return (
    <>
      <header>
        <div className="live-title">
          {web ? <Globe size={19} /> : <Monitor size={19} />}
          <strong>{target ? '조작 모드' : '보기 전용'}</strong>
          {target && <span>{web ? devices[target.device].title : 'Mac 앱'}</span>}
          <ProjectionButton projection={projection} />
        </div>
        {collaboration}
        <button onClick={exit} disabled={busy}>
          편집기로 돌아가기
        </button>
      </header>
      <div className="screen">
        <img
          className={target ? 'controllable' : ''}
          draggable={false}
          src={frame.src}
          alt="Mac 공유 화면"
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={() => {
            pointer.current = undefined
          }}
          onLostPointerCapture={() => {
            pointer.current = undefined
          }}
          onContextMenu={(e) => e.preventDefault()}
          onWheel={(e) => {
            const p = local(bounds(e.currentTarget), e)
            if (p)
              void send({
                type: 'scroll',
                ...p,
                dx: clamp(e.deltaX, -2400, 2400),
                dy: clamp(e.deltaY, -2400, 2400),
              })
          }}
        />
        {offline ? (
          <button className="live-error" onClick={refresh} role="alert">
            {offline} · 다시 연결 중
          </button>
        ) : (
          error && (
            <button className="live-error" onClick={() => setError('')} role="alert">
              {error}
            </button>
          )
        )}
      </div>
      {keyboard && (
        <form
          className="remote-keyboard"
          onSubmit={(e) => {
            e.preventDefault()
            if (value) void send({ type: 'text', text: value })
          }}
        >
          <input
            aria-label="전달할 글자"
            autoFocus
            autoComplete="off"
            placeholder="입력할 내용을 적어 주세요"
            maxLength={512}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <Button label="글자 입력" type="submit" disabled={sending || !value || !controls} icon={Send}>
            입력
          </Button>
          <Button
            label="한 글자 지우기"
            icon={Delete}
            onClick={() => send({ type: 'key', key: 'Backspace' })}
          />
          <Button
            label="Enter 키"
            icon={CornerDownLeft}
            onClick={() => send({ type: 'key', key: 'Enter' })}
          />
          <Button
            label="왼쪽 키"
            icon={ChevronLeft}
            onClick={() => send({ type: 'key', key: 'ArrowLeft' })}
          />
          <Button
            label="오른쪽 키"
            icon={ChevronRight}
            onClick={() => send({ type: 'key', key: 'ArrowRight' })}
          />
        </form>
      )}
      <div className="live-actions">
        {target && (
          <div className="remote-tools">
            {nav}
            {web && <b />}
            {tools.map(([action, label, Icon]) => (
              <Button
                key={action}
                icon={Icon}
                label={label}
                active={action === mode}
                onClick={() => setMode(action)}
              >
                {action === mode ? <span>{label}</span> : null}
              </Button>
            ))}
            <Button label="키보드" active={keyboard} icon={Keyboard} onClick={() => setKeyboard(!keyboard)} />
          </div>
        )}
        <Button
          label="화면 고정 후 편집"
          className="primary"
          icon={PenLine}
          disabled={busy || sending}
          onClick={freeze}
        >
          화면 고정 후 편집
        </Button>
      </div>
    </>
  )
}
export function Live({
  link,
  capture,
  guide,
  team,
}: {
  team: Team
  link: Link
  capture: Capture
  guide: () => void
}) {
  const { frame, error, refresh } = useFrame(link)
  const target = frame?.target
  const changed = target && link.lastControl && link.lastControl !== target.id
  useEffect(() => {
    if (target && !link.lastControl) link.setLastControl(target.id)
  }, [target, link.lastControl, link.setLastControl])
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  function exit() {
    link.setLive(false)
  }
  const collaboration = team.summary?.board && !team.active && (
    <Button
      className="join-team"
      icon={Users}
      label="공동 편집 열기"
      disabled={busy}
      onClick={async () => {
        setBusy(true)
        try {
          await team.join()
        } catch (e) {
          setFailure(reason(e))
          setBusy(false)
        }
      }}
    >
      공동 편집 열기
    </Button>
  )
  async function freeze() {
    if (!frame || busy) return
    setBusy(true)
    setFailure('')
    try {
      await capture(frame.blob, frame.target?.kind === 'web' ? '웹 화면' : 'Mac 화면', frame.target?.device)
      exit()
    } catch (e) {
      setFailure(reason(e))
      setBusy(false)
    }
  }
  return (
    <section className="live" aria-label="공유 화면">
      {changed ? (
        <div className="waiting">
          <Monitor size={30} />
          <h2>Mac에서 조작할 화면을 변경했습니다</h2>
          <p>{target.kind === 'web' ? '새 웹 페이지' : '새 앱 창'}를 확인한 후 조작을 계속하세요.</p>
          <img className="changed-preview" src={frame.src} alt="새 조작 화면 미리보기" />
          <div className="wait-actions">
            <ProjectionButton projection={link.projection} />
            <Button label="편집기로 돌아가기" icon={PenLine} onClick={exit}>
              편집기로 돌아가기
            </Button>
            <Button
              label="새 화면 조작"
              icon={MousePointer2}
              disabled={!!error}
              className="primary"
              onClick={() => link.setLastControl(target.id)}
            >
              새 화면 조작
            </Button>
          </div>
        </div>
      ) : frame ? (
        <Remote
          collaboration={collaboration}
          projection={link.projection}
          offline={error}
          key={frame.target?.id || 'view'}
          frame={frame}
          token={link.session.token}
          refresh={() => refresh.current()}
          freeze={freeze}
          busy={busy}
          exit={exit}
        />
      ) : (
        <div className="waiting">
          <Wifi size={30} />
          <h2>
            {error ? '연결을 확인하세요' : collaboration ? '공동 편집에 참여하세요' : 'Mac 화면 대기 중'}
          </h2>
          <p>
            {error ||
              (collaboration
                ? team.summary?.board?.name
                : link.participant
                  ? '메인이 공유를 시작하면 이곳에 화면이 표시됩니다.'
                  : 'Mac에서 웹 조작이나 앱 조작을 시작하세요. 보기 전용 창도 공유할 수 있습니다.')}
          </p>
          <div className="wait-actions">
            <ProjectionButton projection={link.projection} />
            {collaboration}
            <Button label="연결 가이드" icon={BookOpen} onClick={guide}>
              연결 가이드
            </Button>
            <Button label="편집기로 돌아가기" icon={MousePointer2} onClick={exit}>
              편집기로 돌아가기
            </Button>
          </div>
        </div>
      )}
      {failure && <p role="alert">{failure}</p>}
    </section>
  )
}
