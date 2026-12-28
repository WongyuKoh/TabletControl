import { test, expect, type Page } from '@playwright/test'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { resolve } from 'node:path'
import { createHandler } from '../server/relay.mjs'

let server: Server, tablet: Server, url: string, tabletUrl: string
test.beforeAll(async () => {
  tablet = createServer().listen(0, '127.0.0.1')
  await once(tablet, 'listening')
  const guestPort = (tablet.address() as { port: number }).port
  const handler = createHandler({ dist: resolve('dist'), guestPort, lan: false })
  tablet.on('request', handler)
  tabletUrl = 'http://127.0.0.1:' + guestPort
  server = createServer(handler).listen(0, '127.0.0.1')
  await once(server, 'listening')
  url = 'http://127.0.0.1:' + (server.address() as { port: number }).port
})
test.afterAll(() => {
  server.close()
  tablet.close()
})

async function editor(page: Page) {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const input = (name: string) => page.getByRole('spinbutton', { name: name + ' 입력', exact: true })
  async function set(name: string, value: number) {
    await input(name).fill(String(value))
    await input(name).press('Enter')
    await expect(input(name)).toHaveValue(String(value))
  }
  const canvas = page.locator('.art canvas')
  await page.goto(url)
  await button('파일 메뉴').click()
  await button('빈 화면 만들기').click()
  await expect(page.locator('.layer-name')).toHaveCount(0)
  async function line(y: number) {
    const r = (await canvas.boundingBox())!
    await page.mouse.move(r.x + r.width * 0.15, r.y + r.height * y)
    await page.mouse.down()
    await page.mouse.move(r.x + r.width * 0.85, r.y + r.height * y, { steps: 6 })
    await page.mouse.up()
  }
  async function tap(x: number, y: number) {
    const r = (await canvas.boundingBox())!
    await page.touchscreen.tap(r.x + r.width * x, r.y + r.height * y)
  }
  // Compare contiguous runs of colored pixels in the original image, independent of the viewport zoom.
  function runs(y: number) {
    return canvas.evaluate((c: HTMLCanvasElement, y) => {
      const bytes = c.getContext('2d')!.getImageData(0, Math.round(y * c.height), c.width, 1).data
      const starts: number[] = []
      for (let i = 1; i < c.width; i++) {
        if (bytes[i * 4 + 1] < 190 && bytes[(i - 1) * 4 + 1] >= 190) starts.push(i)
      }
      return starts
    }, y)
  }
  return { button, input, set, line, tap, runs }
}

test('직선·화살표·도형에만 선 옵션이 보이고 간격과 채우기 상태가 도구마다 유지된다', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 })
  const { button, input, set } = await editor(page)
  const group = page.getByRole('group', { name: '선 스타일' })
  await expect(group).toHaveCount(0)
  for (const name of ['직선', '화살표', '사각형', '타원']) {
    await button(name).tap()
    await expect(button('실선')).toHaveAttribute('aria-pressed', 'true')
    await expect(input('점선 간격')).toHaveCount(0)
    await button('파선').tap()
    await expect(input('점선 간격')).toHaveValue('12')
    await set('점선 간격', 23)
    await button('점선 간격 늘리기').tap()
    await button('점선').tap()
    await expect(input('점선 간격')).toHaveValue('24')
    if (name === '사각형' || name === '타원') {
      const fill = page.getByRole('switch', { name: '내부 채우기' })
      await fill.tap()
      await expect(group).toHaveCount(0)
      await fill.tap()
      await expect(button('점선')).toHaveAttribute('aria-pressed', 'true')
      await expect(input('점선 간격')).toHaveValue('24')
    }
  }
  await button('직선').tap()
  await expect(input('점선 간격')).toHaveValue('24')
  await button('실선').tap()
  await expect(input('점선 간격')).toHaveCount(0)
  await button('펜').tap()
  await expect(group).toHaveCount(0)
})

