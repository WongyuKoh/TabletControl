import { getStroke } from 'perfect-freehand'
import { drawRuler, hitRuler, measure } from './ruler'

export const titles = {
  select: '선택 · 이동',
  region: '영역 선택',
  ruler: '자',
  hand: '화면 이동',
  pen: '펜',
  marker: '형광펜',
  eraser: '지우개',
  arrow: '화살표',
  line: '직선',
  rect: '사각형',
  ellipse: '타원',
  text: '텍스트',
  bucket: '색 채우기',
  picker: '스포이트',
  mosaic: '모자이크',
  image: '이미지',
}
export type Tool = keyof typeof titles
export type EraserMode = 'area' | 'layer'
export type LineStyle = 'solid' | 'dashed' | 'dotted'
export type Pt = [number, number, number]
export type Rect = { x: number; y: number; w: number; h: number }
export type Ink = {
  color: string
  size: number
  opacity: number
  fill: boolean
  pressure: boolean
  lineStyle?: LineStyle
  dashGap?: number
}
export type Picture = { src: string; width: number; height: number }
export type Layer = Rect &
  Ink & {
    id: string
    kind: Tool | 'drawing'
    items?: Layer[]
    targetLayerId?: string
    name: string
    locked?: boolean
    hidden?: boolean
    rectangular?: boolean
    points?: Pt[]
    text?: string
    asset?: Picture
    angle: number
    skewX?: number
    originalW: number
    originalH: number
  }
export type Doc = {
  name: string
  base: Picture
  layers: Layer[]
  sample?: boolean
  pristine?: boolean
  webControl?: string
  syncedLayer?: string
  activeLayerId?: string
}
export const defaults: Ink = { color: '#ff535e', size: 8, opacity: 1, fill: false, pressure: true }
export const uid = () => Math.random().toString(36).slice(2) + Date.now().toString(36)
export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
const pictures = new WeakMap<Picture, HTMLImageElement | HTMLCanvasElement>()
export function surface(w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = Math.max(Math.round(w), 1)
  c.height = Math.max(Math.round(h), 1)
  return c
}
export function picture(c: HTMLCanvasElement): Picture {
  const p = { width: c.width, height: c.height, src: c.toDataURL() }
  if (p.src === 'data:,') throw Error('이미지가 너무 큽니다. 작은 이미지로 다시 시도하세요.')
  pictures.set(p, c)
  return p
}
export async function decode(src: string) {
  const img = new Image()
  img.src = src
  await img.decode()
  return img
}
export async function loadFile(blob: Blob): Promise<Picture> {
  const url = URL.createObjectURL(blob)
  try {
    const img = await decode(url)
    const scale = Math.min(
      1,
      4096 / Math.max(img.width, img.height),
      Math.sqrt(8500000 / (img.width * img.height)),
    )
    const c = surface(img.width * scale, img.height * scale)
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
    return picture(c)
  } finally {
    URL.revokeObjectURL(url)
  }
}
export function box(start: Pt, end: Pt): Rect {
  return {
    x: Math.min(start[0], end[0]),
    y: Math.min(start[1], end[1]),
    w: Math.abs(start[0] - end[0]),
    h: Math.abs(start[1] - end[1]),
  }
}
export function layer(kind: Tool, r: Rect, ink = defaults): Layer {
  return { ...r, ...ink, id: uid(), kind, name: titles[kind], angle: 0, originalW: r.w, originalH: r.h }
}
export function stroke(kind: Tool, points: Pt[], ink: Ink): Layer {
  let x = Infinity,
    y = Infinity,
    right = -Infinity,
    bottom = -Infinity
  const b = ink.size
  for (const [px, py] of points) {
    x = Math.min(x, px - b)
    y = Math.min(y, py - b)
    right = Math.max(right, px + b)
    bottom = Math.max(bottom, py + b)
  }
  return {
    ...layer(kind, { x, y, w: right - x, h: bottom - y }, ink),
    points: points.map(([px, py, p]) => [px - x, py - y, p]),
  }
}
export function ruler(start: Pt, end: Pt, base: Picture, previous?: Layer): Layer | undefined {
  if (start[0] === end[0] && start[1] === end[1]) return
  const size = Math.min(
    clamp(Math.round(Math.max(base.width, base.height) / 54), 14, 76),
    base.width / 5.2,
    base.height / 1.65,
  )
  const line = stroke('ruler', [start, end], { ...defaults, color: '#7044e3', size })
  if (previous) {
    line.id = previous.id
    line.opacity = previous.opacity
  }
  line.name = '자 · ' + measure(line).length + ' px'
  return line
}

