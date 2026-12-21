import { useState, useRef, useEffect } from 'react'
import {
  Undo2,
  Redo2,
  ChevronDown,
  Download,
  Paperclip,
  Copy,
  BookOpen,
  ImagePlus,
  FileImage,
  Wifi,
  MonitorSmartphone,
  Monitor,
  PanelRight,
  PenLine,
  Check,
  Camera,
  MousePointer2,
  FilePlus2,
  Lightbulb,
  Trash2,
} from 'lucide-react'
import {
  type Tool,
  type Doc,
  type Layer,
  type Ink,
  type Pt,
  defaults,
  loadFile,
  label,
  layer,
  save,
  exportPng,
  uid,
  surface,
  picture,
} from './model'
import { type Device, example } from './example'
import { Board } from './Board'
import { Toolbar, Inspector } from './Inspector'
import { Button, Modal } from './controls'
import { Connection, reason, useLink } from './Link'
import { Live } from './Live'
import { Guide } from './Guide'
import { DisplaySettings } from './DisplaySettings'
import { ProjectionButton } from './Projection'

const presets: Partial<Record<Tool, Partial<Ink>>> = {
  marker: { size: 34, opacity: 0.38, color: '#ffd249' },
  eraser: { size: 48 },
  text: { size: 42 },
  arrow: { size: 7 },
}
type Page = { doc: Doc; device: Device }
type Dialog = 'file' | 'connect' | 'text' | 'clear' | 'help'
type History = { back: Page[]; current: Page; forward: Page[] }

