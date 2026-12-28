import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import {
  MousePointer2,
  Ruler,
  SquareDashedMousePointer,
  Hand,
  PenTool,
  Highlighter,
  Eraser,
  ArrowUpRight,
  Slash,
  Square,
  Circle,
  Type,
  PaintBucket,
  Pipette,
  Grid2x2,
  ImagePlus,
  Eye,
  EyeOff,
  LockKeyhole,
  LockKeyholeOpen,
  Layers,
  GripVertical,
  ChevronUp,
  ChevronDown,
  Copy,
  Trash2,
  PenLine,
  Check,
  Palette,
  Plus,
  type LucideIcon,
} from 'lucide-react'
import {
  clamp,
  inkPath,
  thumbnail,
  titles,
  type Tool,
  type Layer,
  type Ink,
  type Doc,
  type Pt,
  type EraserMode,
} from './model'
import { measure, type Axis } from './ruler'
import { Button, Slider, Switch } from './controls'
import { hasOutline, LineOptions, previewBackground } from './LineOptions'
import './color-picker.css'

const palette = ['#ff535e', '#ff913f', '#ffd249', '#58d68e', '#4ab9ff', '#9874ff', '#ffffff', '#141419']
const icons: Record<Tool, LucideIcon> = {
  select: MousePointer2,
  region: SquareDashedMousePointer,
  ruler: Ruler,
  hand: Hand,
  pen: PenTool,
  marker: Highlighter,
  eraser: Eraser,
  arrow: ArrowUpRight,
  line: Slash,
  rect: Square,
  ellipse: Circle,
  text: Type,
  bucket: PaintBucket,
  picker: Pipette,
  mosaic: Grid2x2,
  image: ImagePlus,
}
const groups: Tool[][] = [
  ['select', 'region', 'ruler', 'hand'],
  ['pen', 'marker', 'eraser'],
  ['arrow', 'line', 'rect', 'ellipse', 'text'],
  ['bucket', 'picker', 'mosaic', 'image'],
]
const pasteTip = '‘복사’를 누른 뒤 붙여넣을 곳을 길게 누르세요.'
const tips: Partial<Record<Tool, string>> = {
  select: '변 가운데를 끌면 가로나 세로만, 모서리를 끌면 비율을 유지하며 크기가 바뀝니다. ' + pasteTip,
  text: '글자를 넣을 곳을 한 번 누른 뒤 입력하세요.',
  ruler: '두 점을 차례로 누르거나 드래그하세요. 측정할 때마다 레이어가 추가됩니다.',
  region: '영역을 고른 뒤 흰 사각형을 끌어 크기를 바꾸거나 상자 안을 끌어 옮기세요. ' + pasteTip,
  hand: '화면을 끌어 이동하거나 두 손가락으로 확대하세요.',
  picker: '화면을 눌러 사용할 색상을 가져오세요.',
  mosaic: '가릴 부분을 사각형으로 지정하세요.',
}
const erasers = {
  area: { name: '영역 삭제', icon: Eraser, tip: '선택한 레이어에서 지우개가 지나간 부분만 지웁니다.' },
  layer: {
    name: '레이어별 삭제',
    icon: Layers,
    tip: '닿은 레이어를 통째로 지웁니다. 잠그거나 숨긴 레이어는 유지됩니다.',
  },
}
export function Toolbar({
  tool,
  choose,
  disabled,
  eraserMode,
  setEraserMode,
}: {
  tool?: Tool
  choose: (t: Tool) => void
  disabled?: boolean
  eraserMode: EraserMode
  setEraserMode: (mode: EraserMode) => void
}) {
  const menu = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (tool !== 'eraser') menu.current?.hidePopover?.()
  }, [tool])
  return (
    <>
      <nav aria-label="편집 도구" className="toolbar">
        {groups.map((g, i) => (
          <div key={i}>
            {g.map((t) => (
              <Button
                label={titles[t]}
                icon={icons[t]}
                key={t}
                disabled={disabled}
                className={t === 'eraser' ? 'eraser-trigger' : ''}
                popoverTarget={t === 'eraser' ? 'eraser-menu' : undefined}
                title={
                  !tool
                    ? '화면 고정 후 ' + titles[t]
                    : t === 'eraser'
                      ? '지우개 · ' + erasers[eraserMode].name
                      : titles[t]
                }
                active={tool === t}
                onClick={(e) => {
                  if (t === 'eraser') {
                    const r = e.currentTarget.getBoundingClientRect()
                    menu.current!.style.left = r.right + 12 + 'px'
                    menu.current!.style.top = Math.min(innerHeight - 56, r.top + r.height / 2) + 'px'
                  }
                  choose(t)
                }}
              />
            ))}
          </div>
        ))}
      </nav>
      <div
        id="eraser-menu"
        ref={menu}
        popover="auto"
        role="group"
        aria-label="지우개 방식"
        className="eraser-menu"
      >
        {(['area', 'layer'] as const).map((mode) => {
          const { name, icon } = erasers[mode]
          return (
            <Button
              key={mode}
              label={name}
              icon={icon}
              active={mode === eraserMode}
              onClick={() => {
                setEraserMode(mode)
                menu.current!.hidePopover()
              }}
            >
              {name}
              {mode === eraserMode && <Check size={16} aria-hidden />}
            </Button>
          )
        })}
      </div>
    </>
  )
}
function Preview({ ink, tool }: { ink: Ink; tool: Tool }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const ctx = ref.current!.getContext('2d')!
    ctx.clearRect(0, 0, 440, 112)
    const pts: Pt[] = Array.from({ length: 100 }, (_, i) => [
      40 + 3.6 * i,
      56 + Math.sin(i * 0.069) * (22 - ink.size * 0.1),
      0.1 + 0.85 * Math.sin((i / 99) * Math.PI),
    ])
    ctx.fillStyle = ink.color
    ctx.globalAlpha = ink.opacity
    ctx.fill(inkPath(pts, ink.size * 0.62, tool === 'pen' && ink.pressure))
  }, [ink, tool])
  return (
    <canvas
      width={440}
      height={112}
      ref={ref}
      className="brush-preview"
      style={previewBackground(ink.color)}
      aria-label="획 미리보기"
    />
  )
}
export function StrokeIcon({ item }: { item: Layer }) {
  const points = item.points!.map(([x, y]) => x + ',' + y).join(' ')
  return (
    <svg
      viewBox={[-2, -2, item.originalW + 4, item.originalH + 4].join(' ')}
      width={31}
      height={23}
      aria-hidden="true"
    >
      <polyline
        points={points}
        fill="none"
        stroke={item.color}
        vectorEffect="non-scaling-stroke"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
function LayerPreview({ item }: { item: Layer }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    if (ref.current) thumbnail(ref.current, item)
  }, [item])
  if (item.items?.length === 0) return <span className="mini empty" aria-hidden />
  return <canvas ref={ref} className="mini" width={114} height={90} aria-hidden />
}
function PaletteControl({
  color,
  setColor,
  picking = false,
  onPickColor,
}: { color: string; setColor: (c: string) => void } & Pick<Props, 'picking' | 'onPickColor'>) {
  return (
    <div className="colors">
      <div className="row">
        <strong>색상</strong>
        <label className="color-value">
          <i style={{ background: color }} />
          {color.toUpperCase()}
          <Palette size={15} />
          <input
            aria-label="사용자 지정 색상"
            type="color"
            value={color}
            onChange={(e) => setColor(e.target.value)}
          />
        </label>
        {onPickColor && (
          <Button label="화면에서 색상 선택" icon={Pipette} active={picking} onClick={onPickColor} />
        )}
      </div>
      {onPickColor && picking && (
        <p className="tip" role="status">
          원하는 색을 누르세요. 스포이트를 다시 누르면 취소됩니다.
        </p>
      )}
      <div className="swatches">
        {palette.map((c) => (
          <button
            type="button"
            aria-label={c}
            title={c}
            aria-pressed={color === c}
            style={{ background: c }}
            key={c}
            onClick={() => setColor(c)}
          >
            {color === c && (
              <Check
                color={['#ffd249', '#ffffff', '#58d68e'].includes(c) ? '#19191f' : 'white'}
                size={15}
                strokeWidth={3}
              />
            )}
          </button>
        ))}
      </div>
    </div>
  )
}
function Measurement({ line }: { line?: Layer }) {
  const value = line && measure(line)
  return (
    <div className="measurement" aria-label="측정값">
      <div className="row">
        거리 <strong>{value ? value.length + ' px' : '—'}</strong>
      </div>
      <div className="row">
        <span>가로 {value ? Math.abs(value.dx) + ' px' : '—'}</span>
        <span>세로 {value ? Math.abs(value.dy) + ' px' : '—'}</span>
      </div>
    </div>
  )
}
type Props = {
  selectedObject?: Layer
  selectedMark?: Layer
  axis: Axis
  setAxis: (value: Axis) => void
  rulerPreview?: Layer
  people: React.ReactNode
  tool: Tool
  eraserMode: EraserMode
  ink: Ink
  change: (i: Partial<Ink>) => void
  picking?: boolean
  onPickColor?: () => void
  doc: Doc
  selected?: Layer
  select: (l: Layer) => void
  patch: (i: Partial<Layer>, l?: Layer) => void
  move: (offset: number, item?: Layer) => void
  duplicate: () => void
  remove: (layer: Layer) => void
  clear: () => void
  add: () => void
  addImage: () => void
  edit: (item: Layer) => void
  copyMode: boolean
  setCopyMode: (v: boolean) => void
  tolerance: number
  setTolerance: (v: number) => void
}