export function label(text: string, x: number, y: number, ink: Ink): Layer {
  const ctx = surface(1, 1).getContext('2d')!
  ctx.font = font(ink.size)
  const lines = text.split('\n')
  const w = Math.max(...lines.map((s) => ctx.measureText(s).width)) + 6
  return {
    ...layer('text', { x, y, w, h: ink.size * 1.35 * lines.length }, ink),
    text,
    name: text.split('\n')[0].slice(0, 24),
  }
}
const font = (size: number) => '600 ' + size + 'px system-ui, sans-serif'
type Ctx = CanvasRenderingContext2D
const outlines = new WeakMap<Pt[], Path2D>()
export function inkPath(points: Pt[], size: number, pressure: boolean) {
  const path = new Path2D()
  const pts = getStroke(points, {
    size,
    thinning: pressure ? 0.58 : 0,
    smoothing: 0.57,
    streamline: 0.38,
    simulatePressure: false,
    last: true,
  })
  if (!pts.length) return path
  path.moveTo(pts[0][0], pts[0][1])
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = pts[i],
      next = pts[(i + 1) % pts.length]
    path.quadraticCurveTo(x, y, (next[0] + x) / 2, (next[1] + y) / 2)
  }
  path.closePath()
  return path
}

function patterned({ lineStyle }: Ink) {
  return lineStyle === 'dashed' || lineStyle === 'dotted'
}

function strokeOutline(ctx: Ctx, ink: Ink) {
  if (!patterned(ink)) return ctx.stroke()
  const { lineStyle, size, dashGap = 12 } = ink
  const gap = Number.isFinite(dashGap) ? clamp(Math.round(dashGap), 1, 100) : 12
  const { a, b } = ctx.getTransform()
  ctx.save()
  if (lineStyle === 'dotted' && size * Math.hypot(a, b) <= 1) {
    // WebKit can drop zero-length dashes on hairlines, including in hit-test canvases.
    ctx.lineCap = 'butt'
    ctx.setLineDash([size, gap])
  } else {
    // Each round cap extends half a stroke into the gap. A zero-length dash makes a dot.
    ctx.setLineDash([lineStyle === 'dotted' ? 0 : Math.max(6, size * 2), gap + size])
  }
  ctx.stroke()
  ctx.restore()
}

function paintLine(ctx: Ctx, l: Layer, points: Pt[]) {
  const [sx, sy] = points[0],
    [ex, ey] = points[points.length - 1]
  const length = Math.hypot(ex - sx, ey - sy)
  if (length < 1 && patterned(l)) {
    ctx.arc(sx, sy, l.size / 2, 0, Math.PI * 2)
    ctx.fill()
    return
  }
  ctx.moveTo(sx, sy)
  ctx.lineTo(ex, ey)
  if (l.kind === 'line') return strokeOutline(ctx, l)
  if (patterned(l)) {
    strokeOutline(ctx, l)
    ctx.beginPath()
  }
  const angle = Math.atan2(ey - sy, ex - sx)
  const d = Math.min(length * 0.48, Math.max(18, l.size * 4))
  for (const a of [angle - 0.54, angle + 0.54]) {
    ctx.moveTo(ex, ey)
    ctx.lineTo(ex - d * Math.cos(a), ey - d * Math.sin(a))
  }
  ctx.stroke()
}

