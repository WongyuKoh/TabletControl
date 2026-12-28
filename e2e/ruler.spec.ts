import { test, expect, type Page } from '@playwright/test'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { resolve } from 'node:path'
import { createHandler } from '../server/relay.mjs'

let server: Server, url: string
test.beforeAll(async () => {
  server = createServer(createHandler({ dist: resolve('dist'), lan: false }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  url = 'http://127.0.0.1:' + (server.address() as { port: number }).port
})
test.afterAll(() => {
  server.close()
})

async function blank(page: Page) {
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  const layers = page.locator('.layer-name')
  const canvas = page.locator('.art canvas')
  await page.goto(url)
  await btn('파일 메뉴').click()
  await btn('빈 화면 만들기').click()
  await expect(layers).toHaveCount(0)

  const point = (x: number, y: number) =>
    canvas.evaluate(
      (c: HTMLCanvasElement, [x, y]) => {
        const r = c.getBoundingClientRect()
        return [r.x + (x * r.width) / c.width, r.y + (y * r.height) / c.height] as const
      },
      [x, y],
    )
  const tap = async (x: number, y: number) => page.touchscreen.tap(...(await point(x, y)))
  async function drag(y: number) {
    await page.mouse.move(...(await point(540, y)))
    await page.mouse.down()
    await page.mouse.move(...(await point(900, y)), { steps: 8 })
    await page.mouse.up()
  }
  const markedRows = (...rows: number[]) =>
    canvas.evaluate((c: HTMLCanvasElement, rows) => {
      const ctx = c.getContext('2d')!
      return rows.map((y) => ctx.getImageData(0, y - 6, c.width, 12).data.some((v) => v < 255))
    }, rows)
  async function measured(px: number) {
    const latest = layers.first()
    await expect(latest).toHaveAttribute('aria-pressed', 'true')
    await expect(latest).toHaveText(/^자 · \d+ px$/)
    const name = (await latest.innerText()).trim()
    expect(Math.abs(Number(name.match(/\d+/)![0]) - px)).toBeLessThanOrEqual(3)
    return name
  }
  return { btn, layers, tap, drag, markedRows, measured, point }
}

test('같은 길이를 두 번 재고 한쪽을 숨긴 채 다른 쪽의 삭제를 취소하고 다시 실행한다', async ({ page }) => {
  const { btn, layers, drag, markedRows, measured } = await blank(page)
  await btn('자').click()
  await drag(300)
  const name = await measured(360)
  await drag(600)
  await expect(layers).toHaveText([name, name])
  await expect(layers.first()).toHaveAttribute('aria-pressed', 'true')
  await expect(layers.last()).toHaveAttribute('aria-pressed', 'false')
  expect(await markedRows(300, 600)).toEqual([true, true])

  await btn(`숨기기 · ${name}`).last().click()
  expect(await markedRows(300, 600)).toEqual([false, true])
  await btn(`삭제 · ${name}`).first().click()
  await expect(layers).toHaveText([name])
  expect(await markedRows(300, 600)).toEqual([false, false])
  await btn('실행 취소').click()
  await expect(layers).toHaveText([name, name])
  expect(await markedRows(300, 600)).toEqual([false, true])
  await btn('다시 실행').click()
  await expect(layers).toHaveText([name])
  expect(await markedRows(300, 600)).toEqual([false, false])
})

test('확대 중 Esc로 첫 점을 취소하고 두 점을 탭하면 원본 대각선 거리가 저장된다', async ({ page }) => {
  const { btn, layers, tap, measured, markedRows } = await blank(page)
  await btn('확대').tap()
  await expect(btn('120%')).toBeVisible()
  await btn('자').tap()
  await tap(540, 300)
  await page.keyboard.press('Escape')
  await expect(layers).toHaveCount(0)
  await tap(600, 360)
  await expect(layers).toHaveCount(0)
  await tap(840, 540)
  const name = await measured(300)
  await btn('화면에 맞추기').tap()
  await expect(layers).toHaveText([name])
  await page.reload()
  await expect(layers).toHaveText([name])
  expect(await markedRows(390, 510)).toEqual([true, true])
})

test('자로 잰 뒤 펜을 누르면 원래 그림 레이어에 이어서 그린다', async ({ page }) => {
  const { btn, layers, drag, markedRows, measured } = await blank(page)
  await btn('레이어 추가').click()
  await drag(300)
  await btn('자').click()
  await drag(450)
  const name = await measured(360)
  await btn('펜').click()
  await drag(600)
  await expect(layers).toHaveText([name, '레이어 1'])
  await expect(btn('레이어 1 선택')).toHaveAttribute('aria-pressed', 'true')
  expect(await markedRows(300, 450, 600)).toEqual([true, true, true])
  await btn('숨기기 · 레이어 1').click()
  expect(await markedRows(300, 450, 600)).toEqual([false, true, false])
})

test('방향 고정과 끝점 조절은 이미지의 픽셀 단위를 유지하고 배경 탭은 선택만 해제한다', async ({ page }) => {
  const { btn, layers, tap, measured, point } = await blank(page)
  await page.keyboard.press('u')
  await btn('가로').tap()
  await tap(360, 280)
  await btn('측정 취소').tap()
  await tap(470, 280)
  await tap(880, 310)
  const first = await measured(410)
  await expect(page.locator('.measurement')).toContainText('세로 0 px')
  await btn('세로').tap()
  await tap(620, 405)
  await tap(670, 645)
  const second = await measured(240)
  await expect(page.locator('.measurement')).toContainText('가로 0 px')
  await btn('선택 · 이동').tap()
  const handles = page.locator('.ruler-handle')
  await expect(handles).toHaveCount(2)
  await page.mouse.move(...(await point(620, 645)))
  await page.mouse.down()
  await page.mouse.move(...(await point(800, 645)), { steps: 6 })
  await page.mouse.up()
  const adjusted = await measured(300)
  await expect(layers).toHaveText([adjusted, first])
  await tap(1000, 430)
  await expect(handles).toHaveCount(0)
  await page.keyboard.press('Delete')
  await expect(layers).toHaveCount(2)
  await btn('실행 취소').tap()
  await expect(layers).toHaveText([second, first])
  await tap(620, 500)
  await expect(handles).toHaveCount(2)
})

test('자의 가로 측정선과 양 끝선은 글자 크기의 6.5% 굵기로 표시한다', async ({ page }) => {
  const { btn, drag, measured } = await blank(page)
  await btn('자').tap()
  await drag(300)
  await measured(360)
  const widths = await page.locator('.art canvas').evaluate((canvas: HTMLCanvasElement) => {
    const ctx = canvas.getContext('2d')!
    // Sum purple coverage across a perpendicular slice, including antialiased edges.
    const weight = (x: number, y: number, w: number, h: number) => {
      const rgba = ctx.getImageData(x, y, w, h).data
      let thickness = 0
      for (let i = 1; i < rgba.length; i += 4) thickness += (255 - rgba[i]) / (255 - 0x44)
      return thickness
    }
    return [weight(585, 294, 1, 12), weight(534, 306, 12, 1), weight(894, 306, 12, 1)]
  })
  for (const width of widths) expect(width).toBeCloseTo(27 * 0.065, 0)
})
