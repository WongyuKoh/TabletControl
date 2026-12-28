import { clamp, defaults, label, layerSpan, stroke, uid, type Layer, type Rect } from './model'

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
    const { w, h } = item
    const cx = item.x + w / 2,
      cy = item.y + h / 2
    const edge = item.kind === 'rect' || item.kind === 'ellipse' ? item.size : 0
    const span = layerSpan(item, edge)
    const rx = span.w / 2,
      ry = span.h / 2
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

// Project onto a diagonal for a corner or one local axis for a side.
// Moving the centre by half the change keeps the opposite handle fixed.
export function resizeFromHandle(
  item: Rect & { angle?: number; skewX?: number },
  handle: string,
  dx: number,
  dy: number,
): Rect {
  const { x, y, w, h, angle = 0, skewX = 0 } = item
  const u = handle.includes('w') ? -w : handle.includes('e') ? w : 0
  const v = handle.includes('n') ? -h : handle.includes('s') ? h : 0
  const ax = (u + v * skewX) * Math.cos(angle) - v * Math.sin(angle)
  const ay = (u + v * skewX) * Math.sin(angle) + v * Math.cos(angle)
  const min = Math.min(1, Math.max(0.05, u ? 2 / w : 0, v ? 2 / h : 0))
  const scale = clamp(1 + (dx * ax + dy * ay) / (ax * ax + ay * ay), min, 25)
  const dw = u ? w * (scale - 1) : 0
  const dh = v ? h * (scale - 1) : 0
  return {
    x: x + ((scale - 1) * ax - dw) / 2,
    y: y + ((scale - 1) * ay - dh) / 2,
    w: w + dw,
    h: h + dh,
  }
}

export function transformLayer(source: Layer, next: Layer): Layer {
  if (!source.items) return next
  const a = next.angle - source.angle
  const sx = next.w / source.w,
    sy = next.h / source.h
  const cos = Math.cos(source.angle),
    sin = Math.sin(source.angle)
  const nextCos = Math.cos(next.angle),
    nextSin = Math.sin(next.angle)
  const items = source.items.map((item) => {
    const dx = item.x + item.w / 2 - source.x - source.w / 2
    const dy = item.y + item.h / 2 - source.y - source.h / 2
    // Marks are stored in canvas coordinates. Stretch their positions in
    // the layer's own axes, including cuts made with the eraser.
    const u = (dx * cos + dy * sin) * sx
    const v = (dy * cos - dx * sin) * sy
    let w = item.w * sx,
      h = item.h * sy
    let angle = item.angle + a,
      skewX = item.skewX
    // Adding ink after a rotation puts differently oriented marks in the same
    // layer. Decompose the two stretched axes so the whole drawing stays aligned.
    const relative = item.angle - source.angle
    if (relative && Math.abs(sx - sy) > 1e-10) {
      const c = Math.cos(relative),
        s = Math.sin(relative)
      const length = Math.hypot(c * sx, s * sy)
      const det = sx * sy
      w = item.w * length
      h = (item.h * det) / length
      angle = next.angle + Math.atan2(s * sy, c * sx)
      skewX = ((skewX ?? 0) * length * length + c * s * (sy * sy - sx * sx)) / det
      if (Math.abs(skewX) < 1e-10) skewX = undefined
    }
    return {
      ...item,
      w,
      h,
      angle,
      skewX,
      x: next.x + next.w / 2 + u * nextCos - v * nextSin - w / 2,
      y: next.y + next.h / 2 + u * nextSin + v * nextCos - h / 2,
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