function paint(ctx: Ctx, l: Layer, bounds: Pick<Picture, 'width' | 'height'> = ctx.canvas) {
  if (l.hidden) return
  if (l.kind === 'ruler') return drawRuler(ctx, l, bounds)
  // Apply opacity once where the patterned shaft and solid arrowhead overlap.
  const items = l.kind === 'arrow' && l.opacity < 1 && patterned(l) ? [{ ...l, opacity: 1 }] : l.items
  if (items) {
    if (!items.length) return
    if (l.opacity === 1 && !items.some((item) => item.kind === 'eraser')) {
      for (const item of items) paint(ctx, item)
    } else {
      // Erase only the ink on this layer, then composite the result once.
      const ink = scratchContext(ctx.canvas)
      ink.save()
      ink.setTransform(ctx.getTransform())
      for (const item of items) paint(ink, item)
      ink.restore()
      ctx.save()
      ctx.resetTransform()
      ctx.globalAlpha = l.opacity
      ctx.drawImage(ink.canvas, 0, 0)
      ctx.restore()
    }
    return
  }
  ctx.save()
  ctx.globalAlpha = l.opacity
  ctx.translate(l.x + l.w / 2, l.y + l.h / 2)
  ctx.rotate(l.angle)
  if (l.skewX) ctx.transform(1, 0, l.skewX, 1, 0, 0)
  ctx.scale(l.w / l.originalW, l.h / l.originalH)
  const w = l.originalW,
    h = l.originalH
  ctx.translate(-w / 2, -h / 2)
  ctx.fillStyle = ctx.strokeStyle = l.color
  ctx.lineCap = ctx.lineJoin = 'round'
  ctx.lineWidth = l.size
  ctx.beginPath()
  if (l.kind === 'eraser' && l.rectangular) {
    ctx.globalCompositeOperation = 'destination-out'
    ctx.fillRect(0, 0, w, h)
  } else if (l.asset) {
    const image = pictures.get(l.asset)
    if (l.kind === 'mosaic') ctx.imageSmoothingEnabled = false
    if (image) ctx.drawImage(image, 0, 0, w, h)
  } else if (l.kind === 'text') {
    ctx.font = font(l.size)
    ctx.textBaseline = 'top'
    l.text?.split('\n').forEach((line, i) => ctx.fillText(line, 2, i * l.size * 1.35))
  } else if (l.kind === 'rect' || l.kind === 'ellipse') {
    if (l.kind === 'rect') ctx.rect(0, 0, w, h)
    else ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2)
    if (l.fill) ctx.fill()
    else strokeOutline(ctx, l)
  } else if (l.points) {
    const points = l.points
    if (l.kind === 'line' || l.kind === 'arrow') paintLine(ctx, l, points)
    else {
      if (l.kind === 'eraser') ctx.globalCompositeOperation = 'destination-out'
      const path = outlines.get(points) ?? inkPath(points, l.size, l.kind === 'pen' && l.pressure)
      outlines.set(points, path)
      ctx.fill(path)
    }
  }
  ctx.restore()
}

// Check the active layer alone, including any cuts already made in it.
// A box drawn in empty space shouldn't consume an undo step or a sync slot.
export function hasInk(item: Layer, area: Rect) {
  if (item.hidden || item.items?.length === 0) return false
  const tile = surface(Math.min(area.w, 512), Math.min(area.h, 512))
  const ctx = tile.getContext('2d', { willReadFrequently: true })!
  for (let y = 0; y < area.h; y += tile.height) {
    for (let x = 0; x < area.w; x += tile.width) {
      ctx.clearRect(0, 0, tile.width, tile.height)
      ctx.save()
      ctx.translate(-area.x - x, -area.y - y)
      paint(ctx, item)
      ctx.restore()
      const pixels = ctx.getImageData(
        0,
        0,
        Math.min(tile.width, area.w - x),
        Math.min(tile.height, area.h - y),
      ).data
      for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) return true
    }
  }
  return false
}

export function coverBase(base: Picture, area: Rect) {
  const sample = surface(1, 1)
  sample.getContext('2d')!.drawImage(pictures.get(base)!, -area.x, -area.y)
  return { ...layer('rect', area), fill: true, color: pixel(sample, 0, 0), name: '원본 가리기' }
}

