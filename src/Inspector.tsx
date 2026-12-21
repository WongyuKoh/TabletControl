import { useLayoutEffect, useRef } from 'react'
import {
  MousePointer2,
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
import { inkPath, titles, type Tool, type Layer, type Ink, type Doc, type Pt } from './model'
import { Button, Slider, Switch } from './controls'

const palette = ['#ff535e', '#ff913f', '#ffd249', '#58d68e', '#4ab9ff', '#9874ff', '#ffffff', '#141419']
const icons: Record<Tool, LucideIcon> = {
  select: MousePointer2,
  region: SquareDashedMousePointer,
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
  ['select', 'region', 'hand'],
  ['pen', 'marker', 'eraser'],
  ['arrow', 'line', 'rect', 'ellipse', 'text'],
  ['bucket', 'picker', 'mosaic', 'image'],
]
const tips: Partial<Record<Tool, string>> = {
  select: '표시를 드래그해 이동하고 모서리에서 크기와 각도를 조절하세요.',
  region: '옮길 영역을 드래그한 뒤 선택한 부분을 끌어 놓으세요.',
  hand: '화면을 끌어 이동하거나 두 손가락으로 확대하세요.',
  picker: '화면을 눌러 사용할 색상을 가져오세요.',
  mosaic: '가릴 부분을 사각형으로 지정하세요.',
  eraser: '원본은 그대로 두고 그 위에 추가한 내용을 지웁니다.',
}
export function Toolbar({
  tool,
  choose,
  disabled,
}: {
  tool?: Tool
  choose: (t: Tool) => void
  disabled?: boolean
}) {
  return (
    <nav aria-label="편집 도구" className="toolbar">
      {groups.map((g, i) => (
        <div key={i}>
          {g.map((t) => (
            <Button
              label={titles[t]}
              icon={icons[t]}
              key={t}
              disabled={disabled}
              title={tool ? titles[t] : '화면 고정 후 ' + titles[t]}
              active={tool === t}
              onClick={() => choose(t)}
            />
          ))}
        </div>
      ))}
    </nav>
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
      style={{
        background:
          parseInt(ink.color.slice(1, 3), 16) +
            parseInt(ink.color.slice(3, 5), 16) +
            parseInt(ink.color.slice(5, 7), 16) <
          180
            ? '#abaebe'
            : undefined,
      }}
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
function PaletteControl({ color, setColor }: { color: string; setColor: (c: string) => void }) {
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
      </div>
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
type Props = {
  people: React.ReactNode
  tool: Tool
  ink: Ink
  change: (i: Partial<Ink>) => void
  doc: Doc
  selected?: Layer
  select: (l: Layer) => void
  patch: (i: Partial<Layer>, l?: Layer) => void
  move: (n: number) => void
  duplicate: () => void
  remove: (layer: Layer) => void
  clear: () => void
  add: () => void
  edit: () => void
  copyMode: boolean
  setCopyMode: (v: boolean) => void
  tolerance: number
  setTolerance: (v: number) => void
}
export function Inspector({
  people,
  tool,
  ink,
  change,
  doc,
  selected: l,
  select,
  patch,
  move,
  duplicate,
  remove,
  clear,
  add,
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
  const colors = !['hand', 'region', 'eraser', 'mosaic', 'select'].includes(tool)
  const size = (colors && !['picker', 'bucket'].includes(tool)) || tool === 'eraser'
  const max = tool === 'text' ? 200 : tool === 'eraser' ? 160 : 80
  return (
    <aside>
      <section className="properties">
        <div className="section-title">
          <Icon size={18} />
          <h2>{titles[tool]}</h2>
        </div>
        {brush && <Preview ink={ink} tool={tool} />}
        {tips[tool] && <p className="tip">{tips[tool]}</p>}
        {tool === 'region' && <Switch label="원래 위치에도 남기기" value={copyMode} onChange={setCopyMode} />}
        {tool === 'select' && l && !l.locked && (
          <>
            <div className="dimensions">
              {Math.round(l.w)} × {Math.round(l.h)} px<span>{Math.round((l.angle * 180) / Math.PI)}°</span>
            </div>
            {l.kind === 'text' && (
              <Button label="텍스트 수정" icon={PenLine} onClick={edit}>
                텍스트 수정
              </Button>
            )}
            {!l.asset && l.kind !== 'eraser' && (
              <PaletteControl color={l.color} setColor={(color) => patch({ color })} />
            )}
            <Slider
              label="불투명도"
              value={Math.round(l.opacity * 100)}
              unit="%"
              min={1}
              max={100}
              onChange={(v) => patch({ opacity: v / 100 })}
            />
          </>
        )}
        {colors && <PaletteControl color={ink.color} setColor={(color) => change({ color })} />}
        {size && (
          <Slider
            label={tool === 'text' ? '글자 크기' : '굵기'}
            value={ink.size}
            unit=" px"
            min={tool === 'text' ? 8 : 1}
            max={max}
            onChange={(size) => change({ size })}
          />
        )}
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
          <Button label="이미지 레이어 추가" icon={Plus} onClick={add} />
        </div>
        <div className="layer-list">
          {people}
          {[...doc.layers].reverse().map((item) => {
            const Mini = item.kind === 'drawing' ? Layers : icons[item.kind]
            return (
              <div
                key={item.id}
                className={'layer ' + (l === item ? 'chosen' : '') + (item.hidden ? ' hidden' : '')}
              >
                <button className="layer-name" title={item.name} onClick={() => select(item)}>
                  {item.asset ? (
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
