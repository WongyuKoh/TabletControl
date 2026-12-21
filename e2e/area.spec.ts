import { test, expect, type Page } from '@playwright/test'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { resolve } from 'node:path'
import { createHandler } from '../server/relay.mjs'

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as { port: number }).port
}
let mac: Server, tablet: Server, url: string, guest: string
test.beforeAll(async () => {
  tablet = createServer()
  const guestPort = await listen(tablet)
  const handler = createHandler({
    dist: resolve('dist'),
    guestPort,
    lan: false,
    origin: undefined,
    displays: undefined,
    preview: undefined,
    paste: undefined,
    pasteText: undefined,
    listPasteTargets: undefined,
  })
  tablet.on('request', handler)
  mac = createServer(handler)
  url = 'http://127.0.0.1:' + (await listen(mac))
  guest = 'http://127.0.0.1:' + guestPort
})
test.afterAll(() => {
  mac.close()
  tablet.close()
})

const red = [255, 83, 94],
  blue = [74, 185, 255],
  white = [255, 255, 255]

async function blank(page: Page, address: string) {
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  const layers = page.locator('.layer-name')
  const canvas = page.locator('.art canvas')
  await page.goto(address)
  await btn('파일 메뉴').click()
  await btn('빈 화면 만들기').click()
  await expect(layers).toHaveCount(0)
  await btn('레이어 추가').click()
  await expect(btn('레이어 1 선택')).toHaveAttribute('aria-pressed', 'true')

  async function drag(x1: number, y1: number, x2: number, y2: number) {
    const { x, y, width, height } = (await canvas.boundingBox())!
    await page.mouse.move(x + x1 * width, y + y1 * height)
    await page.mouse.down()
    await page.mouse.move(x + x2 * width, y + y2 * height, { steps: 8 })
    await page.mouse.up()
  }
  const pixels = (direction: 'vertical' | 'horizontal', position = 0.5) =>
    canvas.evaluate(
      (c: HTMLCanvasElement, { direction, position }) => {
        const ctx = c.getContext('2d')!
        return [0.38, 0.42, 0.5, 0.58, 0.62].map((t) => {
          const [x, y] = direction === 'vertical' ? [position, t] : [t, position]
          return Array.from(ctx.getImageData(c.width * x, c.height * y, 1, 1).data).slice(0, 3)
        })
      },
      { direction, position },
    )
  return { btn, layers, drag, pixels }
}

test('Mac에서 휴지통으로 활성 레이어의 선택 구간만 지우고 되돌린다', async ({ page }) => {
  const { btn, layers, drag, pixels } = await blank(page, url)
  await drag(0.5, 0.25, 0.5, 0.75)
  await btn('레이어 추가').click()
  await btn('#4ab9ff').click()
  await drag(0.5, 0.25, 0.5, 0.75)
  await drag(0.7, 0.25, 0.7, 0.75)
  await btn('영역 선택').click()
  await drag(0.4, 0.4, 0.6, 0.6)
  await expect(layers).toHaveCount(2)
  await expect(btn('레이어 2 선택')).toHaveAttribute('aria-pressed', 'true')
  const intact = [blue, blue, blue, blue, blue]
  expect(await pixels('vertical')).toEqual(intact)

  await btn('선택 영역 삭제').click()
  await expect(layers).toHaveCount(2)
  const cut = [blue, red, red, red, blue]
  expect(await pixels('vertical')).toEqual(cut)
  expect(await pixels('vertical', 0.7)).toEqual(intact)
  await btn('실행 취소').click()
  expect(await pixels('vertical')).toEqual(intact)
  await btn('다시 실행').click()
  expect(await pixels('vertical')).toEqual(cut)
})

test('태블릿에서 역방향 선택과 Esc는 이력을 남기지 않고 Delete는 선택한 구간만 지운다', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 })
  const { btn, layers, drag, pixels } = await blank(page, guest)
  await drag(0.25, 0.5, 0.75, 0.5)
  await btn('영역 선택').tap()
  await drag(0.6, 0.6, 0.4, 0.4)
  await expect(btn('선택 취소')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(btn('선택 영역 삭제')).toBeHidden()
  expect(await pixels('horizontal')).toEqual([red, red, red, red, red])
  await btn('실행 취소').tap()
  expect(await pixels('horizontal')).toEqual([white, white, white, white, white])
  await btn('다시 실행').tap()

  await btn('영역 선택').tap()
  await drag(0.6, 0.6, 0.4, 0.4)
  await expect(btn('선택 영역 삭제')).toBeEnabled()
  await page.keyboard.press('Delete')
  await expect(layers).toHaveCount(1)
  expect(await pixels('horizontal')).toEqual([red, white, white, white, red])
})