export function layerSpan(l: Layer, border = 0) {
  const cos = Math.cos(l.angle),
    sin = Math.sin(l.angle)
  const w = l.w + (border * l.w) / l.originalW,
    h = l.h + (border * l.h) / l.originalH
  const skew = l.skewX ?? 0
  return {
    w: Math.abs(cos) * w + Math.abs(skew * cos - sin) * h,
    h: Math.abs(sin) * w + Math.abs(skew * sin + cos) * h,
  }
}

// Test the painted pixels under the swept brush, including gaps in hollow shapes,
// transparent images and cuts made by later area erasers. Keep the scratch surface
// narrow even when two consecutive pen samples are far apart on a diagonal.
let probe: Ctx | undefined
export function eraseLayers(layers: Layer[], from: Pt, to: Pt, size: number, base: Picture) {
  const dx = to[0] - from[0],
    dy = to[1] - from[1]
  const length = Math.hypot(dx, dy)
  const radius = size / 2
  const x = (from[0] + to[0]) / 2,
    y = (from[1] + to[1]) / 2
  const ctx = (probe ??= surface(1, 1).getContext('2d', { willReadFrequently: true })!)
  const w = Math.ceil(length + size)
  if (ctx.canvas.width < w) ctx.canvas.width = Math.ceil(w / 128) * 128
  if (ctx.canvas.height < size) ctx.canvas.height = size
  const masks: Layer[] = []
  const removed = new Set<Layer>()
  for (let i = layers.length - 1; i >= 0; i--) {
    const l = layers[i]
    if (l.hidden || (l.locked && l.kind !== 'eraser')) continue
    const border = l.kind === 'ellipse' || l.kind === 'rect' ? l.size : 0
    const span = layerSpan(l, border)
    if (
      l.kind !== 'ruler' &&
      (Math.abs(x - l.x - l.w / 2) * 2 > Math.abs(dx) + size + span.w ||
        Math.abs(y - l.y - l.h / 2) * 2 > Math.abs(dy) + size + span.h)
    )
      continue
    if (l.kind === 'eraser') {
      masks.push(l)
      continue
    }
    ctx.clearRect(0, 0, w, size)
    ctx.save()
    ctx.translate(radius, radius)
    ctx.rotate(-Math.atan2(dy, dx))
    ctx.translate(-from[0], -from[1])
    ctx.beginPath()
    ctx.rect(0, 0, base.width, base.height)
    ctx.clip()
    paint(ctx, l, base)
    for (const mask of masks) paint(ctx, mask)
    ctx.restore()
    // Clip once after compositing. Clipping both passes leaves a thin ring of ink.
    ctx.globalCompositeOperation = 'destination-in'
    ctx.beginPath()
    ctx.roundRect(0, 0, length + size, size, radius)
    ctx.fill()
    ctx.globalCompositeOperation = 'source-over'
    const bytes = ctx.getImageData(0, 0, w, size).data
    for (let j = 3; j < bytes.length; j += 4) {
      if (bytes[j]) {
        removed.add(l)
        break
      }
    }
  }
  return removed.size ? layers.filter((l) => !removed.has(l)) : layers
}

