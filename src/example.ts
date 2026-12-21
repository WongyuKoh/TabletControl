import alpine from './alpine.jpg'
import { decode, defaults, picture, stroke, surface, type Doc, type Pt } from './model'

export const devices = {
  web: { title: '웹', width: 1440, height: 900 },
  phone: { title: '휴대폰', width: 390, height: 844 },
  tablet: { title: '태블릿', width: 1024, height: 1366 },
  desktop: { title: '데스크톱', width: 1440, height: 900 },
  original: { title: '원본 크기', width: 0, height: 0 },
}
export type Device = keyof typeof devices
export async function example(device: Device): Promise<Doc> {
  const mobile = device === 'phone',
    tablet = device === 'tablet'
  const w = mobile ? 780 : tablet ? 1024 : 1440,
    h = mobile ? 1688 : tablet ? 1366 : 900
  const canvas = surface(w, h),
    ctx = canvas.getContext('2d')!
  const [img] = await Promise.all([decode(alpine), document.fonts.load('700 34px "Manrope Variable"')])
  const scale = Math.max(w / img.width, h / img.height)
  ctx.drawImage(
    img,
    (w - img.width * scale) / 2,
    (h - img.height * scale) / 2,
    img.width * scale,
    img.height * scale,
  )
  const shade = ctx.createLinearGradient(0, 0, 0, h)
  shade.addColorStop(0, '#07182755')
  shade.addColorStop(0.36, '#0c182511')
  shade.addColorStop(1, '#00182bc4')
  ctx.fillStyle = shade
  ctx.fillRect(0, 0, w, h)
  const text = (s: string, x: number, y: number, size: number, weight = 600, color = '#fff') => {
    ctx.fillStyle = color
    ctx.font = weight + ' ' + size + 'px "Manrope Variable", sans-serif'
    ctx.fillText(s, x, y)
  }
  const line = (points: number[][], width = 2, color = '#fff') => {
    ctx.beginPath()
    ctx.strokeStyle = color
    ctx.lineWidth = width
    points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)))
    ctx.stroke()
  }
  const pad = mobile ? 52 : 80
  ctx.fillStyle = 'white'
  ctx.fill(
    new Path2D(
      'M' + pad + ' 80 l21 -37 20 37 h-11 l-9 -17 -10 17Z M' + (pad + 33) + ' 51 l6 -11 23 40 h-12 Z',
    ),
  )
  text('Altura', pad + 75, 78, 38, 800)
  if (!mobile && !tablet) {
    const mid = w / 2 - 158
    text('Destinations', mid, 72, 20)
    text('Experiences', mid + 169, 72, 20)
    text('Our story', mid + 331, 72, 20)
    ctx.beginPath()
    ctx.roundRect(w - pad - 156, 36, 156, 56, 28)
    ctx.strokeStyle = 'white'
    ctx.lineWidth = 1.6
    ctx.stroke()
    text('Plan a trip', w - pad - 137, 71, 18)
    line([
      [w - pad - 43, 71],
      [w - pad - 28, 56],
      [w - pad - 28, 69],
    ])
    line([
      [w - pad - 41, 56],
      [w - pad - 28, 56],
    ])
  } else
    for (const y of [51, 64, 77])
      line(
        [
          [w - pad - 48, y],
          [w - pad, y],
        ],
        4,
      )
  line(
    [
      [pad, 121],
      [w - pad, 121],
    ],
    1,
    '#ffffff70',
  )
  const y = h - 292
  const titleSize = mobile ? 126 : 138
  ctx.fillStyle = 'white'
  ctx.font = 'normal ' + titleSize + 'px Georgia, "Times New Roman",serif'
  ctx.fillText('The Alps', pad - 4, y)
  text('Discover the wild heart of Europe.', pad, y + 60, mobile ? 32 : 27, 500)
  const cx = pad + 137,
    cy = y + 158
  ctx.fillStyle = '#fff'
  ctx.beginPath()
  ctx.roundRect(pad, cy - 36, 274, 72, 36)
  ctx.fill()
  text('Explore trips', pad + 37, cy + 9, 25, 700, '#132235')
  line(
    [
      [pad + 205, cy],
      [pad + 236, cy],
      [pad + 224, cy - 12],
    ],
    2.6,
    '#132235',
  )
  line(
    [
      [pad + 236, cy],
      [pad + 224, cy + 12],
    ],
    2.6,
    '#132235',
  )
  if (!mobile) {
    text('01', w - pad - 305, cy + 8, 21)
    line(
      [
        [w - pad - 264, cy],
        [w - pad - 110, cy],
      ],
      2,
      '#ffffff70',
    )
    line(
      [
        [w - pad - 264, cy],
        [w - pad - 222, cy],
      ],
      3,
    )
    text('04', w - pad - 92, cy + 8, 21)
    ctx.beginPath()
    ctx.arc(w - pad - 12, cy, 32, 0, Math.PI * 2)
    ctx.lineWidth = 1.5
    ctx.strokeStyle = '#ffffffbb'
    ctx.stroke()
    line(
      [
        [w - pad - 16, cy - 10],
        [w - pad - 6, cy],
        [w - pad - 16, cy + 10],
      ],
      2.5,
    )
  }
  const circle: Pt[] = Array.from({ length: 92 }, (_, i) => {
    const a = i / 13 - 1.94
    return [
      cx + (173 + i * 0.09) * Math.cos(a),
      cy + 64 * Math.sin(a) - Math.cos(a) * 11 + Math.sin(a * 4) * 2,
      0.37 + Math.sin(a) * 0.12,
    ]
  })
  const arrow: Pt[] = [
    [cx + 380, cy - 124, 0.5],
    [cx + 334, cy - 120, 0.5],
    [cx + 271, cy - 94, 0.45],
    [cx + 226, cy - 56, 0.4],
    [cx + 204, cy - 24, 0.55],
    [cx + 202, cy - 76, 0.4],
    [cx + 202, cy - 76, 0.4],
    [cx + 204, cy - 25, 0.5],
    [cx + 263, cy - 38, 0.36],
  ]
  return {
    base: picture(canvas),
    name: 'Altura · 여행 웹사이트',
    sample: true,
    pristine: true,
    layers: [
      { ...stroke('pen', circle, defaults), name: '버튼 강조' },
      { ...stroke('pen', arrow, defaults), name: '화살표 표시' },
    ],
  }
}