type LayerDrag = {
  handle: HTMLButtonElement
  pointerId: number
  item: Layer
  from: number
  startY: number
  x: number
  y: number
  active: boolean
  frame: number
}

function useLayerReorder(layers: Layer[], move: Props['move']) {
  const list = useRef<HTMLDivElement>(null)
  const drag = useRef<LayerDrag | null>(null)
  const [preview, setPreview] = useState<{ from: number; to?: number }>()

  function cancel() {
    const d = drag.current
    if (!d) return
    drag.current = null
    cancelAnimationFrame(d.frame)
    if (d.handle.hasPointerCapture(d.pointerId)) d.handle.releasePointerCapture(d.pointerId)
    setPreview(undefined)
  }
  useLayoutEffect(() => {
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
  }, [layers])

  function start(e: PointerEvent<HTMLButtonElement>, item: Layer, from: number) {
    if (drag.current || !e.isPrimary || e.button !== 0 || e.currentTarget.disabled) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = {
      handle: e.currentTarget,
      pointerId: e.pointerId,
      item,
      from,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
      active: false,
      frame: 0,
    }
  }

  // The rows stay in place until release. Crossing a neighbour's midpoint
  // moves the insertion line past it, including when the list scrolls.
  function target(d: LayerDrag) {
    const bounds = list.current!.getBoundingClientRect()
    const { top, height } = d.handle.getBoundingClientRect()
    // Other participants' rows may precede our own in the same scroll area.
    const first = top - d.from * height
    if (
      !height ||
      d.x < bounds.left ||
      d.x > bounds.right ||
      d.y < Math.max(first, bounds.top) ||
      d.y > bounds.bottom
    )
      return
    const distance = d.y - (top + height / 2)
    // Allow one pixel for rounding when dropping on the exact centre.
    const steps = Math.trunc((distance + Math.sign(distance)) / height)
    const to = clamp(d.from + steps, 0, layers.length - 1)
    const edge = 32
    const speed = Math.min(0, d.y - bounds.top - edge) + Math.max(0, d.y - bounds.bottom + edge)
    const scroll = Math.sign(speed) * Math.ceil(Math.abs(speed) / 4)
    return { to, scroll: Math.max(scroll, Math.min(0, first - bounds.top)) }
  }

  function update() {
    const d = drag.current
    if (!d?.active) return
    const { to, scroll } = target(d) ?? {}
    setPreview((prev) => (prev?.from === d.from && prev.to === to ? prev : { from: d.from, to }))
    cancelAnimationFrame(d.frame)
    if (scroll) {
      d.frame = requestAnimationFrame(() => {
        list.current!.scrollTop += scroll
      })
    }
  }

  function track(e: PointerEvent) {
    const d = drag.current
    if (!d || d.pointerId !== e.pointerId) return
    d.x = e.clientX
    d.y = e.clientY
    if (Math.abs(d.y - d.startY) >= 4) d.active = true
    if (e.type === 'pointermove') return update()
    const to = e.type === 'pointerup' && d.active ? target(d)?.to : undefined
    cancel()
    // The first row is the last layer in the document.
    if (to !== undefined && to !== d.from) move(d.from - to, d.item)
  }

  return {
    list,
    start,
    preview,
    events: {
      onPointerMove: track,
      onPointerUp: track,
      onPointerCancel: track,
      onLostPointerCapture: track,
      onScroll: update,
    },
  }
}