// null marks the local author's slot, including any stroke currently being drawn.
export type LayerStack = Array<Layer[] | null>
const scratchPads = new WeakMap<HTMLCanvasElement, HTMLCanvasElement>()
function scratchContext(c: HTMLCanvasElement) {
  let scratch = scratchPads.get(c)
  if (!scratch || scratch.width !== c.width || scratch.height !== c.height) {
    scratch = surface(c.width, c.height)
    scratchPads.set(c, scratch)
  }
  const ink = scratch.getContext('2d')!
  ink.clearRect(0, 0, c.width, c.height)
  return ink
}
export function thumbnail(c: HTMLCanvasElement, item: Layer) {
  const ctx = c.getContext('2d')!
  ctx.clearRect(0, 0, c.width, c.height)
  const scale = Math.min((c.width - 4) / item.w, (c.height - 4) / item.h)
  ctx.save()
  ctx.translate(c.width / 2, c.height / 2)
  ctx.scale(scale, scale)
  if (item.skewX) ctx.transform(1, 0, -item.skewX, 1, 0, 0)
  ctx.rotate(-item.angle)
  ctx.translate(-item.x - item.w / 2, -item.y - item.h / 2)
  paint(ctx, { ...item, hidden: false })
  ctx.restore()
}
export function render(c: HTMLCanvasElement, doc: Doc, original = false, groups: LayerStack = [null]) {
  const { base, layers } = doc
  if (c.width !== base.width) c.width = base.width
  if (c.height !== base.height) c.height = base.height
  const ctx = c.getContext('2d')!
  ctx.clearRect(0, 0, c.width, c.height)
  // Compose each author's edits separately so erasing never removes another person's ink.
  for (const slot of original ? [] : groups) {
    const group = slot ?? layers
    if (!group.length) continue
    if (groups.length === 1 || !group.some((l) => l.kind === 'eraser')) {
      for (const l of group) paint(ctx, l)
      continue
    }
    const ink = scratchContext(c)
    for (const l of group) paint(ink, l)
    ctx.drawImage(ink.canvas, 0, 0)
  }
  ctx.globalCompositeOperation = 'destination-over'
  ctx.drawImage(pictures.get(base)!, 0, 0)
  ctx.globalCompositeOperation = 'source-over'
}
export function exportPng(doc: Doc, groups?: LayerStack, area?: Rect) {
  const c = surface(doc.base.width, doc.base.height)
  render(c, doc, false, groups)
  let output = c
  if (area) {
    const { x, y, w, h } = area
    output = surface(w, h)
    output.getContext('2d')!.drawImage(c, x, y, w, h, 0, 0, w, h)
  }
  return new Promise<Blob>((resolve, reject) =>
    output.toBlob((b) => (b ? resolve(b) : reject(Error('PNG를 만들 수 없습니다.'))), 'image/png'),
  )
}
export function pixel(c: HTMLCanvasElement, x: number, y: number) {
  const [r, g, b] = c
    .getContext('2d')!
    .getImageData(clamp(Math.floor(x), 0, c.width - 1), clamp(Math.floor(y), 0, c.height - 1), 1, 1).data
  return '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')
}
export function extract(c: HTMLCanvasElement, r: Rect, action: 'move' | 'copy' | 'mosaic') {
  const x = clamp(Math.round(r.x), 0, c.width - 1),
    y = clamp(Math.round(r.y), 0, c.height - 1)
  const w = clamp(Math.round(r.x + r.w) - x, 1, c.width - x),
    h = clamp(Math.round(r.y + r.h) - y, 1, c.height - y)
  const target = { x, y, w, h }
  const small = action === 'mosaic' ? 16 : 1
  const patch = surface(w / small, h / small)
  patch.getContext('2d')!.drawImage(c, x, y, w, h, 0, 0, patch.width, patch.height)
  const result: Layer[] = []
  if (action === 'move') {
    const color = pixel(c, x, y)
    result.push({ ...layer('rect', target), fill: true, color, name: '빈자리 배경', locked: true })
  }
  result.push({
    ...layer(action === 'mosaic' ? 'mosaic' : 'image', target),
    name: action === 'mosaic' ? '모자이크' : '선택한 영역',
    asset: picture(patch),
  })
  return result
}
export function flood(c: HTMLCanvasElement, pt: Pt, ink: Ink, tolerance: number) {
  const { width: w, height: h } = c
  const x = Math.floor(pt[0]),
    y = Math.floor(pt[1])
  if (x < 0 || x >= w || y < 0 || y >= h) return
  const buf = c.getContext('2d')!.getImageData(0, 0, w, h).data
  const idx = y * w + x
  const src = buf.subarray(idx * 4, idx * 4 + 4)
  const color = ink.color.match(/[a-f\d]{2}/gi)!.map((v) => parseInt(v, 16))
  const state = new Uint8Array(w * h)
  const stack = new Uint32Array(w * h)
  let head = 0,
    tail = 0,
    left = x,
    right = x,
    top = y,
    bottom = y
  function visit(n: number) {
    if (state[n]) return
    state[n] = 1
    for (let i = 0; i < 4; i++) if (Math.abs(buf[n * 4 + i] - src[i]) > tolerance) return
    state[n] = 2
    stack[tail++] = n
  }
  visit(idx)
  while (head < tail) {
    const n = stack[head++],
      px = n % w,
      py = (n / w) | 0
    left = Math.min(left, px)
    right = Math.max(right, px)
    top = Math.min(top, py)
    bottom = Math.max(bottom, py)
    if (px > 0) visit(n - 1)
    if (px + 1 < w) visit(n + 1)
    if (py > 0) visit(n - w)
    if (py + 1 < h) visit(n + w)
  }
  const fill = surface(right - left + 1, bottom - top + 1)
  const ctx = fill.getContext('2d')!
  const pixels = ctx.createImageData(fill.width, fill.height)
  for (let i = 0; i < tail; i++) {
    const n = stack[i],
      j = ((((n / w) | 0) - top) * fill.width + (n % w) - left) * 4
    pixels.data[j] = color[0]
    pixels.data[j + 1] = color[1]
    pixels.data[j + 2] = color[2]
    pixels.data[j + 3] = 255
  }
  ctx.putImageData(pixels, 0, 0)
  return { ...layer('bucket', { x: left, y: top, w: fill.width, h: fill.height }, ink), asset: picture(fill) }
}
function hit(l: Layer, point: Pt, base: Picture): boolean {
  if (l.hidden || l.locked || l.kind === 'eraser') return false
  if (l.kind === 'ruler') return hitRuler(l, point, base)
  const [x, y] = point
  const dx = x - l.x - l.w / 2,
    dy = y - l.y - l.h / 2
  const v = dy * Math.cos(l.angle) - dx * Math.sin(l.angle)
  const u = dx * Math.cos(l.angle) + dy * Math.sin(l.angle) - (l.skewX ?? 0) * v
  if (l.kind === 'text') return Math.abs(u) <= l.w / 2 && Math.abs(v) <= l.h / 2
  const edge = l.kind === 'rect' || l.kind === 'ellipse' ? l.size / 2 : 0
  if (
    Math.abs(u) > l.w / 2 + (edge * l.w) / l.originalW + 3 ||
    Math.abs(v) > l.h / 2 + (edge * l.h) / l.originalH + 3
  )
    return false
  // A hollow shape, transparent image, or gap between strokes is still background.
  return hasInk(l, { x: Math.floor(x) - 3, y: Math.floor(y) - 3, w: 7, h: 7 })
}