test('직선 레이어 두 개 중 누른 선만 점선으로 바꾸고 재실행 후에도 굵기·간격과 이력을 보존한다', async ({
  page,
}) => {
  const { button, set, line, tap, runs, input } = await editor(page)
  await button('레이어 추가').click()
  await button('직선').click()
  await line(0.3)
  await line(0.7)
  const layers = page.locator('.layer-name')
  await expect(layers).toHaveText(['직선', '직선', '레이어 1'])
  await expect(layers.first()).toHaveAttribute('aria-pressed', 'true')
  const original = await runs(0.7)
  expect(original).toHaveLength(1)
  await button('선택 · 이동').tap()
  await tap(0.5, 0.3)
  await expect(layers.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await button('점선').tap()
  await set('굵기', 14)
  await set('점선 간격', 26)
  const dotted = await runs(0.3)
  expect(dotted.length).toBeGreaterThan(10)
  expect(dotted[2] - dotted[1]).toBeCloseTo(40, 0)
  expect(await runs(0.7)).toEqual(original)
  await page.evaluate(() => window.tabletControlFlush?.())
  await page.reload()
  await expect.poll(() => runs(0.3)).toEqual(dotted)
  await expect(layers.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await button('실행 취소').click()
  expect((await runs(0.3)).length).toBeGreaterThan(dotted.length)
  expect(await runs(0.7)).toEqual(original)
  await button('다시 실행').click()
  expect(await runs(0.3)).toEqual(dotted)
  await button('선택 · 이동').tap()
  await tap(0.15, 0.3)
  await expect(input('점선 간격')).toHaveValue('26')
  await expect(input('굵기')).toHaveValue('14')
  await tap(0.5, 0.7)
  await expect(layers.first()).toHaveAttribute('aria-pressed', 'true')
  await expect(button('실선')).toHaveAttribute('aria-pressed', 'true')
  await expect(input('굵기')).toHaveValue('8')
})

test('텍스트만 선택해 글자 크기를 변경하고 실행 취소하면 원래 크기로 돌아간다', async ({ page }) => {
  const { button, set, tap, input } = await editor(page)
  await button('레이어 추가').click()
  await button('텍스트').tap()
  await set('글자 크기', 32)
  await tap(0.25, 0.4)
  await page.getByLabel('텍스트 내용').fill('화면 제목')
  await button('텍스트 적용').click()
  await expect(page.locator('.layer-name')).toHaveText(['화면 제목', '레이어 1'])
  await expect(button('화면 제목 선택')).toHaveAttribute('aria-pressed', 'true')
  const box = page.locator('.selection')
  await expect(box).toBeVisible()
  const width = (await box.boundingBox())!.width
  await set('글자 크기', 64)
  expect((await box.boundingBox())!.width).toBeGreaterThan(width * 1.75)
  await button('실행 취소').tap()
  await expect(button('화면 제목 선택')).toHaveAttribute('aria-pressed', 'true')
  await expect(input('글자 크기')).toHaveValue('32')
  expect((await box.boundingBox())!.width).toBeCloseTo(width, 0)
})

test('태블릿에서 파선 간격을 수정하면 Mac 캔버스와 저장한 원본 해상도 PNG에도 반영된다', async ({
  page,
  context,
  request,
}) => {
  const { button, line, runs } = await editor(page)
  await button('직선').tap()
  await line(0.5)
  await button('기기 연결').click()
  await button('연결 시작').click()
  await expect(page.locator('.pair')).toBeVisible()
  const { pairKey } = await (await request.get(url + '/api/session')).json()
  const remote = await context.newPage()
  try {
    await remote.goto(tabletUrl + '/#key=' + pairKey)
    const tool = (name: string) => remote.getByRole('button', { name, exact: true })
    await expect(tool('직선 선택')).toBeVisible()
    await tool('선택 · 이동').click()
    await tool('파선').tap()
    const gap = remote.getByRole('spinbutton', { name: '점선 간격 입력' })
    await gap.fill('31')
    await gap.press('Enter')
    await expect
      .poll(async () => {
        const xs = await runs(0.5)
        return xs[2] - xs[1]
      })
      .toBe(55)
    await expect(page.locator('.pair')).toHaveCount(0)
    const downloading = page.waitForEvent('download')
    await button('PNG 저장').click()
    const png = await downloading
    const { readFile } = await import('node:fs/promises')
    const base64 = (await readFile(await png.path())).toString('base64')
    const same = await page.locator('.art canvas').evaluate(async (canvas: HTMLCanvasElement, bytes) => {
      const image = new Image()
      image.src = 'data:image/png;base64,' + bytes
      await image.decode()
      if (image.width !== canvas.width || image.height !== canvas.height) return false
      const copy = document.createElement('canvas')
      copy.width = image.width
      copy.height = image.height
      copy.getContext('2d')!.drawImage(image, 0, 0)
      const row = (c: HTMLCanvasElement) => c.getContext('2d')!.getImageData(0, c.height / 2, c.width, 1).data
      const exported = row(copy)
      return row(canvas).every((v, i) => v === exported[i])
    }, base64)
    expect(same).toBe(true)
  } finally {
    await remote.close()
    const { token } = await (await request.get(url + '/api/session')).json()
    await request.post(url + '/api/session', {
      headers: { Authorization: 'Bearer ' + token },
      data: { enabled: false, autoPaste: false },
    })
  }
})