export function App({ initial, warn }: { initial: Page; warn?: string }) {
  const [history, setHistory] = useState<History>({ back: [], current: initial, forward: [] })
  const { back, current, forward } = history
  const { doc, device } = current
  const [message, setMessage] = useState(warn || '')
  const toast = useRef(0)
  function notify(text: string) {
    setMessage(text)
    clearTimeout(toast.current)
    toast.current = window.setTimeout(() => setMessage(''), 5800)
  }
  const link = useLink(notify)
  const [displayOpen, setDisplayOpen] = useState(false)
  function displaySettings() {
    setDisplayOpen(true)
  }
  const [guideOpen, setGuideOpen] = useState(false)
  function guide() {
    setGuideOpen(true)
  }
  const [dialog, setDialog] = useState<Dialog>()
  const [tool, setTool] = useState<Tool>('pen')
  const [palette, setPalette] = useState(presets)
  const ink = { ...defaults, ...palette[tool] }
  const [selection, select] = useState<string>()
  const selected = doc.layers.find((l) => l.id === selection)
  const [penOnly, setPenOnly] = useState(() => localStorage.getItem('penOnly') === '1')
  const [copyMode, setCopyMode] = useState(false)
  const [tolerance, setTolerance] = useState(22)
  const [original, setOriginal] = useState(false)
  const [wide, setWide] = useState(false)
  const [panel, setPanel] = useState(() => innerWidth >= 760)
  const panelVisible = panel && !wide
  function togglePanel() {
    setPanel(true)
    setWide(panelVisible)
  }
  useEffect(() => {
    const mq = matchMedia('(min-width:760px)')
    const listener = () => setPanel(mq.matches)
    mq.addEventListener('change', listener)
    return () => mq.removeEventListener('change', listener)
  }, [])
  const [busy, setBusy] = useState(false)
  const [text, setText] = useState('')
  const [target, setTarget] = useState<{ point: Pt; old?: Layer }>({ point: [0, 0, 0.5] })
  const file = useRef<HTMLInputElement>(null)
  const adding = useRef(false)
  const [saved, setSaved] = useState(true)
  const dirty = useRef(!initial.doc.sample || initial.doc.pristine !== true)
  const lastPatch = useRef({ key: '', time: 0 })
  useEffect(() => {
    localStorage.setItem('device', device)
  }, [device])
  useEffect(() => {
    if (!dirty.current) return
    setSaved(false)
    const timer = setTimeout(() => {
      save(doc)
        .then(() => setSaved(true))
        .catch(() => notify('자동 저장에 실패했습니다. PNG로 저장하세요.'))
    }, 250)
    return () => clearTimeout(timer)
  }, [doc])
  useEffect(() => {
    const handler = () => {
      if (document.visibilityState === 'hidden' && dirty.current) void save(doc).catch(() => {})
    }
    document.addEventListener('visibilitychange', handler)
    return () => document.removeEventListener('visibilitychange', handler)
  }, [doc])
  function commit(next: Doc, id?: string, frame = device, merge = false) {
    dirty.current = true
    setHistory((prev) => ({
      back: merge ? prev.back : [...prev.back, prev.current].slice(-70),
      current: { doc: { ...next, pristine: false }, device: frame },
      forward: [],
    }))
    select(id)
    setOriginal(false)
  }
  function moveHistory(redo: boolean) {
    const dest = redo ? forward : back
    if (!dest.length) return
    dirty.current = true
    setHistory({
      back: redo ? [...back, current] : back.slice(0, -1),
      current: dest.at(-1)!,
      forward: redo ? dest.slice(0, -1) : [...forward, current],
    })
    select(undefined)
    setOriginal(false)
  }
  function close() {
    setDialog(undefined)
  }
  function change(i: Partial<Ink>) {
    setPalette((prev) => ({ ...prev, [tool]: { ...prev[tool], ...i } }))
  }
  function patch(change: Partial<Layer>, l = selected) {
    if (!l) return
    const key = l.id + Object.keys(change).join()
    const time = performance.now()
    const merge =
      key === lastPatch.current.key &&
      time - lastPatch.current.time < 420 &&
      ('opacity' in change || 'color' in change) &&
      !forward.length
    lastPatch.current = { key, time }
    commit(
      { ...doc, layers: doc.layers.map((v) => (v.id === l.id ? { ...l, ...change } : v)) },
      l.id,
      device,
      merge,
    )
  }
  function move(n: number) {
    if (!selected || selected.locked) return
    const layers = [...doc.layers],
      i = layers.indexOf(selected)
    layers.splice(i, 1)
    layers.splice(i + n, 0, selected)
    commit({ ...doc, layers }, selected.id)
  }
  function duplicate() {
    if (!selected) return
    const l = {
      ...selected,
      id: uid(),
      x: selected.x + 24,
      y: selected.y + 24,
      locked: false,
      hidden: false,
      name: selected.name + ' 복사',
    }
    commit({ ...doc, layers: [...doc.layers, l] }, l.id)
    setTool('select')
  }
  function remove() {
    if (selected && !selected.locked)
      commit({ ...doc, layers: doc.layers.filter((l) => l.id !== selected.id) })
  }
  function openFile(add: boolean) {
    adding.current = add
    close()
    file.current?.click()
  }
  function choose(t: Tool) {
    if (t === 'image') return openFile(true)
    setOriginal(false)
    setTool(t)
    if (t === 'region' && !panelVisible) notify('옮길 부분을 드래그해 선택한 뒤 끌어 놓으세요.')
  }
  async function capture(blob: Blob, name: string, d?: Device) {
    const base = await loadFile(blob)
    const ratio = base.width / base.height
    const frame =
      d ??
      (ratio < 0.61
        ? 'phone'
        : ratio < 0.87
          ? 'tablet'
          : ratio > 1.4 && ratio < 1.75
            ? 'desktop'
            : 'original')
    commit({ base, name, layers: [] }, undefined, frame)
    choose('pen')
  }
  async function importPicture(f: File, add: boolean) {
    try {
      if (!add) return await capture(f, f.name)
      const asset = await loadFile(f)
      const k = Math.min(1, (doc.base.width * 0.7) / asset.width, (doc.base.height * 0.7) / asset.height)
      const w = asset.width * k,
        h = asset.height * k
      const l = {
        ...layer('image', { w, h, x: (doc.base.width - w) / 2, y: (doc.base.height - h) / 2 }),
        asset,
        name: f.name,
      }
      commit({ ...doc, layers: [...doc.layers, l] }, l.id)
      choose('select')
    } catch {
      notify('이미지를 읽을 수 없습니다. PNG 또는 JPEG 파일을 선택하세요.')
    }
  }
  async function onDevice(d: Device) {
    if (d === device) return
    if (doc.pristine && !warn) {
      const fresh = await example(d)
      setHistory({ back: [], forward: [], current: { doc: fresh, device: d } })
    } else setHistory((h) => ({ ...h, current: { ...h.current, device: d } }))
  }
  function addText(point: Pt, old?: Layer) {
    setTarget({ point, old })
    setText(old?.text || '')
    setDialog('text')
  }
  function confirmText() {
    if (!text.trim()) return
    const {
      point: [x, y],
      old,
    } = target
    const style = old
      ? { size: old.size, opacity: old.opacity, pressure: old.pressure, fill: old.fill, color: old.color }
      : { ...defaults, ...palette.text }
    const l = label(text.trim(), x, y, style)
    if (old)
      patch(
        {
          ...l,
          id: old.id,
          angle: old.angle,
          w: (l.w * old.w) / old.originalW,
          h: (l.h * old.h) / old.originalH,
        },
        old,
      )
    else commit({ ...doc, layers: [...doc.layers, l] }, l.id)
    choose('select')
    close()
  }
  async function send(download = false) {
    if (!download && (!link.session.token || (link.host && !link.session.enabled))) {
      setDialog('connect')
      return
    }
    setBusy(true)
    try {
      const png = await exportPng(doc)
      if (download) {
        const url = URL.createObjectURL(png)
        const a = document.createElement('a')
        a.href = url
        a.download = doc.name.replace(/\.[^.]+$/, '') + '-수정안.png'
        a.click()
        window.setTimeout(() => URL.revokeObjectURL(url), 30000)
      } else notify((await link.attach(png)).message)
    } catch (e) {
      notify(reason(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (displayOpen || guideOpen || dialog || link.live || e.target instanceof HTMLInputElement) return
      const key = e.key.toLowerCase()
      if (e.metaKey || e.ctrlKey) {
        if (!['z', 'y', 'd', 's', 'o'].includes(key)) return
        e.preventDefault()
        if (key === 'z' || key === 'y') moveHistory(e.shiftKey || key === 'y')
        if (key === 'd') duplicate()
        if (key === 's' && !original) void send(true)
        if (key === 'o') openFile(false)
      } else if (key === 'escape') {
        select(undefined)
        setWide(false)
        setOriginal(false)
      } else if (key === 'backspace' || key === 'delete') {
        e.preventDefault()
        remove()
      } else if (key === 'f' && !e.repeat) {
        e.preventDefault()
        togglePanel()
      } else {
        const shortcuts: Record<string, Tool> = {
          p: 'pen',
          v: 'select',
          r: 'rect',
          h: 'hand',
          t: 'text',
          a: 'arrow',
          e: 'eraser',
          i: 'picker',
          m: 'region',
          b: 'bucket',
        }
        if (shortcuts[key]) choose(shortcuts[key])
      }
    }
    function paste(e: ClipboardEvent) {
      const f = e.clipboardData?.files[0]
      if (!displayOpen && !guideOpen && !dialog && !link.live && f?.type.startsWith('image/')) {
        e.preventDefault()
        void importPicture(f, false)
      }
    }
    window.addEventListener('keydown', keydown)
    window.addEventListener('paste', paste)
    return () => {
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('paste', paste)
    }
  })
  return (
    <div
      className={'app ' + (wide ? 'wide ' : '') + (panel ? 'show-panel ' : '')}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        const f = e.dataTransfer.files[0]
        if (f?.type.startsWith('image/')) void importPicture(f, false)
      }}
    >
      <input
        hidden
        ref={file}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/avif"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) void importPicture(f, adding.current)
          e.target.value = ''
        }}
      />
      <header className="top" inert={link.live} aria-hidden={link.live || undefined}>
        <button className="brand" aria-label="파일 메뉴" onClick={() => setDialog('file')}>
          <img src="/icon.svg" alt="" />
          <span>TabletControl</span>
        </button>
        <b />
        <button className="filename" aria-label="화면 가져오기" onClick={() => setDialog('file')}>
          <span>{doc.name}</span>
          {doc.sample && <small>예시</small>}
          <ChevronDown size={16} />
        </button>
        <div className="history">
          <Button label="실행 취소" icon={Undo2} disabled={!back.length} onClick={() => moveHistory(false)} />
          <Button
            label="다시 실행"
            icon={Redo2}
            disabled={!forward.length}
            onClick={() => moveHistory(true)}
          />
        </div>
        <div className="spacer" />
        <Button
          label="펜 전용 모드"
          icon={PenLine}
          active={penOnly}
          className="stylus"
          onClick={() => {
            setPenOnly(!penOnly)
            localStorage.setItem('penOnly', penOnly ? '0' : '1')
            notify(
              penOnly ? '손가락으로도 그릴 수 있습니다.' : '펜으로만 그립니다. 손가락으로 화면을 이동하세요.',
            )
          }}
        >
          <span>펜 전용</span>
        </Button>
        <Button label="연결 가이드" className="guide-button" icon={BookOpen} onClick={guide}>
          <span>연결 가이드</span>
        </Button>
        {link.host ? (
          <Button
            label="화면 설정"
            icon={Monitor}
            onClick={displaySettings}
            className={'output-settings ' + (link.session.output ? 'output-on' : '')}
            title={link.session.output ? '화면 설정 · ' + link.session.output.name : '화면 설정'}
          >
            <span>화면 설정</span>
          </Button>
        ) : (
          <ProjectionButton projection={link.projection} />
        )}
        {link.session.enabled &&
          (link.lastControl || link.session.control ? (
            <Button
              label="다시 조작"
              className="resume"
              icon={MousePointer2}
              onClick={() => link.setLive(true)}
            >
              <span>다시 조작</span>
            </Button>
          ) : (
            <Button label="공유 화면" icon={Camera} onClick={() => link.setLive(true)} />
          ))}
        <Button
          label="기기 연결"
          icon={link.session.enabled ? Wifi : MonitorSmartphone}
          className={link.session.enabled ? 'connected' : ''}
          onClick={() => setDialog('connect')}
        >
          <span>
            {link.session.control
              ? '조작 관리'
              : link.sharing
                ? '공유 중'
                : link.session.enabled
                  ? link.host
                    ? '연결 관리'
                    : 'Mac 연결됨'
                  : link.host
                    ? '태블릿 연결'
                    : 'Mac 연결'}
          </span>
        </Button>
        <b />
        <Button label="PNG 저장" icon={Download} disabled={busy || original} onClick={() => send(true)} />
        <Button
          label={link.attachLabel}
          icon={link.copyOnly ? Copy : Paperclip}
          className="primary attach"
          disabled={busy || original}
          onClick={() => send()}
        >
          <span>{busy ? '처리 중' : link.attachLabel}</span>
        </Button>
        <Button
          label="속성 패널"
          icon={PanelRight}
          active={panelVisible}
          onClick={() => {
            setPanel(wide || !panel)
            setWide(false)
          }}
        />
      </header>
      <div className="body" inert={link.live} aria-hidden={link.live || undefined}>
        <Toolbar {...{ tool, choose }} />
        <Board
          onPaint={link.projection.paint}
          {...{
            doc,
            commit,
            tool,
            choose,
            device,
            onDevice,
            ink,
            penOnly,
            copyMode,
            tolerance,
            selected,
            select,
            addText,
            original,
            setOriginal,
            panelVisible,
            togglePanel,
          }}
          pick={(color) => {
            setPalette((p) => ({ ...p, pen: { ...p.pen, color } }))
            choose('pen')
            notify(color.toUpperCase() + ' 색상을 펜에 적용했습니다.')
          }}
        />
        {panelVisible && (
          <Inspector
            {...{
              tool,
              ink,
              change,
              doc,
              selected,
              patch,
              move,
              duplicate,
              remove,
              copyMode,
              setCopyMode,
              tolerance,
              setTolerance,
            }}
            select={(l) => {
              select(l.id)
              choose('select')
            }}
            add={() => openFile(true)}
            edit={() => {
              if (selected) addText([selected.x, selected.y, 0.5], selected)
            }}
          />
        )}
      </div>
      {message && (
        <button role="status" className="toast" onClick={() => setMessage('')}>
          {message}
        </button>
      )}
      {dialog === 'connect' && <Connection {...{ link, close, capture, device, guide, displaySettings }} />}
      {link.live && <Live {...{ link, capture, guide }} />}
      {displayOpen && link.host && (
        <DisplaySettings
          token={link.session.token}
          host={link.host}
          enabled={link.session.enabled}
          output={link.session.output}
          onChange={link.setOutput}
          close={() => setDisplayOpen(false)}
          connect={() => {
            setDisplayOpen(false)
            setDialog('connect')
          }}
        />
      )}
      {guideOpen && (
        <Guide
          close={() => setGuideOpen(false)}
          connect={() => {
            setGuideOpen(false)
            link.setLive(false)
            setDialog('connect')
          }}
          guestPort={
            link.session.guestPort || (location.protocol === 'http:' && Number(location.port)) || 4174
          }
        />
      )}
      {dialog === 'file' && (
        <Modal title="화면 가져오기" close={close}>
          <div className="file-menu">
            <Button label="Mac 화면 연결" icon={MonitorSmartphone} onClick={() => setDialog('connect')}>
              Mac 화면 연결
            </Button>
            <Button label="이미지 열기" icon={FileImage} onClick={() => openFile(false)}>
              이미지 열기
            </Button>
            <Button label="이미지 겹치기" icon={ImagePlus} onClick={() => openFile(true)}>
              이미지 겹치기
            </Button>
            <Button
              label="빈 화면 만들기"
              icon={FilePlus2}
              onClick={() => {
                const c = surface(doc.base.width, doc.base.height),
                  ctx = c.getContext('2d')!
                ctx.fillStyle = '#fff'
                ctx.fillRect(0, 0, c.width, c.height)
                commit({ base: picture(c), name: '새 디자인', layers: [] })
                choose('pen')
                close()
              }}
            >
              빈 화면 만들기
            </Button>
            <Button
              label="모든 표시 지우기"
              icon={Trash2}
              disabled={!doc.layers.length}
              onClick={() => setDialog('clear')}
            >
              모든 표시 지우기
            </Button>
            <Button label="연결 가이드" icon={BookOpen} onClick={guide}>
              연결 가이드
            </Button>
            {link.host && (
              <Button label="화면 설정" icon={Monitor} onClick={displaySettings}>
                화면 설정
              </Button>
            )}
            <Button label="사용 방법" icon={Lightbulb} onClick={() => setDialog('help')}>
              사용 방법
            </Button>
          </div>
          <p>
            {saved ? '이 브라우저에 마지막 작업 하나가 자동 저장됩니다.' : '저장 중입니다.'} 새 화면을 열기
            전에 필요한 수정안은 PNG로 저장하세요.
          </p>
        </Modal>
      )}
      {dialog === 'clear' && (
        <Modal title="모든 표시를 지울까요?" close={close}>
          <p>원본 화면만 남깁니다. 실행 취소로 되돌릴 수 있습니다.</p>
          <Button
            label="모두 지우기"
            icon={Trash2}
            className="primary"
            onClick={() => {
              commit({ ...doc, layers: [] })
              close()
            }}
          >
            모두 지우기
          </Button>
        </Modal>
      )}
      {dialog === 'help' && (
        <Modal title="사용 방법" close={close}>
          <p>
            ① Mac에서 웹 또는 앱 조작을 시작하세요. 태블릿에서 직접 조작하다가 펜 버튼으로 화면을 고정하고,
            다시 조작을 눌러 돌아갑니다.
          </p>
          <p>
            ② ‘영역 옮기기’로 버튼을 감싼 뒤 드래그하세요. 빈자리는 왼쪽 위 픽셀 색으로 채웁니다. 펜과 도형은
            각각 레이어에 추가됩니다.
          </p>
          <p>
            ③ 펜 전용 모드에서는 손가락으로 화면을 움직입니다. 두 손가락으로 확대하고 원본 비교로 변경 전후를
            확인하세요.
          </p>
          <p>
            ④ Mac에서 이미지를 받을 앱의 입력창을 클릭한 뒤 태블릿에서 첨부하세요. 클립보드의 내용이 이미지로
            바뀝니다. 메시지는 직접 전송하세요.
          </p>
          <p>
            단축키는 F 패널 접기·펼치기, V 선택, M 영역 옮기기, P 펜, E 지우개, T 텍스트, ⌘Z 실행 취소, ⌘D
            복제, ⌘S PNG 저장입니다.
          </p>
        </Modal>
      )}
      {dialog === 'text' && (
        <Modal title={target.old ? '텍스트 수정' : '텍스트 추가'} close={close}>
          <textarea
            aria-label="텍스트 내용"
            autoFocus
            value={text}
            maxLength={500}
            placeholder="화면에 표시할 문구"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') confirmText()
            }}
          />
          <Button
            label="텍스트 적용"
            className="primary full"
            icon={Check}
            disabled={!text.trim()}
            onClick={confirmText}
          >
            적용
          </Button>
        </Modal>
      )}
    </div>
  )
}
