import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as PE } from 'react'
import {
  Globe,
  Smartphone,
  Tablet,
  Monitor,
  Scan,
  Minus,
  Plus,
  ScanLine,
  Columns2,
  RotateCw,
  Maximize2,
  SquareStack,
} from 'lucide-react'
import { type Device, devices } from './example'
import { Button } from './controls'
import {
  clamp,
  hit,
  pixel,
  render,
  box,
  stroke,
  layer,
  extract,
  flood,
  type Doc,
  type LayerStack,
  type Tool,
  type Ink,
  type Pt,
  type Layer,
  type Rect,
} from './model'

const frames = { web: Globe, phone: Smartphone, tablet: Tablet, desktop: Monitor, original: Scan }
type Props = {
  onPaint: (node: HTMLCanvasElement) => void
  groups: LayerStack
  actions: React.ReactNode
  doc: Doc
  commit: (doc: Doc, selection?: string) => void
  tool: Tool
  choose: (tool: Tool) => void
  device: Device
  onDevice: (d: Device) => void
  ink: Ink
  penOnly: boolean
  copyMode: boolean
  tolerance: number
  selected?: Layer
  select: (id?: string) => void
  pick: (color: string) => void
  addText: (p: Pt) => void
  original: boolean
  setOriginal: (b: boolean) => void
  togglePanel: () => void
  panelVisible: boolean
}
type Gesture = {
  id: number
  mode: Tool | 'rotate' | 'scale' | 'drag'
  start: Pt
  origin: Pt
  points: Pt[]
  item?: Layer
  initial: View
}
type View = { x: number; y: number; z: number }
const reset = { x: 0, y: 0, z: 1 }
const distance = (p: Pt, q: Pt) => Math.hypot(p[0] - q[0], p[1] - q[1])
const midpoint = (p: Pt, q: Pt): Pt => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, 0.5]
export function DeviceBar({ device, onDevice }: { device: Device; onDevice: (d: Device) => void }) {
  return (
    <div className="devices" role="group" aria-label="기기 모양">
      {(Object.keys(frames) as Device[]).map((d) => (
        <Button
          key={d}
          icon={frames[d]}
          label={devices[d].title}
          active={device === d}
          onClick={() => onDevice(d)}
        >
          {d === device ? <span>{d === 'original' ? '원본' : devices[d].title}</span> : null}
        </Button>
      ))}
    </div>
  )
}
export function Board({
  onPaint,
  groups,
  actions,
  doc,
  commit,
  tool,
  choose,
  ink,
  penOnly,
  copyMode,
  tolerance,
  device,
  onDevice,
  selected,
  select,
  pick,
  addText,
  original,
  setOriginal,
  togglePanel,
  panelVisible,
}: Props) {
  const panelLabel = panelVisible ? '패널 접기' : '패널 펼치기'
  const canvas = useRef<HTMLCanvasElement>(null),
    stage = useRef<HTMLDivElement>(null)
  const [view, setView] = useState(reset)
  const [bounds, setBounds] = useState({ width: 1, height: 1 })
  const [marquee, setMarquee] = useState<Rect>()
  const [preview, setPreview] = useState<Layer>()
  const draft = useRef<Layer | undefined>(undefined)
  const gesture = useRef<Gesture | undefined>(undefined)
  const touches = useRef(new Map<number, Pt>())
  const pinch = useRef<{ center: Pt; len: number; initial: View } | undefined>(undefined)
  const [space, setSpace] = useState(false)
  const base = doc.base
  const { width, height } = base
  const phone = device === 'phone' || device === 'tablet'
  const chrome = device === 'web' || device === 'desktop'
  const natural = devices[device]
  const aspect = device === 'original' ? width / height : natural.width / natural.height
  const availableH = Math.max(20, bounds.height - (chrome ? 54 : 38))
  const availableW = Math.max(20, bounds.width - (bounds.width > 850 ? 88 : 32))
  const frameW = Math.min(availableW, availableH * aspect) * view.z,
    frameH = frameW / aspect
  const zoom = Math.min(frameW / width, frameH / height)
  const active = preview ?? selected
  const selectedVisible = active && !active.hidden && !active.locked && tool === 'select' && !original
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setBounds(entry.contentRect))
    observer.observe(stage.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.code === 'Space' && e.target === document.body) {
        e.preventDefault()
        setSpace(e.type === 'keydown')
      }
    }
    function blur() {
      setSpace(false)
    }
    window.addEventListener('keyup', key)
    window.addEventListener('keydown', key)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keyup', key)
      window.removeEventListener('keydown', key)
      window.removeEventListener('blur', blur)
    }
  }, [])
  function cancel() {
    gesture.current = undefined
    draft.current = undefined
    setMarquee(undefined)
    setPreview(undefined)
  }
  useLayoutEffect(() => {
    setView(reset)
    cancel()
  }, [base, device])
  useLayoutEffect(() => {
    cancel()
  }, [tool, doc, original])
  useLayoutEffect(() => {
    const layers = preview
      ? doc.layers.some((l) => l.id === preview.id)
        ? doc.layers.map((l) => (l.id === preview.id ? preview : l))
        : [...doc.layers, preview]
      : doc.layers
    render(canvas.current!, { ...doc, layers }, original, groups)
    onPaint(canvas.current!)
  }, [doc, preview, original, onPaint, groups])
  function local(x: number, y: number, pressure: number): Pt {
    const r = canvas.current!.getBoundingClientRect()
    return [(x - r.left) / zoom, (y - r.top) / zoom, pressure]
  }
  function stagePoint(e: { clientX: number; clientY: number }): Pt {
    const r = stage.current!.getBoundingClientRect()
    return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2, 0.5]
  }
  function magnify(ratio: number, p: Pt = [0, 0, 0.5], initial = view, q = p) {
    const z = clamp(initial.z * ratio, 0.2, 8)
    setView({
      x: q[0] - ((p[0] - initial.x) * z) / initial.z,
      y: q[1] - ((p[1] - initial.y) * z) / initial.z,
      z,
    })
  }
  function begin(e: PE) {
    if (e.button !== 0 && e.button !== 1 && e.button !== 5) return
    const stageEl = stage.current!
    const origin = stagePoint(e)
    if (e.pointerType === 'touch') {
      if (gesture.current && touches.current.size === 0) return
      touches.current.set(e.pointerId, origin)
      stageEl.setPointerCapture(e.pointerId)
      if (touches.current.size > 1) {
        cancel()
        const [p, q] = touches.current.values()
        pinch.current = { len: distance(p, q) || 1, center: midpoint(p, q), initial: view }
        return
      }
    } else if (e.pointerType === 'pen') {
      touches.current.clear()
      pinch.current = undefined
      cancel()
    }
    stageEl.setPointerCapture(e.pointerId)
    const start = local(e.clientX, e.clientY, e.pointerType === 'pen' ? e.pressure : 0.5)
    const [x, y] = start
    let mode: Gesture['mode'] =
      space || original || e.button === 1 || (penOnly && e.pointerType === 'touch')
        ? 'hand'
        : e.button === 5
          ? 'eraser'
          : tool
    let item: Layer | undefined
    if (mode === 'select') {
      const handle = (e.target as Element).closest<HTMLElement>('[data-handle]')?.dataset.handle
      item = handle ? selected : [...doc.layers].reverse().find((l) => hit(l, start))
      select(item?.id)
      if (!item) return
      mode = handle === 'rotate' ? 'rotate' : handle === 'scale' ? 'scale' : 'drag'
    } else if (mode !== 'hand' && (x < 0 || y < 0 || x >= width || y >= height)) return
    if (mode === 'picker') return pick(pixel(canvas.current!, x, y))
    if (mode === 'text') return addText(start)
    if (mode === 'bucket') {
      const fill = flood(canvas.current!, start, ink, tolerance)
      if (fill) commit({ ...doc, layers: [...doc.layers, fill] }, fill.id)
      return
    }
    gesture.current = { mode, id: e.pointerId, start, origin, points: [start], initial: view, item }
    if (['pen', 'marker', 'eraser'].includes(mode)) update(e)
  }
  function update(e: PE) {
    if (e.pointerType === 'touch' && touches.current.has(e.pointerId)) {
      touches.current.set(e.pointerId, stagePoint(e))
      if (pinch.current) {
        const [p, q] = touches.current.values()
        const { center, len, initial } = pinch.current
        if (p && q) magnify(distance(p, q) / len, center, initial, midpoint(p, q))
        return
      }
    }
    const g = gesture.current
    if (!g || g.id !== e.pointerId) return
    const { mode, start, origin, initial, item, points } = g
    const screen = stagePoint(e)
    const end = local(e.clientX, e.clientY, e.pressure || 0.5)
    let next: Layer
    if (mode === 'hand') {
      setView({ ...initial, x: initial.x + screen[0] - origin[0], y: initial.y + screen[1] - origin[1] })
      return
    }
    if (item) {
      const center: Pt = [item.x + item.w / 2, item.y + item.h / 2, 0.5]
      if (mode === 'rotate') {
        const a = (p: Pt) => Math.atan2(p[1] - center[1], p[0] - center[0])
        next = { ...item, angle: item.angle + a(end) - a(start) }
      } else if (mode === 'scale') {
        const factor = clamp(distance(end, center) / (distance(start, center) || 1), 0.05, 25)
        const w = Math.max(2, item.w * factor),
          h = Math.max(2, item.h * factor)
        next = { ...item, w, h, x: center[0] - w / 2, y: center[1] - h / 2 }
      } else next = { ...item, x: item.x + end[0] - start[0], y: item.y + end[1] - start[1] }
    } else if (mode === 'region' || mode === 'mosaic') {
      setMarquee(box(start, end))
      return
    } else if (mode === 'ellipse' || mode === 'rect') {
      const r = box(start, end)
      if (!r.w || !r.h) return
      next = layer(mode, r, ink)
    } else if (mode === 'arrow' || mode === 'line') next = stroke(mode, [start, end], ink)
    else if (mode === 'pen' || mode === 'marker' || mode === 'eraser') {
      const samples = e.nativeEvent.getCoalescedEvents?.()
      for (const p of samples?.length ? samples : [e.nativeEvent]) {
        const pt = local(p.clientX, p.clientY, p.pointerType === 'pen' ? p.pressure || 0.12 : 0.5)
        if (distance(points[points.length - 1], pt) > 0.3) points.push(pt)
      }
      next = stroke(mode, points, mode === 'eraser' ? { ...ink, opacity: 1 } : ink)
    } else return
    draft.current = next
    setPreview(next)
  }
  function finish(e: PE) {
    touches.current.delete(e.pointerId)
    if (touches.current.size < 2) pinch.current = undefined
    const g = gesture.current
    if (!g || g.id !== e.pointerId) return
    if (e.type === 'pointerup') {
      const end = local(e.clientX, e.clientY, 0.5)
      if (g.mode === 'region' || g.mode === 'mosaic') {
        const r = box(g.start, end)
        if (r.w > 3 && r.h > 3) {
          const parts = extract(
            canvas.current!,
            r,
            g.mode === 'mosaic' ? 'mosaic' : copyMode ? 'copy' : 'move',
          )
          commit({ ...doc, layers: [...doc.layers, ...parts] }, parts.at(-1)?.id)
          choose('select')
        }
      } else if (g.mode !== 'hand') {
        if (!g.item || distance(end, g.start) > 0.5) update(e)
        const l = draft.current
        if (l)
          commit(
            {
              ...doc,
              layers: g.item ? doc.layers.map((old) => (old.id === l.id ? l : old)) : [...doc.layers, l],
            },
            l.id,
          )
      }
    }
    cancel()
  }
  const style = (r: Rect) => ({ width: r.w * zoom, height: r.h * zoom, left: r.x * zoom, top: r.y * zoom })
  return (
    <main className="workspace">
      <div className="viewbar">
        <DeviceBar {...{ device, onDevice }} />
        {actions}
      </div>
      <div
        ref={stage}
        className={'stage ' + (space || tool === 'hand' ? 'pan' : tool === 'select' ? 'move' : '')}
        onPointerDown={begin}
        onPointerMove={update}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
        onContextMenu={(e) => e.preventDefault()}
        onWheel={(e) => magnify(Math.exp(-e.deltaY * 0.0015), stagePoint(e))}
      >
        <div
          className={'device ' + device}
          style={{ width: frameW, height: frameH, transform: 'translate(' + view.x + 'px,' + view.y + 'px)' }}
        >
          {chrome && (
            <div className="titlebar">
              <i />
              <i />
              <i />
              <span>{device === 'web' ? (doc.sample ? 'altura.example' : doc.name) : doc.name}</span>
            </div>
          )}
          <div className={'viewport ' + (phone ? 'rounded' : '')}>
            <div className="art" style={{ width: width * zoom, height: height * zoom }}>
              <canvas aria-label="디자인 편집 화면" ref={canvas} />
              {marquee && <div className="marquee" style={style(marquee)} />}
              {selectedVisible && (
                <div
                  className="selection"
                  style={{ ...style(active), transform: 'rotate(' + active.angle + 'rad)' }}
                  data-handle="drag"
                >
                  <i />
                  <i />
                  <i />
                  <span className="rotate" data-handle="rotate">
                    <RotateCw size={15} />
                  </span>
                  <span className="scale" data-handle="scale">
                    <Maximize2 size={14} />
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      <div className="viewfooter">
        <Button label="원본 비교" icon={Columns2} active={original} onClick={() => setOriginal(!original)}>
          <span>{original ? '수정본 보기' : '원본 비교'}</span>
        </Button>
        <div className="zoom">
          <Button label="축소" icon={Minus} onClick={() => magnify(1 / 1.2)} />
          <button className="number" title="확대 초기화" onClick={() => setView(reset)}>
            {Math.round(view.z * 100)}%
          </button>
          <Button label="확대" icon={Plus} onClick={() => magnify(1.2)} />
          <b />
          <Button label="화면에 맞추기" icon={ScanLine} onClick={() => setView(reset)} />
        </div>
        <Button icon={SquareStack} label={panelLabel} active={!panelVisible} onClick={togglePanel}>
          <span>{panelLabel}</span>
        </Button>
      </div>
    </main>
  )
}
