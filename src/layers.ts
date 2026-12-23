import { clamp, defaults, label, stroke, uid, type Layer, type Rect } from './model'

export function newLayer(layers: Layer[]): Layer {
  const names = new Set(layers.map((l) => l.name))
  let n = 1
  while (names.has('레이어 ' + n)) n++
  return {
    ...defaults,
    id: uid(),
    name: '레이어 ' + n,
    kind: 'drawing',
    items: [],
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    originalW: 1,
    originalH: 1,
    angle: 0,
  }
}

// Marks stay in canvas coordinates, including after moving or rotating a layer.
// Bounds are only for the selection handles. An eraser never enlarges them.
function bounds(items: Layer[]): Rect {
  let x = Infinity,
    y = Infinity,
    right = -Infinity,
    bottom = -Infinity
  for (const item of items) {
    if (item.kind === 'eraser') continue
    const { w, h, angle } = item
    const cx = item.x + w / 2,
      cy = item.y + h / 2
    const cos = Math.abs(Math.cos(angle)),
      sin = Math.abs(Math.sin(angle))
    const edge = item.kind === 'rect' || item.kind === 'ellipse' ? item.size : 0
    const width = w + (w * edge) / item.originalW,
      height = h + (h * edge) / item.originalH
    const rx = (width * cos + height * sin) / 2,
      ry = (height * cos + width * sin) / 2
    x = Math.min(x, cx - rx)
    y = Math.min(y, cy - ry)
    right = Math.max(right, cx + rx)
    bottom = Math.max(bottom, cy + ry)
  }
  return x === Infinity ? { x: 0, y: 0, w: 1, h: 1 } : { x, y, w: right - x, h: bottom - y }
}

export function withItems(parent: Layer, items: Layer[]): Layer {
  const r = bounds(items)
  return {
    ...defaults,
    ...r,
    originalW: r.w,
    originalH: r.h,
    angle: 0,
    kind: 'drawing',
    id: parent.id,
    name: parent.name,
    items,
    locked: parent.locked,
    hidden: parent.hidden,
    opacity: parent.items ? parent.opacity : 1,
  }
}

export function replaceItem(parent: Layer, item: Layer) {
  return withItems(
    parent,
    parent.items!.map((v) => (v.id === item.id ? item : v)),
  )
}

// The original bounds of strokes include padding equal to the brush size.
// Rebuild local points and padding without shifting the path or resetting its scale.
export function resizeInk(item: Layer, size: number): Layer {
  const scaleX = item.w / item.originalW
  const scaleY = item.h / item.originalH
  if (item.kind === 'text' && item.text) {
    const text = label(item.text, item.x, item.y, { ...defaults, size })
    const { originalW, originalH } = text
    return { ...item, size, originalW, originalH, w: originalW * scaleX, h: originalH * scaleY }
  }
  if (
    item.points &&
    (item.kind === 'line' || item.kind === 'arrow' || item.kind === 'pen' || item.kind === 'marker')
  ) {
    const { originalW, originalH, points } = stroke(item.kind, item.points, { ...defaults, size })
    const w = originalW * scaleX,
      h = originalH * scaleY
    return {
      ...item,
      size,
      points,
      originalW,
      originalH,
      w,
      h,
      x: item.x + (item.w - w) / 2,
      y: item.y + (item.h - h) / 2,
    }
  }
  return { ...item, size }
}

export function separateLayer(kind: string) {
  return kind === 'ruler' || kind === 'line' || kind === 'arrow' || kind === 'text'
}

// Preserve the id and position of an existing layer. Old single-object documents
// only need a container when the user first adds a second mark to that object.
export function addMark(layers: Layer[], mark: Layer, targetId?: string) {
  if (separateLayer(mark.kind)) return [...layers, mark]
  const target = layers.find((l) => l.id === targetId)
  if (target?.locked || target?.hidden || target?.kind === 'eraser' || target?.kind === 'ruler') return layers
  if (mark.kind === 'eraser' && (!target || target.items?.length === 0)) return layers
  if (!target) return [...layers, mark]
  const combined = withItems(target, [...(target.items ?? [target]), mark])
  return layers.map((l) => (l === target ? combined : l))
}

// Project pointer travel onto the rotated diagonal. The opposite corner stays
// fixed, even when the initial contact is off-centre in the touch target.
export function scaleFromCorner(item: Layer, corner: string, dx: number, dy: number): Layer {
  const { x, y, w, h, angle } = item
  const u = corner.endsWith('w') ? -w : w
  const v = corner.startsWith('n') ? -h : h
  const ax = u * Math.cos(angle) - v * Math.sin(angle)
  const ay = u * Math.sin(angle) + v * Math.cos(angle)
  const min = Math.min(1, Math.max(0.05, 2 / Math.min(w, h)))
  const scale = clamp(1 + (dx * ax + dy * ay) / (w * w + h * h), min, 25)
  return {
    ...item,
    x: x + ((scale - 1) * (ax - w)) / 2,
    y: y + ((scale - 1) * (ay - h)) / 2,
    w: w * scale,
    h: h * scale,
  }
}

export function transformLayer(source: Layer, next: Layer): Layer {
  if (!source.items) return next
  const a = next.angle - source.angle
  const k = next.w / source.w
  const cos = Math.cos(a) * k,
    sin = Math.sin(a) * k
  const items = source.items.map((item) => {
    const dx = item.x + item.w / 2 - source.x - source.w / 2
    const dy = item.y + item.h / 2 - source.y - source.h / 2
    const w = item.w * k,
      h = item.h * k
    return {
      ...item,
      w,
      h,
      angle: item.angle + a,
      x: next.x + next.w / 2 + dx * cos - dy * sin - w / 2,
      y: next.y + next.h / 2 + dx * sin + dy * cos - h / 2,
    }
  })
  return { ...next, items }
}

export function activeId(layers: Layer[], preferred?: string) {
  return (
    layers.find((l) => l.id === preferred)?.id ??
    [...layers].reverse().find((l) => !l.hidden && !l.locked && l.kind !== 'eraser' && l.kind !== 'ruler')?.id
  )
}