export function pickLayer(layers: Layer[], point: Pt, base: Picture) {
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i]
    if (layer.hidden || layer.locked) continue
    if (!layer.items) {
      if (hit(layer, point, base)) return { layer }
      continue
    }
    if (
      layer.items.some((item) => item.kind === 'eraser') &&
      !hasInk(layer, { x: Math.floor(point[0]) - 3, y: Math.floor(point[1]) - 3, w: 7, h: 7 })
    )
      continue
    for (let j = layer.items.length - 1; j >= 0; j--) {
      const item = layer.items[j]
      if (hit(item, point, base)) return { layer, mark: item }
    }
  }
}
export function layerAssets(layers: Layer[]) {
  return layers.flatMap((l) => (l.items ?? [l]).flatMap((item) => item.asset ?? []))
}
// An image may exist only in a saved undo or redo step. Decode it on first use.
export function preparePictures(doc: Doc) {
  const missing = [...new Set([doc.base, ...layerAssets(doc.layers)])].filter((p) => !pictures.has(p))
  if (missing.length) return hydrate(missing)
}
export async function hydrate(items: (Picture | undefined)[]) {
  await Promise.all(
    items.map(async (p) => {
      if (p && !pictures.has(p)) pictures.set(p, await decode(p.src))
    }),
  )
}
