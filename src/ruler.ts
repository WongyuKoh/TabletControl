import type { Layer, Pt } from './model'

export type Axis = 'free' | 'horizontal' | 'vertical'
type Bounds = { width: number; height: number }

export function pixelPoint([x, y]: Pt, { width, height }: Bounds): Pt {
  return [Math.max(0, Math.min(width, Math.round(x))), Math.max(0, Math.min(height, Math.round(y))), 0.5]
}

export function constrain(start: Pt, end: Pt, axis: Axis, shift: boolean): Pt {
  if (shift && axis === 'free') {
    axis = Math.abs(end[0] - start[0]) >= Math.abs(end[1] - start[1]) ? 'horizontal' : 'vertical'
  }
  return [axis === 'vertical' ? start[0] : end[0], axis === 'horizontal' ? start[1] : end[1], 0.5]
}

// Rulers are edited by moving their endpoints. Unlike a rotated text layer,
// the label stays upright and the measurement always comes from the line.
export function measure(l: Layer) {
  const [a, b] = l.points!
  const start: Pt = [l.x + a[0], l.y + a[1], 0.5]
  const end: Pt = [l.x + b[0], l.y + b[1], 0.5]
  const dx = b[0] - a[0],
    dy = b[1] - a[1]
  const length = Math.round(Math.hypot(dx, dy))
  return { start, end, dx, dy, length }
}

function layout(l: Layer, bounds: Bounds) {
  const { start, end, dx, dy, length } = measure(l)
  const size = l.size
  const w = size * (2.5 + String(length).length * 0.65)
  const h = size * 1.55
  const midX = (start[0] + end[0]) / 2
  const midY = (start[1] + end[1]) / 2
  // Place the whole badge clear of the line, and flip it near the image edges.
  const scale = (Math.abs(dx) >= Math.abs(dy) ? Math.sign(dx) : Math.sign(dy)) / Math.hypot(dx, dy)
  const nx = dy * scale,
    ny = -dx * scale
  const offset = (Math.abs(nx) * w + Math.abs(ny) * h) / 2 + size * 0.6
  const position = (sign: number) => {
    const left = midX - w / 2 + sign * nx * offset
    const top = midY - h / 2 + sign * ny * offset
    const x = Math.max(0, Math.min(bounds.width - w, left))
    const y = Math.max(0, Math.min(bounds.height - h, top))
    return { x, y, shift: Math.hypot(left - x, top - y) }
  }
  const first = position(1),
    second = position(-1)
  const { x, y } = first.shift <= second.shift ? first : second
  return { start, end, dx, dy, length, x, y, w, h }
}

export function hitRuler(l: Layer, point: Pt, bounds: Bounds) {
  const { start, dx, dy, x, y, w, h } = layout(l, bounds)
  if (point[0] >= x && point[0] <= x + w && point[1] >= y && point[1] <= y + h) return true
  const u = point[0] - start[0],
    v = point[1] - start[1]
  const t = Math.min(1, Math.max(0, (u * dx + v * dy) / (dx * dx + dy * dy)))
  return Math.hypot(u - t * dx, v - t * dy) <= l.size * 0.55
}

export function drawRuler(ctx: CanvasRenderingContext2D, l: Layer, bounds: Bounds) {
  const { start, end, dx, dy, length, x, y, w, h } = layout(l, bounds)
  const size = l.size
  const angle = Math.atan2(dy, dx)
  const tx = Math.sin(angle) * size * 0.43,
    ty = -Math.cos(angle) * size * 0.43
  ctx.save()
  ctx.globalAlpha = l.opacity
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(start[0], start[1])
  ctx.lineTo(end[0], end[1])
  for (const [cx, cy] of [start, end]) {
    ctx.moveTo(cx - tx, cy - ty)
    ctx.lineTo(cx + tx, cy + ty)
  }
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = size * 0.115
  ctx.stroke()
  ctx.strokeStyle = l.color
  ctx.lineWidth = size * 0.065
  ctx.stroke()
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, size * 0.36)
  ctx.fillStyle = l.color
  ctx.fill()
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = size * 0.065
  ctx.stroke()
  ctx.font = '700 ' + size + 'px system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#ffffff'
  ctx.fillText(length + ' px', x + w / 2, y + h / 2, w - 0.7 * size)
  ctx.restore()
}
