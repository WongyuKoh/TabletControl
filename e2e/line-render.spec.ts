import { test, expect } from '@playwright/test'
import { build } from 'vite'
import type { Ink, LineStyle, Pt } from '../src/model'

// Load the same renderer in both browser engines without starting the editor.
declare const model: typeof import('../src/model')
let source: string
test.beforeAll(async () => {
  const bundle = await build({
    logLevel: 'silent',
    build: { write: false, lib: { entry: 'src/model.ts', name: 'model', formats: ['iife'] } },
  })
  if (!Array.isArray(bundle)) throw Error('렌더링 테스트 번들을 만들 수 없습니다.')
  source = bundle[0].output[0].code
})
test.beforeEach(async ({ page }) => {
  await page.addScriptTag({ content: source })
})

test('굵은 선의 둥근 끝 사이에 지정한 픽셀만큼 빈 공간이 남는다', async ({ page }) => {
  const spans = await page.evaluate(() => {
    const canvas = model.surface(400, 40)
    const base = model.picture(model.surface(400, 40))
    function measure(lineStyle: LineStyle, dashGap?: number) {
      const ink = { ...model.defaults, size: 20, lineStyle, dashGap }
      const line = model.stroke(
        'line',
        [
          [20, 20, 1],
          [380, 20, 1],
        ],
        ink,
      )
      model.render(canvas, { name: '', base, layers: [line] })
      const row = canvas.getContext('2d')!.getImageData(10, 20, 360, 1).data
      const painted = Array.from({ length: 360 }, (_, x) => row[x * 4 + 3] > 127)
      const length = painted.indexOf(false)
      return [length, painted.indexOf(true, length) - length]
    }
    return [measure('dotted'), measure('dashed', 7.6), measure('dotted', 0), measure('dashed', 120)]
  })
  expect(spans).toEqual([
    [20, 12],
    [60, 8],
    [20, 1],
    [60, 100],
  ])
})

test('1px 점선은 원래 크기와 축소된 썸네일 모두에서 점이 남는다', async ({ page }) => {
  const result = await page.evaluate(() => {
    const ink: Ink = { ...model.defaults, size: 1, lineStyle: 'dotted' }
    const points: Pt[] = [
      [20, 40, 1],
      [400, 40, 1],
    ]
    const line = model.stroke('line', points, ink)
    const canvas = model.surface(440, 80)
    canvas.getContext('2d', { willReadFrequently: true })
    const base = model.picture(model.surface(440, 80))
    model.render(canvas, { name: '', base, layers: [line] })
    const mini = model.surface(101, 6)
    model.thumbnail(mini, model.stroke('line', points, { ...ink, size: 4 }))
    function painted(c: HTMLCanvasElement, x: number) {
      const data = c.getContext('2d')!.getImageData(x - 1, c.height / 2 - 1, 2, 2).data
      return data.some((v, i) => i % 4 === 3 && v > 0)
    }
    return [[20, 26, 33].map((x) => painted(canvas, x)), [3, 5, 7].map((x) => painted(mini, x))]
  })
  for (const samples of result) expect(samples).toEqual([true, false, true])
})

test('짧은 선과 한 점도 남고 반투명 화살촉은 끊김이나 진해지는 부분이 없다', async ({ page }) => {
  for (const lineStyle of ['dotted', 'dashed'] as const) {
    const result = await page.evaluate((lineStyle) => {
      const ink = { ...model.defaults, size: 10, lineStyle, dashGap: 30, opacity: 0.5 }
      const start: Pt = [20, 60, 1]
      const short = [0, 1].map((length) =>
        model.hasInk(model.stroke('line', [start, [20 + length, 60, 1]], ink), { x: 19, y: 59, w: 2, h: 2 }),
      )
      const arrow = model.stroke('arrow', [start, [264, 60, 1]], ink)
      const solid = model.stroke(
        'line',
        [
          [20, 100, 1],
          [260, 100, 1],
        ],
        model.defaults,
      )
      const canvas = model.surface(280, 120)
      const base = model.picture(model.surface(280, 120))
      model.render(canvas, { name: '', base, layers: [arrow, solid] })
      const ctx = canvas.getContext('2d')!
      const alpha = (x: number, y: number) => ctx.getImageData(x, y, 1, 1).data[3]
      const heads = [-1, 1].map((side) =>
        Array.from({ length: 35 }, (_, dx) => alpha(264 - dx, 60 + side * dx * 0.6)).every(
          (v) => v === 127 || v === 128,
        ),
      )
      return { short, heads, gap: alpha(50, 60), solid: alpha(50, 100) }
    }, lineStyle)
    expect(result).toEqual({ short: [true, true], heads: [true, true], gap: 0, solid: 255 })
  }
})

test('사각형과 타원의 윤곽선만 바뀌고 내부 채우기에는 테두리가 생기지 않는다', async ({ page }) => {
  for (const kind of ['rect', 'ellipse'] as const) {
    const counts = await page.evaluate((kind) => {
      const canvas = model.surface(240, 160)
      const base = model.picture(model.surface(240, 160))
      function pixels(style: Partial<Ink>) {
        const shape = model.layer(kind, { x: 20, y: 20, w: 200, h: 120 }, { ...model.defaults, ...style })
        model.render(canvas, { name: '', base, layers: [shape] })
        const data = canvas.getContext('2d')!.getImageData(0, 0, 240, 160).data
        return data.filter((v, i) => i % 4 === 3 && v > 127).length
      }
      return {
        solid: pixels({}),
        dashed: pixels({ lineStyle: 'dashed' }),
        dotted: pixels({ lineStyle: 'dotted' }),
        filled: pixels({ fill: true }),
        styledFill: pixels({ fill: true, lineStyle: 'dotted' }),
      }
    }, kind)
    expect(counts.dotted).toBeGreaterThan(0)
    expect(counts.dotted).toBeLessThan(counts.dashed)
    expect(counts.dashed).toBeLessThan(counts.solid)
    expect(counts.styledFill).toBe(counts.filled)
  }
})

test('미리보기와 썸네일, PNG, 선택과 지우개가 같은 점과 여백을 인식한다', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const base = model.picture(model.surface(180, 44))
    const ink: Ink = { ...model.defaults, lineStyle: 'dotted', size: 20, dashGap: 20 }
    const line = model.stroke(
      'line',
      [
        [22, 22, 1],
        [158, 22, 1],
      ],
      ink,
    )
    const doc = { name: '', base, layers: [line] }
    const canvas = model.surface(180, 44)
    const ctx = canvas.getContext('2d')!
    const xs = [22, 42, 62]
    const sample = () => xs.map((x) => ctx.getImageData(x, 22, 1, 1).data[3] > 127)
    model.render(canvas, doc)
    const preview = sample()
    model.thumbnail(canvas, line)
    const thumbnail = sample()
    ctx.clearRect(0, 0, 180, 44)
    ctx.drawImage(await createImageBitmap(await model.exportPng(doc)), 0, 0)
    const points: Pt[] = xs.map((x) => [x, 22, 1])
    const picked = points.map((p) => !!model.pickLayer(doc.layers, p, base))
    const erased = points.map((p) => !model.eraseLayers(doc.layers, p, p, 4, base).length)
    return { preview, thumbnail, png: sample(), picked, erased }
  })
  for (const samples of Object.values(result)) expect(samples).toEqual([true, false, true])
})
