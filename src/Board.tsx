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
  Copy,
  ClipboardPaste,
  Trash2,
  X,
} from 'lucide-react'
import { type Device, devices } from './example'
import type { Live } from './Live'
import { Button } from './controls'
import { activeId, addMark, replaceItem, resizeFromHandle, separateLayer, transformLayer } from './layers'
import { constrain, measure, pixelPoint, type Axis } from './ruler'
import {
  clamp,
  eraseLayers,
  pickLayer,
  pixel,
  render,
  ruler,
  box,
  stroke,
  layer,
  extract,
  flood,
  type Doc,
  type LayerStack,
  type Tool,
  type Ink,
  type EraserMode,
  type Pt,
  type Layer,
  type Rect,
} from './model'

const frames = { web: Globe, phone: Smartphone, tablet: Tablet, desktop: Monitor, original: Scan }
type Props = {
  canvas: React.RefObject<HTMLCanvasElement | null>
  copySelection: () => void
  pasteSelection?: (point?: Pt) => void
  live?: Live
  switching?: boolean
  crop?: { area?: Rect; select: (area?: Rect) => void }
  region: { area?: Rect; select: (area?: Rect) => void; remove: () => void; disabled: boolean }
  removeSelected: () => void
  onPaint: (node: HTMLCanvasElement) => void
  onPreview: (layer?: Layer) => void
  remotePreview?: Layer
  groups: LayerStack
  actions: React.ReactNode
  doc: Doc
  commit: (doc: Doc, selection?: string) => void
  tool: Tool
  choose: (tool: Tool) => void
  device: Device
  onDevice: (d: Device) => void
  ink: Ink
  eraserInk: Ink
  eraserMode: EraserMode
  setPenErasing: (active: boolean) => void
  penOnly: boolean
  copyMode: boolean
  tolerance: number
  selected?: Layer
  selectedObject?: Layer
  showResizeHandles: boolean
  select: (id: string, markId?: string) => void
  clearSelection: () => void
  axis: Axis
  onMeasure: (l?: Layer) => void
  canDraw: () => boolean
  pick: (color: string) => void
  addText: (p: Pt) => void
  original: boolean
  setOriginal: (b: boolean) => void
  togglePanel: () => void
  panelVisible: boolean
}
type Gesture = {
  id: number
  mode: Tool | 'rotate' | 'scale' | 'drag' | 'crop' | 'moveRegion'
  start: Pt
  origin: Pt
  points: Pt[]
  layers?: Layer[]
  item?: Layer
  grip?: string
  parent?: Layer
  background?: boolean
  targetId?: string
  initial: View
}
type View = { x: number; y: number; z: number }
const reset = { x: 0, y: 0, z: 1 }
const freehand = (mode: Gesture['mode']) => mode === 'pen' || mode === 'marker' || mode === 'eraser'
// The barrel button can be held in the air. Only the tip, eraser end or pressure indicates contact.
const penContact = (e: PE | PointerEvent) => !!(e.buttons & (1 | 32)) || e.pressure > 0
const eraserHeld = (e: PE | PointerEvent) => !!(e.buttons & (2 | 32))
const distance = (p: Pt, q: Pt) => Math.hypot(p[0] - q[0], p[1] - q[1])
const midpoint = (p: Pt, q: Pt): Pt => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, 0.5]