test('잠긴 레이어에서는 선택 영역 삭제 버튼과 Delete 키로 획을 지울 수 없다', async ({ page }) => {
  const { btn, layers, drag, pixels } = await blank(page, url)
  await drag(0.5, 0.25, 0.5, 0.75)
  await btn('잠금 · 레이어 1').click()
  await btn('영역 선택').click()
  await drag(0.4, 0.4, 0.6, 0.6)
  await expect(btn('선택 영역 삭제')).toBeDisabled()
  await page.keyboard.press('Delete')
  await expect(layers).toHaveCount(1)
  expect(await pixels('vertical')).toEqual([red, red, red, red, red])
})

test('패널을 접고 확대한 상태에서 화면 끝의 휴지통을 누르고 다시 그린다', async ({ page }) => {
  const { btn, layers, drag, pixels } = await blank(page, url)
  await btn('패널 접기').tap()
  await btn('확대').tap()
  await drag(0.88, 0.3, 0.88, 0.7)
  await page.keyboard.press('m')
  await drag(0.96, 0.92, 0.82, 0.4)
  await expect(btn('선택 영역 삭제')).toBeInViewport({ ratio: 1 })
  await btn('선택 취소').tap()
  expect(await pixels('vertical', 0.88)).toEqual([red, red, red, red, red])
  await drag(0.96, 0.92, 0.82, 0.4)
  await btn('선택 영역 삭제').tap()
  expect(await pixels('vertical', 0.88)).toEqual([red, white, white, white, white])
  await page.keyboard.press('Delete')
  await btn('펜').tap()
  await drag(0.88, 0.45, 0.88, 0.55)
  expect(await pixels('vertical', 0.88)).toEqual([red, white, red, white, white])
  await btn('패널 펼치기').tap()
  await expect(layers).toHaveCount(1)
  await btn('선택 · 이동').tap()
  await btn('선택 레이어 삭제').tap()
  await expect(layers).toHaveCount(0)
  await btn('실행 취소').tap()
  expect(await pixels('vertical', 0.88)).toEqual([red, white, red, white, white])
})

test('원본 화면은 가리기 레이어로 보존하고 이동 복사는 한 번에 취소한다', async ({ page }) => {
  const { btn, layers, drag } = await blank(page, url)
  const picture = await page.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = 480
    c.height = 300
    const ctx = c.getContext('2d')!
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, c.width, c.height)
    ctx.fillStyle = '#ff535e'
    ctx.fillRect(200, 120, 80, 60)
    return c.toDataURL().split(',')[1]
  })
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'source.png', mimeType: 'image/png', buffer: Buffer.from(picture, 'base64') })
  await expect(layers).toHaveCount(0)
  const sample = (x = 240) =>
    page
      .locator('.art canvas')
      .evaluate(
        (c: HTMLCanvasElement, x) =>
          Array.from(c.getContext('2d')!.getImageData(x, 150, 1, 1).data).slice(0, 3),
        x,
      )
  await btn('영역 선택').click()
  await drag(0.36, 0.35, 0.64, 0.65)
  await btn('선택 영역 삭제').click()
  expect(await sample()).toEqual(white)
  await btn('원본 비교').click()
  expect(await sample()).toEqual(red)
  await btn('원본 비교').click()
  await btn('실행 취소').click()
  expect(await sample()).toEqual(red)
  await expect(layers).toHaveCount(0)
  await page.getByRole('switch', { name: '원래 위치에도 남기기' }).click()
  await drag(0.36, 0.35, 0.64, 0.65)
  await drag(0.5, 0.5, 0.8, 0.5)
  await expect(layers).toHaveCount(1)
  expect(await sample()).toEqual(red)
  expect(await sample(384)).toEqual(red)
  await btn('실행 취소').click()
  await expect(layers).toHaveCount(0)
  expect(await sample(384)).toEqual(white)
  // The copied bitmap exists only in redo history when the app reopens.
  await page.reload()
  await btn('다시 실행').click()
  await expect(layers).toHaveCount(1)
  await expect.poll(() => sample(384)).toEqual(red)
  await btn('파일 메뉴').click()
  await btn('빈 화면 만들기').click()
  await expect(page.locator('.filename')).toContainText('새 디자인')
  expect(await sample(384)).toEqual(white)
  await page.reload()
  await btn('실행 취소').click()
  await expect(page.locator('.filename')).toContainText('source.png')
  await expect.poll(() => sample(384)).toEqual(red)
})

