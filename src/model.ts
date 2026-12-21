import { getStroke } from 'perfect-freehand'

export const titles = {
  select: '선택 · 이동',
  region: '영역 옮기기',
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
export type Pt = [number, number, number]
export type Rect = { x: number; y: number; w: number; h: number }
export type Ink = { color: string; size: number; opacity: number; fill: boolean; pressure: boolean }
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
    points?: Pt[]
    text?: string
    asset?: Picture
    angle: number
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
function paint(ctx: Ctx, l: Layer) {
  if (l.hidden) return
  if (l.items) {
    if (!l.items.length) return
    if (l.opacity === 1 && !l.items.some((item) => item.kind === 'eraser')) {
      for (const item of l.items) paint(ctx, item)
    } else {
      // Erase only the ink on this layer, then composite the result once.
      const ink = scratchContext(ctx.canvas)
      ink.save()
      ink.setTransform(ctx.getTransform())
      for (const item of l.items) paint(ink, item)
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
  ctx.scale(l.w / l.originalW, l.h / l.originalH)
  const w = l.originalW,
    h = l.originalH
  ctx.translate(-w / 2, -h / 2)
  ctx.fillStyle = ctx.strokeStyle = l.color
  ctx.lineCap = ctx.lineJoin = 'round'
  ctx.lineWidth = l.size
  ctx.beginPath()
  if (l.asset) {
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
    else ctx.stroke()
  } else if (l.points) {
    const points = l.points
    if (l.kind === 'line' || l.kind === 'arrow') {
      const [sx, sy] = points[0],
        [ex, ey] = points[points.length - 1]
      ctx.moveTo(sx, sy)
      ctx.lineTo(ex, ey)
      if (l.kind === 'arrow') {
        const angle = Math.atan2(ey - sy, ex - sx)
        const d = Math.min(Math.hypot(ex - sx, ey - sy) * 0.48, Math.max(18, l.size * 4))
        for (const a of [angle - 0.54, angle + 0.54]) {
          ctx.moveTo(ex, ey)
          ctx.lineTo(ex - d * Math.cos(a), ey - d * Math.sin(a))
        }
      }
      ctx.stroke()
    } else {
      if (l.kind === 'eraser') ctx.globalCompositeOperation = 'destination-out'
      const path = outlines.get(points) ?? inkPath(points, l.size, l.kind === 'pen' && l.pressure)
      outlines.set(points, path)
      ctx.fill(path)
    }
  }
  ctx.restore()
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
export function exportPng(doc: Doc, groups?: LayerStack) {
  const c = surface(doc.base.width, doc.base.height)
  render(c, doc, false, groups)
  return new Promise<Blob>((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(Error('PNG를 만들 수 없습니다.'))), 'image/png'),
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
export function hit(l: Layer, [x, y]: Pt): boolean {
  if (l.hidden || l.locked || l.kind === 'eraser') return false
  if (l.items) return l.items.some((item) => hit(item, [x, y, 0.5]))
  const dx = x - l.x - l.w / 2,
    dy = y - l.y - l.h / 2
  const u = (dx * Math.cos(l.angle) + dy * Math.sin(l.angle)) / l.w + 0.5
  const v = (dy * Math.cos(l.angle) - dx * Math.sin(l.angle)) / l.h + 0.5
  if (u < 0 || u > 1 || v < 0 || v > 1) return false
  if (l.points && l.kind !== 'arrow' && l.kind !== 'line') {
    return l.points.some((p) => Math.hypot(p[0] - u * l.originalW, p[1] - v * l.originalH) < l.size + 8)
  }
  return true
}
function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('tabletcontrol-studio', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('work')
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
}
export async function save(doc: Doc, syncedLayer?: string, workKey = 'current') {
  const db = await database()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('work', 'readwrite')
    tx.objectStore('work').put({ ...doc, syncedLayer }, workKey)
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
    db.close()
  })
}
export function layerAssets(layers: Layer[]) {
  return layers.flatMap((l) => (l.items ?? [l]).flatMap((item) => item.asset ?? []))
}
export async function restore(workKey = 'current') {
  const db = await database()
  const doc = await new Promise<Doc | undefined>((resolve, reject) => {
    const read = db.transaction('work').objectStore('work').get(workKey)
    read.onsuccess = () => resolve(read.result)
    read.onerror = () => reject(read.error)
    db.close()
  })
  if (doc) await hydrate([doc.base, ...layerAssets(doc.layers)])
  return doc
}
export async function hydrate(items: (Picture | undefined)[]) {
  await Promise.all(
    items.map(async (p) => {
      if (p && !pictures.has(p)) pictures.set(p, await decode(p.src))
    }),
  )
}