export function Inspector({
  people,
  tool,
  eraserMode,
  ink,
  change,
  picking,
  onPickColor,
  doc,
  selected: l,
  selectedObject: focus,
  selectedMark: mark,
  axis,
  setAxis,
  rulerPreview,
  select,
  patch,
  move,
  duplicate,
  remove,
  clear,
  add,
  addImage,
  edit,
  copyMode,
  setCopyMode,
  tolerance,
  setTolerance,
}: Props) {
  const Icon = icons[tool],
    index = l ? doc.layers.indexOf(l) : -1
  const brush = tool === 'pen' || tool === 'marker',
    shape = tool === 'rect' || tool === 'ellipse'
  const colors = !['hand', 'ruler', 'region', 'eraser', 'mosaic', 'select'].includes(tool)
  const colorPicker = { picking, onPickColor: tool === 'picker' ? undefined : onPickColor }
  const size = (colors && !['picker', 'bucket'].includes(tool)) || tool === 'eraser'
  const max = tool === 'text' ? 200 : tool === 'eraser' ? 160 : 80
  const line = rulerPreview ?? (focus?.kind === 'ruler' ? focus : undefined)
  const items = tool === 'select' && focus ? (focus.items ?? [focus]) : []
  const outline = mark && hasOutline(mark.kind, mark.fill)
  const texts = items.filter((item) => item.kind === 'text')
  const inks = items.filter((item) => !item.asset && item.kind !== 'eraser')
  const color = inks.every((item) => item.color === inks[0].color) ? inks[0]?.color : undefined
  const { list, start, preview, events } = useLayerReorder(doc.layers, move)
  useLayoutEffect(() => {
    list.current?.querySelector('.chosen')?.scrollIntoView({ block: 'nearest' })
  }, [l?.id, index])
  return (
    <aside>
      <section className="properties">
        <div className="section-title">
          <Icon size={18} />
          <h2>
            {titles[tool]}
            {tool === 'eraser' && ' · ' + erasers[eraserMode].name}
          </h2>
        </div>
        {brush && <Preview ink={ink} tool={tool} />}
        {tool === 'ruler' && (
          <div className="ruler-axis" role="group" aria-label="측정 방향">
            {(['free', 'horizontal', 'vertical'] as const).map((mode, i) => (
              <button key={mode} type="button" aria-pressed={mode === axis} onClick={() => setAxis(mode)}>
                {['자유', '가로', '세로'][i]}
              </button>
            ))}
          </div>
        )}
        {(tool === 'ruler' || (tool === 'select' && line)) && <Measurement line={line} />}
        {tool === 'select' && line ? (
          <p className="tip">양 끝점을 끌어 길이를 바꾸거나 측정선을 끌어 옮기세요.</p>
        ) : (
          tips[tool] && <p className="tip">{tips[tool]}</p>
        )}
        {tool === 'eraser' && <p className="tip">{erasers[eraserMode].tip}</p>}
        {tool === 'region' && (
          <>
            {!doc.layers.length && <p className="tip">원본만 있을 때는 상자 왼쪽 위의 색으로 가립니다.</p>}
            {(l?.locked || l?.hidden || l?.items?.length === 0 || l?.kind === 'eraser') && (
              <p className="tip">비어 있거나 잠겨 있거나 숨겨진 레이어에서는 지울 수 없습니다.</p>
            )}
            <Switch label="원래 위치에도 남기기" value={copyMode} onChange={setCopyMode} />
          </>
        )}
        {tool === 'select' &&
          focus &&
          !line &&
          !focus.locked &&
          !focus.hidden &&
          focus.items?.length !== 0 && (
            <>
              <div className="dimensions">
                {Math.round(focus.w)} × {Math.round(focus.h)} px
                <span>{Math.round((focus.angle * 180) / Math.PI)}°</span>
              </div>
              {texts.map((item) => (
                <Button
                  key={item.id}
                  label={texts.length > 1 ? '텍스트 수정 · ' + item.name : '텍스트 수정'}
                  icon={PenLine}
                  onClick={() => edit(item)}
                >
                  {texts.length > 1 ? '텍스트 수정 · ' + item.name : '텍스트 수정'}
                </Button>
              ))}
              {color && (
                <PaletteControl color={color} setColor={(color) => patch({ color })} {...colorPicker} />
              )}
              {mark && (outline || mark.kind === 'text' || mark.kind === 'pen' || mark.kind === 'marker') && (
                <Slider
                  key={mark.id}
                  label={mark.kind === 'text' ? '글자 크기' : '굵기'}
                  value={mark.size}
                  unit=" px"
                  min={mark.kind === 'text' ? 8 : 1}
                  max={mark.kind === 'text' ? 200 : 80}
                  onChange={(size) => patch({ size })}
                />
              )}
              {mark && outline && <LineOptions ink={mark} change={patch} />}
              <Slider
                label="불투명도"
                value={Math.round(focus.opacity * 100)}
                unit="%"
                min={1}
                max={100}
                onChange={(v) => patch({ opacity: v / 100 })}
              />
            </>
          )}
        {colors && (
          <PaletteControl color={ink.color} setColor={(color) => change({ color })} {...colorPicker} />
        )}
        {size && (
          <Slider
            key={tool}
            label={tool === 'text' ? '글자 크기' : '굵기'}
            value={ink.size}
            unit=" px"
            min={tool === 'text' ? 8 : 1}
            max={max}
            onChange={(size) => change({ size })}
          />
        )}
        {hasOutline(tool, ink.fill) && <LineOptions ink={ink} change={change} />}
        {colors && tool !== 'picker' && (
          <Slider
            label="불투명도"
            value={Math.round(ink.opacity * 100)}
            unit="%"
            min={1}
            max={100}
            onChange={(v) => change({ opacity: v / 100 })}
          />
        )}
        {tool === 'bucket' && (
          <Slider label="색상 허용 범위" value={tolerance} min={0} max={128} onChange={setTolerance} />
        )}
        {shape && <Switch label="내부 채우기" value={ink.fill} onChange={(fill) => change({ fill })} />}
        {tool === 'pen' && (
          <Switch label="필압 감지" value={ink.pressure} onChange={(pressure) => change({ pressure })} />
        )}
      </section>
      <section className="layers">
        <div className="section-title">
          <Layers size={18} />
          <h2>레이어</h2>
          <small>{doc.layers.length + 1}</small>
          <Button label="이미지 레이어 추가" icon={ImagePlus} onClick={addImage} />
          <Button label="레이어 추가" icon={Plus} onClick={add} />
        </div>
        <div className="layer-list" ref={list} {...events}>
          {people}
          {[...doc.layers].reverse().map((item, row) => {
            const Mini = item.kind === 'drawing' ? Layers : icons[item.kind]
            const drop = preview?.to === row && row !== preview.from
            return (
              <div
                key={item.id}
                className={'layer ' + (l === item ? 'chosen' : '') + (item.hidden ? ' hidden' : '')}
                data-dragging={preview?.from === row || undefined}
                data-drop={drop ? (row < preview.from ? 'before' : 'after') : undefined}
              >
                <Button
                  className="layer-grip"
                  label={'순서 변경 · ' + item.name}
                  title="위아래로 끌거나 방향키로 순서 변경"
                  icon={GripVertical}
                  disabled={item.locked || doc.layers.length < 2}
                  onPointerDown={(e) => start(e, item, row)}
                  onContextMenu={(e) => e.preventDefault()}
                  aria-keyshortcuts="ArrowUp ArrowDown"
                  onKeyDown={(e) => {
                    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                    e.preventDefault()
                    move(e.key === 'ArrowUp' ? 1 : -1, item)
                  }}
                />
                <button
                  className="layer-name"
                  title={item.name}
                  aria-label={item.name + ' 선택'}
                  aria-pressed={l === item}
                  onClick={() => select(item)}
                >
                  {item.items ? (
                    <LayerPreview item={item} />
                  ) : item.asset ? (
                    <img alt="" src={item.asset.src} />
                  ) : (
                    <span className="mini" style={{ color: item.color }}>
                      {item.kind === 'pen' && item.points && item.points.length > 1 ? (
                        <StrokeIcon item={item} />
                      ) : (
                        <Mini size={18} />
                      )}
                    </span>
                  )}
                  <span>{item.name}</span>
                </button>
                <Button
                  label={(item.locked ? '잠금 해제 · ' : '잠금 · ') + item.name}
                  icon={item.locked ? LockKeyhole : LockKeyholeOpen}
                  onClick={() => patch({ locked: !item.locked }, item)}
                />
                <Button
                  label={(item.hidden ? '표시 · ' : '숨기기 · ') + item.name}
                  icon={item.hidden ? EyeOff : Eye}
                  onClick={() => patch({ hidden: !item.hidden }, item)}
                />
                <Button
                  label={'삭제 · ' + item.name}
                  icon={Trash2}
                  disabled={item.locked}
                  onClick={() => remove(item)}
                />
              </div>
            )
          })}
          <div className="layer base">
            <img alt="" src={doc.base.src} />
            <div>
              원본 화면
              <small>
                {doc.base.width} × {doc.base.height}
              </small>
            </div>
            <LockKeyhole size={15} />
          </div>
        </div>
        <div className="layer-tools">
          <Button
            label="앞으로"
            icon={ChevronUp}
            disabled={!l || l.locked || index === doc.layers.length - 1}
            onClick={() => move(1)}
          />
          <Button
            label="뒤로"
            icon={ChevronDown}
            disabled={!l || l.locked || index <= 0}
            onClick={() => move(-1)}
          />
          <Button label="복제" icon={Copy} disabled={!l} onClick={duplicate} />
          <Button label="전체 삭제" icon={Trash2} disabled={!doc.layers.length} onClick={clear}>
            전체 삭제
          </Button>
        </div>
      </section>
    </aside>
  )
}