test('태블릿에서 삭제한 사각형을 Mac에 동기화하고 새로고침 후에도 보존한다', async ({
  page,
  context,
  request,
}) => {
  const { btn, drag, pixels } = await blank(page, url)
  await drag(0.25, 0.5, 0.75, 0.5)
  await btn('기기 연결').click()
  await btn('연결 시작').click()
  await expect(page.locator('.pair')).toBeVisible()
  const { pairKey } = await (await request.get(url + '/api/session')).json()
  const remote = await context.newPage()
  await remote.goto(guest + '/#key=' + pairKey)
  const tool = (name: string) => remote.getByRole('button', { name, exact: true })
  await expect(tool('레이어 1 선택')).toHaveAttribute('aria-pressed', 'true')
  await tool('영역 선택').click()
  const r = (await remote.locator('.art canvas').boundingBox())!
  await remote.mouse.move(r.x + 0.4 * r.width, r.y + 0.4 * r.height)
  await remote.mouse.down()
  await remote.mouse.move(r.x + 0.6 * r.width, r.y + 0.6 * r.height)
  await remote.mouse.up()
  await tool('선택 영역 삭제').tap()
  const cut = [red, white, white, white, red]
  await expect.poll(() => pixels('horizontal')).toEqual(cut)
  await btn('실행 취소').click()
  expect(await pixels('horizontal')).toEqual([red, red, red, red, red])
  await btn('다시 실행').click()
  await btn('파일 메뉴').click()
  await expect(page.getByText(/마지막 작업 하나가 자동 저장됩니다/)).toBeVisible()
  await remote.close()
  await page.reload()
  await expect.poll(() => pixels('horizontal')).toEqual(cut)
  await btn('기기 연결').click()
  await btn('연결 해제').click()
})

test('다른 레이어에 그린 뒤에도 선택 영역 삭제만 취소하고 다시 적용한다', async ({ page }) => {
  const { btn, drag, pixels } = await blank(page, url)
  await drag(0.25, 0.5, 0.75, 0.5)
  await btn('영역 선택').tap()
  await drag(0.4, 0.4, 0.6, 0.6)
  await btn('선택 영역 삭제').tap()
  await btn('레이어 추가').tap()
  await btn('#4ab9ff').tap()
  await drag(0.5, 0.25, 0.5, 0.75)
  await btn('레이어 1 선택').tap()
  await btn('실행 취소').tap()
  expect(await pixels('horizontal')).toEqual([red, red, blue, red, red])
  await btn('레이어 2 선택').tap()
  await drag(0.7, 0.25, 0.7, 0.75)
  await btn('레이어 1 선택').tap()
  await page.keyboard.press('Control+y')
  expect(await pixels('horizontal')).toEqual([red, white, blue, white, red])
  expect(await pixels('vertical', 0.7)).toEqual([blue, blue, blue, blue, blue])
})

test('Mac에서 선택한 레이어만 되돌리면 태블릿의 다른 레이어와 다시 실행 기록이 남는다', async ({
  page,
  context,
  request,
}) => {
  const { btn, drag, pixels } = await blank(page, url)
  await drag(0.25, 0.5, 0.75, 0.5)
  await btn('레이어 추가').click()
  await btn('레이어 1 선택').click()
  await btn('기기 연결').click()
  await btn('연결 시작').click()
  await expect(page.locator('.pair')).toBeVisible()
  const { pairKey } = await (await request.get(url + '/api/session')).json()
  const tablet = await context.newPage()
  await tablet.goto(guest + '/#key=' + pairKey)
  const tool = (name: string) => tablet.getByRole('button', { name, exact: true })
  await tool('레이어 2 선택').tap()
  await tool('#4ab9ff').tap()
  const art = tablet.locator('.art canvas')
  const r = (await art.boundingBox())!
  const mark = async (x: number) => {
    await tablet.mouse.move(r.x + r.width * x, r.y + r.height * 0.25)
    await tablet.mouse.down()
    await tablet.mouse.move(r.x + r.width * x, r.y + r.height * 0.75, { steps: 8 })
    await tablet.mouse.up()
  }
  await mark(0.5)
  await expect.poll(() => pixels('horizontal')).toEqual([red, red, blue, red, red])
  await expect(page.locator('.layer-name canvas')).toHaveCount(2)
  await expect(btn('레이어 1 선택')).toHaveAttribute('aria-pressed', 'true')
  await btn('실행 취소').click()
  const sample = () =>
    art.evaluate((c: HTMLCanvasElement) => {
      const ctx = c.getContext('2d')!
      return [0.4, 0.5, 0.6].map((x) =>
        Array.from(ctx.getImageData(c.width * x, c.height / 2, 1, 1).data).slice(0, 3),
      )
    })
  await expect.poll(sample).toEqual([white, blue, white])
  await expect(tool('레이어 2 선택')).toHaveAttribute('aria-pressed', 'true')
  await mark(0.6)
  await expect.poll(() => pixels('vertical', 0.6)).toEqual([blue, blue, blue, blue, blue])
  await btn('다시 실행').click()
  await expect.poll(sample).toEqual([red, blue, blue])
  await tablet.close()
  await btn('기기 연결').click()
  await btn('연결 해제').click()
})
