import { useEffect, useRef, useState, useMemo, type PointerEvent as PE } from 'react'
import {
  ArrowLeft,
  ArrowLeftToLine,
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
  Copy,
  ClipboardPaste,
  Scissors,
  TextSelect,
  TextCursor,
  Pointer,
  Undo2,
  Redo2,
  Send,
  CornerDownLeft,
  Delete,
  ChevronLeft,
  ChevronRight,
  Wifi,
  BookOpen,
  Users,
  X,
} from 'lucide-react'
import { Button } from './controls'
import { WebFilePicker, type FileRequest } from './WebFilePicker'
import { request, reason, type Link, type Capture, type Target } from './Link'
import { devices, type Device } from './example'
import { remoteKey, type RemoteKey } from './remoteKeyboard'
import { clamp, decode, type Tool } from './model'
import type { Team } from './useTeam'
import './live.css'

type WebState = {
  tab?: number
  chooser?: FileRequest
  switching?: boolean
  notice?: string
  tooltip?: Point & { client: number; text: string }
}
type Shot = {
  src: string
  blob: Blob
  width: number
  height: number
  target?: Target
  preview: boolean
  web?: WebState
}
type Point = { x: number; y: number }
type Action = 'scroll' | 'drag' | 'double' | 'secondary' | 'selectText'
type Mode = 'auto' | Action
type Input =
  | ({ type: 'hover' } & Point)
  | { type: 'leave' }
  | ({ type: 'tap' | 'double' | 'secondary' } & Point)
  | ({ type: 'scroll'; dx: number; dy: number } & Point)
  | ({ type: 'drag'; toX: number; toY: number; duration: number } & Point)
  | ({ type: 'selectText'; gesture: number } & Point &
      ({ phase: 'start'; startX: number; startY: number } | { phase: 'move' | 'end' }))
  | RemoteKey
  | { type: 'back' | 'forward' | 'reload' }
  | { type: 'closeTab'; tab: number }

const passive = (event?: Input) => event?.type === 'hover' || event?.type === 'leave'

function useFrame(link: Link) {
  const [frame, setFrame] = useState<Shot>()
  const [error, setError] = useState('')
  const refresh = useRef(() => {})
  const token = link.live ? link.session.token : ''
  const readOnly = !!link.participant
  useEffect(() => {
    setFrame(undefined)
    setError('')
    if (!token) return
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
        const res = await request('frame?live=1', token, 'GET', undefined, etag, ctl.signal)
        const id = readOnly ? null : res.headers.get('X-Control-Id')
        const stream = res.headers.has('X-Frame-Stream')
        // Stream requests wait for Chrome's next change on the server.
        if (stream) delay = 0
        else if (id) delay = 95
        if (ctl.signal.aborted) return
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
            const state = target?.kind === 'web' && res.headers.get('X-Web-State')
            const blob = await res.blob()
            const src = URL.createObjectURL(blob)
            let image
            try {
              image = await decode(src)
            } catch {
              URL.revokeObjectURL(src)
              throw Error('화면을 불러오지 못했습니다.')
            }
            if (ctl.signal.aborted) {
              URL.revokeObjectURL(src)
              return
            }
            setFrame({
              blob,
              src,
              target,
              web: state ? JSON.parse(decodeURIComponent(state)) : undefined,
              width: image.naturalWidth,
              height: image.naturalHeight,
              preview: stream && blob.type === 'image/jpeg',
            })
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
  }, [token, readOnly])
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
  sequence: number
  start: Point
  previous: Point
  bounds: ReturnType<typeof bounds>
  action: Action
  time: number
  moved: boolean
}

export async function changeWebDevice(token: string, id: string, device: Device, signal?: AbortSignal) {
  await request('input', token, 'POST', { id, event: { type: 'device', device } }, undefined, signal)
}