function ResizeHandles({ controls = false }: { controls?: boolean }) {
  return (
    <div className="resize-handles">
      {['nw', 'ne', 'sw', 'se'].map((corner) => (
        <i key={corner} data-handle="scale" data-corner={corner} />
      ))}
      {['n', 'e', 's', 'w'].map((edge) => (
        <i key={edge} data-handle="scale" data-edge={edge} />
      ))}
      {controls && (
        <>
          <span className="rotate" data-handle="rotate">
            <RotateCw size={15} />
          </span>
          <span className="scale" data-handle="scale">
            <Maximize2 size={14} />
          </span>
        </>
      )}
    </div>
  )
}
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
  canvas,
  copySelection,
  pasteSelection,
  live,
  switching,
  crop,
  region,
  removeSelected,
  onPaint,
  onPreview,
  remotePreview,
  groups,
  actions,
  doc,
  commit,
  tool,
  choose,
  ink,
  eraserInk,
  eraserMode,
  setPenErasing,
  penOnly,
  copyMode,
  tolerance,
  device: editorDevice,
  onDevice,
  selected,
  selectedObject,
  showResizeHandles,
  select,
  clearSelection,
  axis,
  onMeasure,
  canDraw,
  pick,
  addText,
  original,
  setOriginal,
  togglePanel,
  panelVisible,
}: Props) {
  const panelLabel = panelVisible ? '패널 접기' : '패널 펼치기'
  const stage = useRef<HTMLDivElement>(null)
  const [view, setView] = useState(reset)
  const [bounds, setBounds] = useState({ width: 1, height: 1 })
  const [anchor, setAnchor] = useState<Pt>()
  const [marquee, setMarquee] = useState<Rect>()
  const [preview, setPreview] = useState<Layer>()
  const [pendingLayers, setPendingLayers] = useState<Layer[]>()
  const draft = useRef<Layer | undefined>(undefined)
  const gesture = useRef<Gesture | undefined>(undefined)
  const hold = useRef<number | undefined>(undefined)
  const [pasteAt, setPasteAt] = useState<Pt>()
  const [sample, setSample] = useState<{ point: Pt; color: string }>()
  const nativeButton = useRef(false)
  const hovering = useRef<number | undefined>(undefined)
  const touches = useRef(new Map<number, Pt>())
  const pinch = useRef<{ center: Pt; len: number; initial: View } | undefined>(undefined)
  const [space, setSpace] = useState(false)
  const device = live?.frame ? live.device : editorDevice
  const { width, height } = live?.frame ?? doc.base
  const phone = device === 'phone' || device === 'tablet'
  const chrome = device === 'web' || device === 'desktop'
  // 제목 표시줄이 없으면 도구와 나란히 두고, 기기 선택 줄이 좁으면 아래로 옮긴다.
  const floatingNav = !chrome && live?.navigation
  const navRow = floatingNav && live?.onDevice && bounds.width < 560 ? 52 : 0
  const headerHeight = chrome ? 32 : navRow
  const natural = devices[device]
  const aspect = device === 'original' ? width / height : natural.width / natural.height
  // Fit leaves room for controls. The full workspace remains available when panning or zooming.
  const availableH = Math.max(20, bounds.height - (chrome ? 172 : 154 + navRow))
  const availableW = Math.max(20, bounds.width - (bounds.width > 850 ? 88 : 32))
  const frameW = Math.min(availableW, availableH * aspect) * view.z,
    frameH = frameW / aspect
  const zoom = Math.min(frameW / width, frameH / height)
  const selectedText = selectedObject !== selected ? selectedObject : undefined
  const active =
    preview && selected?.id === preview.id
      ? selectedText
        ? preview.items?.find((item) => item.id === selectedText.id)
        : preview
      : selectedObject
  const activeTool = crop ? 'crop' : tool
  const resizeOnly = showResizeHandles && activeTool !== 'select' && !crop && !marquee
  const selectedVisible =
    active &&
    active.items?.length !== 0 &&
    !active.hidden &&
    !active.locked &&
    (activeTool === 'select' || resizeOnly) &&
    !original
  useLayoutEffect(() => {
    // The side panels disappear during a crop. Fit the canvas before the first pointer event.
    setBounds(stage.current!.getBoundingClientRect())
    const observer = new ResizeObserver(([entry]) => setBounds(entry.contentRect))
    observer.observe(stage.current!)
    return () => observer.disconnect()
  }, [!!crop])
  useEffect(() => {
    if (live) {
      setSpace(false)
      return
    }
    function key(e: KeyboardEvent) {
      if (e.code === 'Space' && e.target === document.body) {
        e.preventDefault()
        setSpace(e.type === 'keydown')
      }
    }
    function blur() {
      setSpace(false)
      resetPointers()
    }
    window.addEventListener('keyup', key)
    window.addEventListener('keydown', key)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keyup', key)
      window.removeEventListener('keydown', key)
      window.removeEventListener('blur', blur)
    }
  }, [!!live])
  function stopHold() {
    window.clearTimeout(hold.current)
    hold.current = undefined
  }
  function cancel() {
    stopHold()
    setSample(undefined)
    nativeButton.current = false
    hovering.current = undefined
    setPenErasing(false)
    gesture.current = undefined
    draft.current = undefined
    setPendingLayers(undefined)
    setMarquee(undefined)
    setPreview(undefined)
  }
  function resetPointers() {
    cancel()
    setPasteAt(undefined)
    touches.current.clear()
    pinch.current = undefined
  }
  const previousDevice = useRef(device)
  useLayoutEffect(() => {
    if (live?.waiting) return
    if (previousDevice.current !== device) setView(reset)
    previousDevice.current = device
  }, [device, !!live?.waiting])
  useLayoutEffect(() => {
    resetPointers()
    setAnchor(undefined)
  }, [tool, penOnly, eraserMode, doc, original, !!live, device, !!crop])
  useEffect(() => {
    if (live || crop || original || switching || space || tool === 'ruler') return
    // Android WebView can omit the barrel button from hover pointer events.
    function penButton(event: Event) {
      nativeButton.current = (event as CustomEvent).detail === true
      if (!gesture.current) setPenErasing(nativeButton.current)
    }
    window.addEventListener('tabletcontrol:pen-button', penButton)
    return () => {
      window.removeEventListener('tabletcontrol:pen-button', penButton)
      nativeButton.current = false
      if (!gesture.current) setPenErasing(false)
    }
  }, [!!live, !!crop, original, switching, space, tool])
  useLayoutEffect(() => {
    setPasteAt(undefined)
    return stopHold
  }, [!!pasteSelection, view, bounds])
  useEffect(() => {
    if (!pasteAt) return
    function dismiss(e: PointerEvent) {
      if (!(e.target as Element).closest('.paste-menu')) setPasteAt(undefined)
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      e.preventDefault()
      setPasteAt(undefined)
    }
    document.addEventListener('pointerdown', dismiss, true)
    window.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      window.removeEventListener('keydown', escape, true)
    }
  }, [pasteAt])
  useEffect(() => {
    function cancelMeasurement(e: KeyboardEvent) {
      if ((!anchor && gesture.current?.mode !== 'ruler') || document.querySelector('dialog[open]')) return
      if (!['Escape', 'Backspace', 'Delete'].includes(e.key)) return
      e.preventDefault()
      resetPointers()
      setAnchor(undefined)
    }
    window.addEventListener('keydown', cancelMeasurement, true)
    return () => window.removeEventListener('keydown', cancelMeasurement, true)
  }, [anchor])
  useLayoutEffect(() => {
    onMeasure(preview?.kind === 'ruler' ? preview : undefined)
  }, [preview, onMeasure])
  useLayoutEffect(() => {
    onPreview(preview)
  }, [preview, onPreview])
  useLayoutEffect(() => {
    if (!canvas.current) return
    const drawing = preview ?? remotePreview
    const baseLayers = pendingLayers ?? doc.layers
    let layers = baseLayers
    if (drawing) {
      if (drawing.targetLayerId) layers = addMark(baseLayers, drawing, drawing.targetLayerId)
      else if (baseLayers.some((l) => l.id === drawing.id))
        layers = baseLayers.map((l) => (l.id === drawing.id ? drawing : l))
      else layers = addMark(baseLayers, drawing)
    }
    render(canvas.current!, { ...doc, layers }, original, groups)
    onPaint(canvas.current!)
  }, [doc, pendingLayers, preview, remotePreview, original, onPaint, groups, !!live])
  function local(x: number, y: number, pressure: number): Pt {
    const r = canvas.current!.getBoundingClientRect()
    return [(x - r.left) / zoom, (y - r.top) / zoom, pressure]
  }
  function cropBox(start: Pt, end: Pt) {
    const edge = ([x, y]: Pt): Pt => [clamp(Math.round(x), 0, width), clamp(Math.round(y), 0, height), 0.5]
    return box(edge(start), edge(end))
  }
  function stagePoint(e: { clientX: number; clientY: number }): Pt {
    const r = stage.current!.getBoundingClientRect()
    return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2 - headerHeight / 2, 0.5]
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
    const pen = !live && !crop && tool !== 'ruler' && e.pointerType === 'pen'
    const fromHover = hovering.current === e.pointerId && e.button !== 2
    const erasing =
      pen && (e.button === 2 || e.button === 5 || eraserHeld(e) || fromHover || nativeButton.current)
    if (e.button !== 0 && e.button !== 1 && !erasing) return
    if (switching || (e.target as Element).closest('button, .region-actions, .viewbar, .waiting, input'))
      return
    if (live && e.button !== 1 && (e.target as Element).closest('.screen')) return
    if (pen) {
      hovering.current = undefined
      if (erasing && e.button !== 5 && !penContact(e)) {
        hovering.current = e.pointerId
        setPenErasing(!original && !space)
        return
      }
    }
    const stageEl = stage.current!
    const origin = stagePoint(e)
    if (e.pointerType === 'touch') {
      // A new primary touch starts a fresh sequence even if Android dropped the previous up.
      if (e.isPrimary && touches.current.size) resetPointers()
      if (gesture.current && touches.current.size === 0) return
      touches.current.set(e.pointerId, origin)
      if (touches.current.size > 1) {
        stageEl.setPointerCapture(e.pointerId)
        cancel()
        const [p, q] = touches.current.values()
        pinch.current = { len: distance(p, q) || 1, center: midpoint(p, q), initial: view }
        return
      }
    } else if (e.pointerType === 'pen') resetPointers()
    stageEl.setPointerCapture(e.pointerId)
    if (live) {
      gesture.current = { mode: 'hand', id: e.pointerId, start: origin, origin, points: [], initial: view }
      return
    }
    const start = local(e.clientX, e.clientY, e.pointerType === 'pen' ? e.pressure : 0.5)
    const [x, y] = start
    const pan =
      space || original || e.button === 1 || (penOnly && e.pointerType === 'touch' && activeTool !== 'picker')
    let mode: Gesture['mode'] = pan ? 'hand' : erasing ? 'eraser' : activeTool
    let item: Layer | undefined
    const grip = (e.target as Element).closest<HTMLElement>('[data-handle]')
    const direction = grip?.dataset.corner ?? grip?.dataset.edge
    let parent: Layer | undefined
    let background = false
    const contact = { id: e.pointerId, origin, points: [], initial: view }
    if (mode === 'crop') {
      crop?.select()
    } else if (resizeOnly && direction && !pan && !erasing) {
      gesture.current = { ...contact, mode: 'scale', item: selected, start, grip: direction }
      return
    } else if (mode === 'region' && region.area && (e.target as Element).closest('.marquee')) {
      gesture.current = { ...contact, mode: 'moveRegion', start, grip: direction }
      return
    } else if (mode === 'select') {
      const handle = grip?.dataset.handle
      const inside = x >= 0 && y >= 0 && x <= width && y <= height
      const onCanvas = !handle || handle === 'drag'
      const picked = inside && onCanvas ? pickLayer(doc.layers, start, doc.base) : undefined
      if (handle === 'start' || handle === 'end') {
        if (selected?.kind !== 'ruler') return
        const fixed = measure(selected)[handle === 'start' ? 'end' : 'start']
        gesture.current = { ...contact, mode: 'ruler', item: selected, start: fixed }
        return
      }
      // A tap between marks clears the selection. A drag there still moves the group.
      background = onCanvas && !picked
      item = picked?.layer ?? (handle ? selected : undefined)
      if (!item) {
        gesture.current = { ...contact, mode: 'select', start, background }
        return
      }
      const mark = picked ? picked.mark : selectedText
      const child = mark?.kind === 'text' ? mark : undefined
      if (!background) select(item.id, mark?.id)
      if (child) {
        parent = item
        item = child
      }
      mode = handle === 'rotate' ? 'rotate' : handle === 'scale' ? 'scale' : 'drag'
    } else if (mode !== 'hand' && (x < 0 || y < 0 || x >= width || y >= height)) return
    if (mode === 'ruler') {
      gesture.current = { ...contact, mode, start: anchor ?? pixelPoint(start, doc.base) }
      return
    }
    if (mode === 'picker') {
      gesture.current = { ...contact, mode, start }
      setSample({ point: start, color: pixel(canvas.current!, x, y) })
      return
    }
    if (
      !item &&
      mode !== 'hand' &&
      mode !== 'crop' &&
      mode !== 'region' &&
      !separateLayer(mode) &&
      !(mode === 'eraser' && eraserMode === 'layer') &&
      !canDraw()
    )
      return
    if (mode === 'bucket') {
      const fill = flood(canvas.current!, start, ink, tolerance)
      if (fill) commit({ ...doc, layers: addMark(doc.layers, fill, selected?.id) }, selected?.id ?? fill.id)
      return
    }
    const targetId = separateLayer(mode)
      ? undefined
      : (selected?.id ?? (mode === 'eraser' ? activeId(doc.layers) : undefined))
    gesture.current = { ...contact, mode, start, item, grip: direction, parent, background, targetId }
    if (freehand(mode)) update(e)
  }
  function pointerDown(e: PE) {
    begin(e)
    const g = gesture.current
    if (!pasteSelection || !g || g.grip || g.id !== e.pointerId || space || e.button !== 0) return
    const navigation = ['select', 'drag', 'region', 'moveRegion', 'hand'].includes(g.mode)
    const touchDrawing =
      e.pointerType === 'touch' &&
      ['pen', 'marker', 'line', 'arrow', 'rect', 'ellipse', 'text', 'mosaic'].includes(g.mode)
    const [x, y] = g.start
    if ((!navigation && !touchDrawing) || x < 0 || y < 0 || x >= width || y >= height) return
    stopHold()
    hold.current = window.setTimeout(() => {
      // Consume the contact so releasing it cannot move or deselect the source.
      cancel()
      setPasteAt(g.start)
    }, 500)
  }
  function move(e: PE) {
    if (!live && !crop && tool !== 'ruler' && e.pointerType === 'pen') {
      const g = gesture.current
      // A held barrel can turn tip-down into a move, even without a prior event on the stage.
      if (!g || g.id !== e.pointerId) {
        if (penContact(e)) {
          if (eraserHeld(e) || hovering.current === e.pointerId || nativeButton.current) begin(e)
        } else if (eraserHeld(e) || hovering.current === e.pointerId) {
          hovering.current = eraserHeld(e) ? e.pointerId : undefined
          setPenErasing((eraserHeld(e) || nativeButton.current) && !original && !space)
        }
        return
      }
      if ((freehand(g.mode) || g.mode === 'hand') && !penContact(e)) {
        commitDraft(g)
        cancel()
        if (e.buttons & 2) {
          hovering.current = e.pointerId
          setPenErasing(!original && !space)
        }
        return
      }
    }
    update(e)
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
    const { mode, start, origin, initial } = g
    const screen = stagePoint(e)
    if (hold.current !== undefined) {
      if (e.type === 'pointermove' && distance(origin, screen) <= 7 && !eraserHeld(e)) return
      stopHold()
    }
    if (mode === 'hand') {
      setView({ ...initial, x: initial.x + screen[0] - origin[0], y: initial.y + screen[1] - origin[1] })
      return
    }
    const end = local(e.clientX, e.clientY, e.pressure || 0.5)
    if (mode === 'picker') {
      setSample({ point: end, color: pixel(canvas.current!, end[0], end[1]) })
      return
    }
    let next: Layer | undefined
    // Only extract the selected pixels once the gesture actually changes the box.
    const target = g.item ?? (mode === 'moveRegion' ? region.area : undefined)
    const resized =
      target && g.grip ? resizeFromHandle(target, g.grip, end[0] - start[0], end[1] - start[1]) : undefined
    if (target && resized && Math.hypot(resized.w - target.w, resized.h - target.h) * zoom <= 2) {
      draft.current = undefined
      setPreview(undefined)
      setPendingLayers(undefined)
      return
    }
    if (mode === 'moveRegion' && !g.item) {
      if (!region.area || distance(start, end) * zoom <= 2) return
      const parts = extract(canvas.current!, region.area, copyMode ? 'copy' : 'move')
      g.layers = [...doc.layers, ...parts]
      g.item = parts.at(-1)
    }
    if (mode === 'moveRegion') setPendingLayers(g.layers)
    const { item } = g
    if (mode === 'ruler') {
      const point = constrain(start, pixelPoint(end, doc.base), item ? 'free' : axis, e.shiftKey)
      next = ruler(start, point, doc.base, item)
      draft.current = next
      setPreview(next)
      return
    }
    if (item) {
      if (mode === 'drag' && distance(origin, screen) <= 3) {
        draft.current = undefined
        setPreview(undefined)
        return
      }
      const center: Pt = [item.x + item.w / 2, item.y + item.h / 2, 0.5]
      if (mode === 'rotate') {
        const a = (p: Pt) => Math.atan2(p[1] - center[1], p[0] - center[0])
        next = { ...item, angle: item.angle + a(end) - a(start) }
      } else if (resized) {
        next = { ...item, ...resized }
      } else if (mode === 'scale') {
        const factor = clamp(distance(end, center) / (distance(start, center) || 1), 0.05, 25)
        const w = Math.max(2, item.w * factor),
          h = Math.max(2, item.h * factor)
        next = { ...item, w, h, x: center[0] - w / 2, y: center[1] - h / 2 }
      } else if (item.kind === 'ruler') {
        const { start: a, end: b } = measure(item)
        const dx = clamp(Math.round(end[0] - start[0]), -Math.min(a[0], b[0]), width - Math.max(a[0], b[0]))
        const dy = clamp(Math.round(end[1] - start[1]), -Math.min(a[1], b[1]), height - Math.max(a[1], b[1]))
        next = { ...item, x: item.x + dx, y: item.y + dy }
      } else next = { ...item, x: item.x + end[0] - start[0], y: item.y + end[1] - start[1] }
      next = transformLayer(item, next)
      if (g.parent) next = replaceItem(g.parent, next)
    } else if (mode === 'crop' || mode === 'region') {
      setMarquee(cropBox(start, end))
      return
    } else if (mode === 'mosaic') {
      setMarquee(box(start, end))
      return
    } else if (mode === 'ellipse' || mode === 'rect') {
      const r = box(start, end)
      if (!r.w || !r.h) return
      next = layer(mode, r, ink)
    } else if (mode === 'arrow' || mode === 'line') next = stroke(mode, [start, end], ink)
    else if (freehand(mode)) {
      let brush = mode
      const byLayer = () => brush === 'eraser' && eraserMode === 'layer'
      const segment = () => stroke(brush, g.points, brush === 'eraser' ? eraserInk : ink)
      const samples = e.nativeEvent.getCoalescedEvents?.()
      for (const p of samples?.length ? samples : [e.nativeEvent]) {
        if (e.pointerType === 'pen' && e.type === 'pointermove') {
          if (!penContact(p)) continue
          // The first barrel press switches this contact to erasing until the tip lifts.
          if (brush !== 'eraser' && (eraserHeld(p) || nativeButton.current)) {
            // All additions and deletions in one contact share a single undo step.
            if (g.points.length) {
              const mark = segment()
              g.layers = addMark(g.layers ?? doc.layers, mark, g.targetId)
              if (!g.targetId && g.layers.includes(mark)) g.targetId = mark.id
            }
            brush = 'eraser'
            g.points = []
          }
        }
        const pt = local(p.clientX, p.clientY, p.pointerType === 'pen' ? p.pressure || 0.12 : 0.5)
        const last = g.points.at(-1)
        if (last && distance(last, pt) <= 0.3) continue
        if (byLayer() && groups.includes(null)) {
          g.layers = eraseLayers(g.layers ?? doc.layers, last ?? pt, pt, eraserInk.size, doc.base)
          if (!g.layers.some((l) => l.id === g.targetId)) g.targetId = undefined
        }
        g.points.push(pt)
      }
      g.mode = brush
      if (e.pointerType === 'pen') setPenErasing(brush === 'eraser')
      setPendingLayers(g.layers)
      if (!byLayer() && g.points.length) next = segment()
    } else return
    draft.current = next
    if (next && !item && g.targetId) {
      // Send just the new mark during a normal stroke. After an S Pen tool
      // switch the receiver also needs the earlier segments of this contact.
      const target = g.layers?.find((l) => l.id === g.targetId)
      setPreview(target ? addMark([target], next, target.id)[0] : { ...next, targetLayerId: g.targetId })
    } else setPreview(next)
  }
  function commitDraft(g: Gesture) {
    const l = draft.current
    let layers = g.layers ?? doc.layers
    if (l) layers = g.item ? layers.map((old) => (old.id === l.id ? l : old)) : addMark(layers, l, g.targetId)
    if (
      layers === doc.layers ||
      (!l && layers.length === doc.layers.length && layers.every((item, i) => item === doc.layers[i]))
    )
      return
    commit({ ...doc, layers }, activeId(layers, g.parent?.id ?? g.item?.id ?? g.targetId ?? l?.id))
  }
  function finish(e: PE) {
    if (hovering.current === e.pointerId) {
      hovering.current = undefined
      setPenErasing(false)
    }
    touches.current.delete(e.pointerId)
    if (touches.current.size < 2) pinch.current = undefined
    const g = gesture.current
    if (!g || g.id !== e.pointerId) return
    if (e.type === 'pointerup' && g.mode !== 'hand' && !live) {
      const end = local(e.clientX, e.clientY, 0.5)
      const tapped = distance(g.origin, stagePoint(e)) <= 3
      if (g.mode === 'ruler') {
        if (tapped && !anchor && !g.item) setAnchor(g.start)
        else if (!tapped || anchor) {
          update(e)
          if (draft.current) {
            commitDraft(g)
            setAnchor(undefined)
          }
        }
      } else if (g.mode === 'scale' && g.grip && tapped) {
        // The touch target extends over the first pixels of text and line endpoints.
        // A tap there still selects the underlying mark. Only dragging resizes it.
        if (!resizeOnly) {
          const hit = pickLayer(doc.layers, g.start, doc.base)
          if (hit) select(hit.layer.id, hit.mark?.id)
        }
      } else if (g.mode === 'select' || (g.mode === 'drag' && tapped)) {
        if (g.background && tapped) clearSelection()
      } else if (g.mode === 'picker') {
        if (end[0] >= 0 && end[1] >= 0 && end[0] < width && end[1] < height)
          pick(pixel(canvas.current!, end[0], end[1]))
      } else if (g.mode === 'text') {
        // Wait for release so the opening gesture cannot also dismiss the dialog.
        if (distance(g.origin, stagePoint(e)) <= 10) addText(g.start)
      } else if (g.mode === 'crop' || g.mode === 'region') {
        const r = cropBox(g.start, end)
        const selection = g.mode === 'crop' ? crop : region
        selection?.select(r.w > 3 && r.h > 3 ? r : undefined)
      } else if (g.mode === 'mosaic') {
        const r = box(g.start, end)
        if (r.w > 3 && r.h > 3) {
          const [patch] = extract(canvas.current!, r, 'mosaic')
          commit({ ...doc, layers: addMark(doc.layers, patch, g.targetId) }, g.targetId ?? patch.id)
        }
      } else if (g.mode === 'moveRegion') {
        if (distance(end, g.start) * zoom > 2) {
          update(e)
          if (draft.current) {
            commitDraft(g)
            choose('select')
          }
        }
      } else {
        if (!g.item || distance(end, g.start) > 0.5) update(e)
        commitDraft(g)
        if (resizeOnly && g.mode === 'scale' && draft.current) choose('select')
      }
    }
    cancel()
  }
  const style = (r: Rect) => ({ width: r.w * zoom, height: r.h * zoom, left: r.x * zoom, top: r.y * zoom })
  const selectedArea =
    activeTool === 'region' && !original && !live && !marquee && !preview ? region.area : undefined
  const movingArea =
    activeTool === 'region' && pendingLayers && preview?.kind === 'image' ? preview : undefined
  const area = marquee ?? crop?.area ?? selectedArea ?? movingArea
  const target = selectedArea ?? (selectedVisible && !resizeOnly && !preview && !live ? active : undefined)
  const subject = selectedArea ? '영역' : active?.kind === 'text' ? '텍스트' : '레이어'
  function pointPosition([x, y]: Pt) {
    const cx = bounds.width / 2 + view.x + (x - width / 2) * zoom
    const cy = bounds.height / 2 + view.y + headerHeight / 2 + (y - height / 2) * zoom
    return {
      left: clamp(cx, 78, bounds.width - 78),
      top: clamp(cy >= 86 ? cy - 78 : cy + 24, 6, bounds.height - 122),
    }
  }
  function actionPosition(r: Rect, angle?: number) {
    const center = bounds.width / 2 + view.x + (r.x + r.w / 2 - width / 2) * zoom
    const y = bounds.height / 2 + view.y + headerHeight / 2 + (r.y + r.h / 2 - height / 2) * zoom
    const sin = Math.sin(angle ?? 0),
      cos = Math.cos(angle ?? 0)
    const h = r.w * Math.abs(sin) + r.h * Math.abs(cos)
    // Include the round handles, centred 33px right and 26px above the selection.
    const halfHeight = Math.max(18, (h * zoom) / 2)
    const below = y + halfHeight + (angle == null ? 22 : 24 + Math.max(0, 33 * sin, -26 * cos))
    const above = y - halfHeight - (angle == null ? 74 : 76 + Math.max(0, -33 * sin, 26 * cos))
    // Float outside the clipped device frame, clear of the zoom controls even when panned.
    const bottomLimit = bounds.height - 122
    return {
      left: bounds.width < 324 ? bounds.width / 2 : clamp(center, 162, bounds.width - 162),
      top: clamp(below <= bottomLimit ? below : above, 8, bottomLimit),
    }
  }
  return (
    <main
      className={'workspace' + (live ? ' live' : '')}
      role={live ? 'region' : undefined}
      aria-label={live ? '공유 화면' : undefined}
    >
      <div
        ref={stage}
        className={
          'stage ' + (live || space || activeTool === 'hand' ? 'pan' : activeTool === 'select' ? 'move' : '')
        }
        onPointerDown={pointerDown}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerLeave={(e) => {
          if (hovering.current === e.pointerId) finish(e)
        }}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
        onContextMenu={(e) => e.preventDefault()}
        onWheel={(e) => {
          if (!(e.target as Element).closest('.viewbar,.waiting'))
            magnify(Math.exp(-e.deltaY * 0.0015), stagePoint(e))
        }}
      >
        {live?.waiting ?? (
          <div
            className={'device ' + device}
            style={{
              width: frameW,
              height: frameH,
              marginTop: headerHeight,
              transform: 'translate(' + view.x + 'px,' + view.y + 'px)',
            }}
          >
            <div className="viewbar" style={{ marginBottom: navRow }}>
              {!navRow && floatingNav}
              {(!live || live.onDevice) && (
                <fieldset disabled={switching || live?.deviceDisabled} className="device-options">
                  <DeviceBar device={device} onDevice={live?.onDevice ?? onDevice} />
                </fieldset>
              )}
              {live?.collaboration || actions}
            </div>
            {chrome ? (
              <div className="titlebar">
                <i />
                <i />
                <i />
                {live?.navigation}
                <span>{live?.title ?? (device === 'web' && doc.sample ? 'altura.example' : doc.name)}</span>
              </div>
            ) : navRow ? (
              floatingNav
            ) : null}
            <div className={'viewport ' + (phone ? 'rounded' : '')}>
              {live ? (
                live.content
              ) : (
                <div className="art" style={{ width: width * zoom, height: height * zoom }}>
                  <canvas aria-label="디자인 편집 화면" ref={canvas} />
                  {area &&
                    (crop ? (
                      <div className="crop-mask">
                        <div className="crop-area" style={style(area)} />
                      </div>
                    ) : (
                      <div className="marquee" style={style(area)}>
                        {(selectedArea || movingArea) && <ResizeHandles />}
                      </div>
                    ))}
                  {anchor && !preview && (
                    <i className="ruler-point" style={{ left: anchor[0] * zoom, top: anchor[1] * zoom }} />
                  )}
                  {selectedVisible &&
                    active.kind === 'ruler' &&
                    (['start', 'end'] as const).map((key) => {
                      const [x, y] = measure(active)[key]
                      return (
                        <i
                          key={key}
                          className="ruler-handle"
                          data-handle={key}
                          style={{ left: x * zoom, top: y * zoom }}
                        />
                      )
                    })}
                  {selectedVisible && active.kind !== 'ruler' && (
                    <div
                      className="selection"
                      style={{
                        ...style(active),
                        transform: `rotate(${active.angle}rad) skewX(${Math.atan(active.skewX ?? 0)}rad)`,
                      }}
                      data-handle={resizeOnly ? undefined : 'drag'}
                    >
                      <ResizeHandles controls={!resizeOnly} />
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
        {sample && (
          <div className="region-actions color-sample" style={pointPosition(sample.point)}>
            <i style={{ background: sample.color }} />
            {sample.color.toUpperCase()}
          </div>
        )}
        {pasteAt && pasteSelection ? (
          <div className="region-actions paste-menu" style={pointPosition(pasteAt)}>
            <Button
              label="여기에 붙여넣기"
              icon={ClipboardPaste}
              onClick={() => {
                setPasteAt(undefined)
                pasteSelection(pasteAt)
              }}
            >
              붙여넣기
            </Button>
          </div>
        ) : (
          target && (
            <div
              className="region-actions"
              role="group"
              aria-label={'선택 ' + subject + ' 작업'}
              style={actionPosition(target, selectedArea ? undefined : active?.angle)}
            >
              <Button label={'선택 ' + subject + ' 복사'} icon={Copy} onClick={copySelection}>
                복사
              </Button>
              <Button
                label="붙여넣기"
                className="paste"
                icon={ClipboardPaste}
                disabled={!pasteSelection}
                onClick={() => pasteSelection?.()}
              >
                붙여넣기
              </Button>
              <b />
              <Button
                label={'선택 ' + subject + ' 삭제'}
                className="delete"
                icon={Trash2}
                disabled={!!selectedArea && region.disabled}
                onClick={selectedArea ? region.remove : removeSelected}
              >
                {selectedArea ? '삭제' : subject + ' 삭제'}
              </Button>
              {selectedArea && <Button label="선택 취소" icon={X} onClick={() => region.select()} />}
            </div>
          )
        )}
        {anchor && !preview && (
          <div className="region-actions ruler-prompt">
            두 번째 점을 누르세요
            <Button label="측정 취소" icon={X} onClick={() => setAnchor(undefined)} />
          </div>
        )}
      </div>
      {(switching || live?.resizing) && (
        <div className="switching" role="status">
          기기 화면을 불러오는 중…
        </div>
      )}
      {live && (
        <div className="remote-dock">
          {live.keyboard}
          {!panelVisible && live.toolButtons}
        </div>
      )}
      <div className="viewfooter">
        {live ? (
          <span />
        ) : (
          <Button label="원본 비교" icon={Columns2} active={original} onClick={() => setOriginal(!original)}>
            <span>{original ? '수정본 보기' : '원본 비교'}</span>
          </Button>
        )}
        <div className="zoom">
          <Button label="축소" icon={Minus} onClick={() => magnify(1 / 1.2)} />
          <button className="number" title="확대 초기화" onClick={() => setView(reset)}>
            {Math.round(view.z * 100)}%
          </button>
          <Button label="확대" icon={Plus} onClick={() => magnify(1.2)} />
          <b />
          <Button label="화면에 맞추기" icon={ScanLine} onClick={() => setView(reset)} />
          {pasteSelection && !target && !pasteAt && !preview && !marquee && (
            <>
              <b />
              <Button
                label="붙여넣기"
                className="paste"
                icon={ClipboardPaste}
                onClick={() => pasteSelection()}
              >
                <span>붙여넣기</span>
              </Button>
            </>
          )}
        </div>
        <Button icon={SquareStack} label={panelLabel} active={!panelVisible} onClick={togglePanel}>
          <span>{panelLabel}</span>
        </Button>
      </div>
    </main>
  )
}