// The editor owns one stage. Only the pixels and input handlers change between modes.
export function useLive(
  link: Link,
  team: Team,
  guide: () => void,
  capture: Capture,
  notify: (s: string) => void,
) {
  const { frame, error: offline, refresh } = useFrame(link)
  const target = frame?.target
  const changed = !!target && !!link.lastControl && link.lastControl !== target.id
  const token = link.session.token
  const [mode, setMode] = useState<Mode>('auto')
  const [keyboard, setKeyboard] = useState(false)
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const [resizing, setResizing] = useState<Device>()
  const [bare, setBare] = useState(false)
  const [tooltip, setTooltip] = useState<Point & { text: string }>()
  const pointer = useRef<Gesture | undefined>(undefined)
  const sequence = useRef(0)
  const screen = useRef<HTMLImageElement>(null)
  const web = target?.kind === 'web'
  const tab = frame?.web?.tab ?? 0
  const controls =
    !!target && !busy && !offline && !changed && !resizing && !frame.web?.switching && link.live
  const channel = useMemo(
    () => ({
      controller: new AbortController(),
      queue: [] as Input[],
      active: false,
      hovering: undefined as Point | undefined,
      client: crypto.getRandomValues(new Uint32Array(1))[0],
    }),
    [token, target?.id, tab, link.live],
  )
  const chooser = frame?.web?.chooser
  useEffect(() => {
    pointer.current = undefined
    setMode('auto')
    setKeyboard(false)
    setValue('')
    setError('')
    setSending(false)
    setResizing(undefined)
    setBare(false)
    return () => {
      channel.controller.abort()
      channel.queue.length = 0
    }
  }, [channel])
  useEffect(() => {
    if (frame?.web?.notice) setError(frame.web.notice)
  }, [frame?.web?.notice])
  const hint = frame?.web?.tooltip
  useEffect(() => {
    const point = channel.hovering
    const image = screen.current
    if (
      !controls ||
      !image ||
      pointer.current ||
      !hint ||
      hint.client !== channel.client ||
      point?.x !== hint.x ||
      point.y !== hint.y
    )
      return setTooltip(undefined)
    // The visible page may be letterboxed inside the shared-screen element.
    const { w, h } = bounds(image)
    setTooltip({
      x: 0.5 + ((point.x - 0.5) * w) / image.clientWidth,
      y: 0.5 + ((point.y - 0.5) * h) / image.clientHeight,
      text: hint.text,
    })
  }, [hint, channel, controls])
  useEffect(() => {
    pointer.current = undefined
    if (
      controls &&
      screen.current &&
      !document.querySelector('dialog[open]') &&
      document.activeElement === document.body
    )
      screen.current.focus({ preventScroll: true })
  }, [controls, target?.device])
  useEffect(() => {
    if (link.live && target && !link.lastControl) link.setLastControl(target.id)
  }, [target, link.live, link.lastControl, link.setLastControl])
  useEffect(() => {
    if (!resizing) return
    if (target?.device === resizing) {
      setResizing(undefined)
      return
    }
    const timer = window.setTimeout(() => {
      setResizing(undefined)
      setError('기기 화면이 갱신되지 않았습니다. Mac에서 서버를 다시 시작했는지 확인하세요.')
    }, 10000)
    return () => clearTimeout(timer)
  }, [resizing, target?.device])

  async function onDevice(device: Device) {
    if (!controls || !web || sending) return
    setBare(device === 'original')
    if (device === 'original' || device === target.device) return
    setError('')
    setResizing(device)
    try {
      await changeWebDevice(token, target.id, device, channel.controller.signal)
      if (!channel.controller.signal.aborted) refresh.current()
    } catch (e) {
      if (!channel.controller.signal.aborted) {
        setResizing(undefined)
        setError(reason(e))
      }
    }
  }
  async function send(event: Input) {
    const {
      queue: pending,
      controller: { signal },
    } = channel
    if (!controls || signal.aborted) return
    setTooltip(undefined)
    const last = pending.at(-1)
    if (passive(event) && passive(last)) {
      // Only the most recent position matters between two actions.
      pending[pending.length - 1] = event
    } else if (event.type === 'scroll' && last?.type === 'scroll') {
      last.dx = clamp(last.dx + event.dx, -2400, 2400)
      last.dy = clamp(last.dy + event.dy, -2400, 2400)
    } else if (
      event.type === 'selectText' &&
      event.phase !== 'start' &&
      last?.type === 'selectText' &&
      last.phase === 'move' &&
      last.gesture === event.gesture
    ) {
      pending[pending.length - 1] = event
    } else if (
      event.type === 'text' &&
      last?.type === 'text' &&
      event.text.length + last.text.length <= 512
    ) {
      last.text += event.text
    } else if (passive(event) && pending.length >= 63) return
    else if (pending.length < 64) pending.push(event)
    else {
      setError('입력이 밀렸습니다. 잠시 후 다시 입력하세요.')
      return
    }
    if (!passive(event)) {
      setSending(true)
      setError('')
    }
    if (channel.active) return
    channel.active = true
    try {
      while (pending.length) {
        const item = pending.shift()!
        const result = request(
          'input',
          token,
          'POST',
          { id: target.id, event: item, ...(web && { client: channel.client, tab }) },
          undefined,
          signal,
        )
        if (passive(item)) {
          // A dropped move must not discard a click or keystroke queued behind it.
          await result.catch(() => {})
          continue
        }
        await result
        if (signal.aborted) return
        if (item.type === 'text') setValue((v) => (v === item.text ? '' : v))
        if (pending.length === 1 && passive(pending[0])) setSending(false)
        refresh.current()
      }
    } catch (e) {
      pending.length = 0
      if (!signal.aborted) setError(reason(e))
    } finally {
      channel.active = false
      if (!signal.aborted) setSending(false)
    }
  }

  function leave() {
    if (!channel.hovering) return
    channel.hovering = undefined
    void send({ type: 'leave' })
  }
  useEffect(() => {
    if (!controls) return
    function keydown(e: KeyboardEvent) {
      if (
        document.hidden ||
        document.querySelector('dialog[open]') ||
        (e.target !== screen.current && e.target !== document.body)
      )
        return
      const input = remoteKey(e)
      if (!input) return
      e.preventDefault()
      void send(input)
    }
    window.addEventListener('keydown', keydown)
    window.addEventListener('blur', leave)
    return () => {
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('blur', leave)
    }
  })
  function down(e: PE<HTMLImageElement>) {
    // PenWebView maps the S Pen barrel to the eraser tip, including on a live screen.
    const secondary =
      e.button === 2 || (e.pointerType === 'pen' && (e.button === 5 || !!(e.buttons & (2 | 32))))
    if (!controls || pointer.current || !e.isPrimary || (e.button !== 0 && !secondary)) return
    const r = bounds(e.currentTarget)
    const p = local(r, e)
    if (!p) return
    setTooltip(undefined)
    if (web && e.pointerType !== 'touch') channel.hovering = p
    e.currentTarget.focus({ preventScroll: true })
    e.currentTarget.setPointerCapture(e.pointerId)
    const automatic = e.pointerType === 'touch' ? 'scroll' : 'selectText'
    pointer.current = {
      id: e.pointerId,
      sequence: ++sequence.current,
      start: p,
      previous: p,
      bounds: r,
      action: secondary ? 'secondary' : mode === 'auto' ? automatic : mode,
      time: performance.now(),
      moved: false,
    }
  }
  function move(e: PE<HTMLImageElement>) {
    const g = pointer.current
    if (!g) {
      if (
        !web ||
        !controls ||
        !e.isPrimary ||
        e.buttons ||
        (e.pointerType !== 'mouse' && e.pointerType !== 'pen')
      )
        return
      const p = local(bounds(e.currentTarget), e)
      if (!p) return leave()
      channel.hovering = p
      void send({ type: 'hover', ...p })
      return
    }
    if (g.id !== e.pointerId) return
    const p = local(g.bounds, e, true)
    if (!p) return
    const distance = Math.hypot((g.start.x - p.x) * g.bounds.w, (g.start.y - p.y) * g.bounds.h)
    const threshold = g.action === 'selectText' && e.pointerType !== 'touch' ? 3 : 6
    if (!g.moved && distance < threshold) return
    if (web && g.action === 'selectText') {
      const point = { type: 'selectText', gesture: g.sequence, ...p } as const
      if (!g.moved) {
        void send({ ...point, phase: 'start', startX: g.start.x, startY: g.start.y })
      } else if (e.type !== 'pointerup') void send({ ...point, phase: 'move' })
      g.previous = p
    }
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
      if (mode === 'double' || mode === 'secondary') setMode('auto')
    } else if (g.action === 'selectText' && web) {
      void send({ type: 'selectText', gesture: g.sequence, phase: 'end', ...p })
    } else if (g.action === 'drag' || g.action === 'selectText') {
      void send({
        type: 'drag',
        ...g.start,
        toX: p.x,
        toY: p.y,
        duration: g.action === 'selectText' ? 60 : clamp(Math.round(performance.now() - g.time), 60, 1200),
      })
    }
    if (!local(g.bounds, e)) leave()
  }
  function cancel(e: PE<HTMLImageElement>) {
    const g = pointer.current
    if (!g || g.id !== e.pointerId) return
    pointer.current = undefined
    if (web && g.action === 'selectText' && g.moved)
      void send({ type: 'selectText', gesture: g.sequence, phase: 'end', ...g.previous })
    leave()
  }
  const tools = [
    ['auto', '자동', Pointer],
    ['selectText', '텍스트 선택', TextCursor],
    ['scroll', '스크롤', ArrowUpDown],
    ['drag', '드래그', Move],
    ['double', '더블 클릭', MousePointerClick],
    ['secondary', '우클릭', Mouse],
  ] as const

  async function freeze(tool: Tool = 'pen') {
    if (!frame || busy || sending || changed || resizing) return
    setBusy(true)
    try {
      let blob = frame.blob
      if (frame.preview) {
        const res = await request('frame', token, 'GET', undefined, undefined, channel.controller.signal)
        if (
          res.headers.get('Content-Type') !== 'image/png' ||
          (target &&
            (res.headers.get('X-Control-Id') !== target.id ||
              res.headers.get('X-Control-Device') !== target.device))
        )
          throw Error('조작할 화면이 바뀌었습니다. 새 화면을 확인하세요.')
        blob = await res.blob()
      }
      await capture(
        blob,
        web ? '웹 화면' : 'Mac 화면',
        target?.device,
        web ? { id: target.id } : undefined,
        tool,
      )
      link.setLive(false)
    } catch (e) {
      notify(reason(e))
    } finally {
      setBusy(false)
    }
  }
  if (!link.live) return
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
          notify(reason(e))
        } finally {
          setBusy(false)
        }
      }}
    >
      공동 편집 열기
    </Button>
  )
  const waiting = changed ? (
    <div className="waiting">
      <Monitor size={30} />
      <h2>Mac에서 조작할 화면을 변경했습니다</h2>
      <p>{target.kind === 'web' ? '새 웹 페이지' : '새 앱 창'}를 확인한 후 조작을 계속하세요.</p>
      <img className="changed-preview" src={frame.src} alt="새 조작 화면 미리보기" />
      <div className="wait-actions">
        <Button
          label="새 화면 조작"
          icon={MousePointer2}
          disabled={!!offline}
          className="primary"
          onClick={() => link.setLastControl(target.id)}
        >
          새 화면 조작
        </Button>
      </div>
    </div>
  ) : frame ? null : (
    <div className="waiting">
      <Wifi size={30} />
      <h2>{offline ? '연결을 확인하세요' : collaboration ? '공동 편집에 참여하세요' : 'Mac 화면 대기 중'}</h2>
      <p>
        {offline ||
          (collaboration
            ? team.summary?.board?.name
            : link.participant
              ? '메인이 공유를 시작하면 이곳에 화면이 표시됩니다.'
              : 'Mac에서 웹 조작이나 앱 조작을 시작하세요. 보기 전용 창도 공유할 수 있습니다.')}
      </p>
      <div className="wait-actions">
        {collaboration}
        <Button label="연결 가이드" icon={BookOpen} onClick={guide}>
          연결 가이드
        </Button>
      </div>
    </div>
  )
  const shortcuts = [
    ['selectAll', '전체 선택', TextSelect],
    ['cut', '잘라내기', Scissors],
    ['copy', '복사', Copy],
    ['paste', '붙여넣기', ClipboardPaste],
    ['undo', '실행 취소', Undo2],
    ['redo', '다시 실행', Redo2],
  ] as const
  function runShortcut(key: (typeof shortcuts)[number][0]) {
    void send({ type: 'shortcut', key })
    screen.current?.focus({ preventScroll: true })
  }
  const navigationActions = [
    ['back', '뒤로', ArrowLeft],
    ['forward', '앞으로', ArrowRight],
    ['reload', '새로고침', RotateCw],
  ] as const
  const targetName = web ? '웹' : '앱'
  const navigation =
    target &&
    !changed &&
    navigationActions.map(([type, label, icon]) => (
      <Button
        key={type}
        label={targetName + ' ' + label}
        icon={icon}
        disabled={!controls}
        onClick={() => send({ type })}
      />
    ))
  const toolButtons = target && !changed && (
    <div className="remote-tools">
      <div className="remote-nav">
        {navigation}
        {web && !!tab && (
          <Button
            label="현재 탭 닫기"
            icon={X}
            disabled={!controls || sending}
            onClick={() => send({ type: 'closeTab', tab })}
          />
        )}
      </div>
      {tools.map(([action, label, Icon]) => (
        <Button
          key={action}
          className={action === 'selectText' ? 'select-text' : ''}
          icon={Icon}
          label={label}
          active={action === mode}
          onClick={() => {
            setMode(action)
            screen.current?.focus({ preventScroll: true })
          }}
        >
          <span>{label}</span>
        </Button>
      ))}
      {shortcuts
        .filter(([key]) => key === 'copy' || key === 'paste')
        .map(([key, label, icon]) => (
          <Button
            key={key}
            className="dock-clipboard"
            label={label}
            icon={icon}
            disabled={!controls}
            onClick={() => runShortcut(key)}
          >
            <span>{label}</span>
          </Button>
        ))}
      <Button label="키보드" active={keyboard} icon={Keyboard} onClick={() => setKeyboard(!keyboard)}>
        <span>키보드</span>
      </Button>
    </div>
  )
  const canFreeze = !!frame && !changed && !busy && !sending && !resizing && !frame.web?.switching
  return {
    frame: changed ? undefined : frame,
    device: bare ? ('original' as const) : (target?.device ?? 'original'),
    onDevice: web ? onDevice : undefined,
    deviceDisabled: !controls || sending,
    resizing,
    canFreeze,
    freeze,
    waiting,
    collaboration,
    navigation: navigation && (
      <nav className="titlebar-nav" aria-label={targetName + ' 탐색'}>
        {navigation}
      </nav>
    ),
    toolButtons,
    title:
      !frame || changed
        ? '공유 화면'
        : link.participant
          ? '실시간 화면'
          : !target
            ? '보기 전용'
            : web
              ? tab
                ? '새 탭'
                : '웹 화면'
              : 'Mac 앱',
    content: frame && !changed && (
      <div className="screen">
        {target && chooser?.client === channel.client && (
          <WebFilePicker
            key={chooser.id}
            chooser={chooser}
            target={target.id}
            token={token}
            signal={channel.controller.signal}
            refresh={refresh.current}
            notify={notify}
          />
        )}
        <img
          className={target ? 'controllable' : ''}
          data-mode={mode}
          ref={screen}
          tabIndex={target ? 0 : -1}
          draggable={false}
          src={frame.src}
          alt="Mac 공유 화면"
          onPointerDown={down}
          onPointerMove={move}
          onPointerLeave={(e) => {
            if (!pointer.current && e.pointerType !== 'touch') leave()
          }}
          onPointerUp={up}
          onPointerCancel={cancel}
          onLostPointerCapture={cancel}
          onContextMenu={(e) => e.preventDefault()}
          onWheel={(e) => {
            if (e.ctrlKey || e.metaKey) return
            e.stopPropagation()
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
        {tooltip && (
          <span
            className="web-tooltip"
            role="tooltip"
            style={{
              [tooltip.x < 0.5 ? 'left' : 'right']: Math.min(tooltip.x, 1 - tooltip.x) * 100 + '%',
              [tooltip.y < 0.5 ? 'top' : 'bottom']:
                `calc(${Math.min(tooltip.y, 1 - tooltip.y) * 100}% + 16px)`,
            }}
          >
            {tooltip.text}
          </span>
        )}
        {frame.web?.switching ? (
          <div className="live-error" role="status">
            탭을 전환하는 중…
          </div>
        ) : offline ? (
          <button className="live-error" onClick={() => refresh.current()} role="alert">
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
    ),
    keyboard: target && keyboard && !changed && (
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
        <Button label="Enter 키" icon={CornerDownLeft} onClick={() => send({ type: 'key', key: 'Enter' })} />
        <Button label="왼쪽 키" icon={ChevronLeft} onClick={() => send({ type: 'key', key: 'ArrowLeft' })} />
        <Button
          label="오른쪽 키"
          icon={ChevronRight}
          onClick={() => send({ type: 'key', key: 'ArrowRight' })}
        />
      </form>
    ),
    inspector: (
      <aside className="remote-panel">
        <div className="properties">
          <div className="section-title">
            <MousePointer2 size={18} />
            <h2>{toolButtons ? '화면 조작' : '공유 화면'}</h2>
          </div>
          {toolButtons}
          <p className="tip">
            {link.participant
              ? '그리기 도구를 누르면 개인 캡처를 편집합니다. 개인 작업이 있으면 공동 편집 열기로 참여하세요.'
              : toolButtons
                ? mode === 'selectText'
                  ? '손가락이나 펜으로 글자를 쓸어 선택한 뒤 복사를 누르세요.'
                  : '자동 모드에서는 펜이나 마우스로 글자를 선택하고 손가락으로 스크롤합니다.'
                : '공유된 화면을 고정하면 그 위에 그릴 수 있습니다.'}
          </p>
        </div>
        {toolButtons && (
          <div className="properties">
            <h2>편집 단축키</h2>
            <div className="remote-shortcuts">
              {shortcuts.map(([key, label, Icon]) => (
                <Button
                  key={key}
                  label={label}
                  disabled={!controls}
                  icon={Icon}
                  onClick={() => runShortcut(key)}
                >
                  {label}
                </Button>
              ))}
            </div>
            <p className="tip">
              {web
                ? '입력란을 누르고 ⌘V 또는 Ctrl+V로 Mac이나 이 웹 화면에서 마지막으로 복사한 내용을 붙여넣으세요.'
                : '복사와 붙여넣기는 Mac 클립보드를 사용합니다.'}
            </p>
          </div>
        )}
      </aside>
    ),
    actions: (
      <div className="live-actions">
        <Button
          icon={ArrowLeftToLine}
          label="편집기로 돌아가기"
          disabled={busy}
          onClick={() => link.setLive(false)}
        >
          <span>편집기로 돌아가기</span>
        </Button>
        {frame && !changed && (
          <Button
            label="화면 고정 후 편집"
            className="primary"
            icon={PenLine}
            disabled={!canFreeze}
            onClick={() => void freeze()}
          >
            화면 고정 후 편집
          </Button>
        )}
      </div>
    ),
  }
}
export type Live = NonNullable<ReturnType<typeof useLive>>
