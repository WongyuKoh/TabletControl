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

test('복사 버튼으로 선택 영역을 보관하고 확대한 화면에서 길게 누른 위치에 한 번만 붙인다', async ({
  page,
}) => {
  const { btn, layers, drag, pixels } = await blank(page, guest)
  await drag(0.3, 0.25, 0.3, 0.75)
  await btn('영역 선택').tap()
  await drag(0.2, 0.4, 0.4, 0.6)
  await expect(btn('붙여넣기')).toBeDisabled()
  await btn('선택 영역 복사').tap()
  await expect(layers).toHaveCount(1)
  await expect(btn('붙여넣기')).toBeEnabled()
  await btn('확대').tap()
  const canvas = page.locator('.art canvas')
  const r = (await canvas.boundingBox())!
  const menu = btn('여기에 붙여넣기')
  await page.mouse.move(r.x + 0.7 * r.width, r.y + 0.5 * r.height)
  await page.mouse.down()
  await page.mouse.move(r.x + 0.7 * r.width + 4, r.y + 0.5 * r.height)
  await expect(menu).toBeInViewport({ ratio: 1 })
  await page.mouse.up()
  await expect(menu).toBeVisible()
  await expect(layers).toHaveCount(1)
  await menu.tap()
  await expect(layers).toHaveCount(2)
  await expect(menu).toHaveCount(0)
  expect(await pixels('vertical', 0.3)).toEqual([red, red, red, red, red])
  expect(await pixels('vertical', 0.7)).toEqual([white, red, red, red, white])
  await btn('실행 취소').tap()
  expect(await pixels('vertical', 0.7)).toEqual([white, white, white, white, white])
  await btn('다시 실행').tap()
  expect(await pixels('vertical', 0.7)).toEqual([white, red, red, red, white])
})

test('레이어 복사 후 선택을 풀어도 버튼과 단축키로 각각 붙여넣고 원본과 따로 편집한다', async ({ page }) => {
  const { btn, layers, drag, pixels } = await blank(page, url)
  await drag(0.3, 0.25, 0.3, 0.75)
  await btn('선택 · 이동').tap()
  await btn('선택 레이어 복사').tap()
  await page.keyboard.press('Escape')
  await expect(btn('선택 레이어 복사')).toHaveCount(0)
  await btn('붙여넣기').tap()
  await expect(layers).toHaveCount(2)
  await btn('#4ab9ff').tap()
  expect(await pixels('vertical', 0.3)).toEqual([red, red, red, red, red])
  await page.keyboard.press('Control+v')
  await expect(layers).toHaveCount(3)
  await expect(btn('#ff535e')).toHaveAttribute('aria-pressed', 'true')
  await btn('실행 취소').tap()
  await expect(layers).toHaveCount(2)
  await btn('텍스트').tap()
  await page.locator('.art canvas').tap()
  await page.getByLabel('텍스트 내용').fill('복사할 글자')
  await btn('텍스트 적용').tap()
  await btn('선택 텍스트 복사').tap()
  await btn('붙여넣기').tap()
  await btn('텍스트 수정').tap()
  await expect(page.getByLabel('텍스트 내용')).toHaveValue('복사할 글자')
  await page.getByLabel('텍스트 내용').fill('새 글자')
  await btn('텍스트 적용').tap()
  await expect(layers).toHaveCount(4)
  await expect(btn('복사할 글자 선택')).toBeVisible()
  await expect(btn('새 글자 선택')).toBeVisible()
})

test('길게 누르기는 손가락을 떼도 유지되고 두 손가락 확대와 드래그에서는 사라진다 @cdp', async ({ page }) => {
  const { btn, drag, layers } = await blank(page, url)
  await drag(0.4, 0.25, 0.4, 0.75)
  await btn('영역 선택').tap()
  await drag(0.25, 0.28, 0.55, 0.72)
  await page.keyboard.press('Control+c')
  const cdp = await page.context().newCDPSession(page)
  const box = (await page.locator('.art canvas').boundingBox())!
  const point = { x: box.x + box.width * 0.95, y: box.y + box.height * 0.23 }
  const menu = btn('여기에 붙여넣기')
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
  await expect(menu).toBeInViewport({ ratio: 1 })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(btn('선택 영역 복사')).toBeVisible()
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [point, { ...point, x: point.x - 100 }],
  })
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [point, { ...point, x: point.x - 140 }],
  })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(page.locator('.number')).not.toHaveText('100%')
  await page.waitForTimeout(580)
  await expect(menu).toBeHidden()
  await expect(layers).toHaveCount(1)
  await btn('화면에 맞추기').click()
  await drag(0.73, 0.25, 0.94, 0.7)
  await expect(btn('선택 영역 복사')).toBeInViewport({ ratio: 1 })
  await btn('붙여넣기').tap()
  await expect(layers).toHaveCount(2)
})

test('스포이트를 누른 채 움직이면 보이는 색을 미리 보고 놓은 곳의 색을 도구와 선택 항목에 적용한다', async ({
  page,
}) => {
  const { btn, layers, drag } = await blank(page, url)
  await btn('#4ab9ff').tap()
  await drag(0.25, 0.22, 0.25, 0.75)
  const canvas = page.locator('.art canvas')
  const r = (await canvas.boundingBox())!
  const picker = btn('화면에서 색상 선택')
  await btn('화살표').tap()
  await picker.tap()
  await page.mouse.move(r.x + r.width * 0.6, r.y + r.height * 0.5)
  await page.mouse.down()
  await expect(page.locator('.color-sample')).toHaveText('#FFFFFF')
  await page.mouse.move(r.x + r.width * 0.25, r.y + r.height * 0.5)
  await expect(page.locator('.color-sample')).toHaveText('#4AB9FF')
  await page.mouse.up()
  await expect(btn('화살표')).toHaveAttribute('aria-pressed', 'true')
  await expect(btn('#4ab9ff')).toHaveAttribute('aria-pressed', 'true')
  await expect(layers).toHaveCount(1)
  await drag(0.45, 0.25, 0.75, 0.75)
  await btn('선택 · 이동').tap()
  await picker.tap()
  await page.touchscreen.tap(r.x + r.width * 0.82, r.y + r.height * 0.25)
  await expect(btn('#ffffff')).toHaveAttribute('aria-pressed', 'true')
  await expect(layers).toHaveCount(2)
  await btn('실행 취소').tap()
  await expect(btn('#4ab9ff')).toHaveAttribute('aria-pressed', 'true')
  await btn('펜').tap()
  await btn('스포이트').tap()
  await page.keyboard.press('Escape')
  await expect(btn('펜')).toHaveAttribute('aria-pressed', 'true')
  await expect(btn('#4ab9ff')).toHaveAttribute('aria-pressed', 'true')
})

async function pull(page: Page, selector: string, dx: number, dy: number) {
  const r = (await page.locator(selector).boundingBox())!
  const x = r.x + r.width / 2,
    y = r.y + r.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 5 })
  await page.mouse.up()
}

test('영역을 처음 선택하자마자 가로만 늘리고 한 번에 되돌린다', async ({ page }) => {
  const { btn, layers, drag } = await blank(page, url)
  await drag(0.5, 0.24, 0.5, 0.74)
  await btn('영역 선택').tap()
  await drag(0.3, 0.3, 0.7, 0.7)
  const area = page.locator('.marquee')
  await expect(area.locator('i[data-handle="scale"]')).toHaveCount(8)
  const before = (await area.boundingBox())!
  const east = '.marquee [data-edge="e"]'
  await page.locator(east).tap()
  await expect(layers).toHaveCount(1)
  await expect(btn('선택 영역 삭제')).toBeVisible()
  await pull(page, east, 0, 38)
  await expect(layers).toHaveCount(1)
  await pull(page, east, 58, 24)
  const selection = page.locator('.selection')
  await expect(selection).toBeVisible()
  const after = (await selection.boundingBox())!
  expect(after.x).toBeCloseTo(before.x, 0)
  expect(after.y).toBeCloseTo(before.y, 0)
  expect(after.height).toBeCloseTo(before.height, 0)
  expect(after.width - before.width).toBeCloseTo(58, 0)
  await expect(layers).toHaveCount(3)
  await expect(btn('선택한 영역 선택')).toHaveAttribute('aria-pressed', 'true')
  await btn('실행 취소').tap()
  await expect(layers).toHaveCount(1)
  await btn('다시 실행').tap()
  await expect(layers).toHaveCount(3)
  expect((await selection.boundingBox())!.width).toBeCloseTo(after.width, 0)
})

test('변 가운데를 끌면 반대쪽 변을 고정해 한 축만 바꾸고, 여러 획의 위치도 함께 조절한다', async ({
  page,
}) => {
  const { btn, drag, layers } = await blank(page, url)
  await drag(0.35, 0.3, 0.35, 0.7)
  await drag(0.65, 0.3, 0.65, 0.7)
  await btn('선택 · 이동').tap()
  const selection = page.locator('.selection')
  await expect(selection.locator('[data-edge]')).toHaveCount(4)
  const before = (await selection.boundingBox())!
  const inkBounds = () =>
    page.locator('.art canvas').evaluate((c: HTMLCanvasElement) => {
      const ctx = c.getContext('2d')!
      const pixels = ctx.getImageData(0, 0, c.width, c.height).data
      let left = c.width,
        right = 0,
        top = c.height,
        bottom = 0
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 1] > 160) continue
        const x = (i / 4) % c.width,
          y = Math.floor(i / 4 / c.width)
        left = Math.min(left, x)
        right = Math.max(right, x)
        top = Math.min(top, y)
        bottom = Math.max(bottom, y)
      }
      const zoom = c.getBoundingClientRect().width / c.width
      return { width: (right - left) * zoom, height: (bottom - top) * zoom }
    })
  const ink = await inkBounds()
  for (const side of ['w', 'e', 'n', 's']) {
    const horizontal = side === 'w' || side === 'e'
    const delta = side === 'w' || side === 's' ? 38 : -38
    await pull(page, '[data-edge="' + side + '"]', horizontal ? delta : 13, horizontal ? 17 : delta)
    const after = (await selection.boundingBox())!
    expect(after.x - before.x).toBeCloseTo(side === 'w' ? delta : 0, 0)
    expect(after.y - before.y).toBeCloseTo(side === 'n' ? delta : 0, 0)
    expect(after.width - before.width).toBeCloseTo(horizontal ? -38 : 0, 0)
    expect(after.height - before.height).toBeCloseTo(horizontal ? 0 : 38, 0)
    const painted = await inkBounds()
    expect(Math.abs(painted.width - (ink.width * after.width) / before.width)).toBeLessThan(2)
    expect(Math.abs(painted.height - (ink.height * after.height) / before.height)).toBeLessThan(2)
    await expect(layers).toHaveCount(1)
    await btn('실행 취소').tap()
  }
})

test('네 모서리에서 반대쪽을 고정해 비율대로 확대하고 회전 후에도 같은 방식으로 줄인다', async ({ page }) => {
  const { btn, drag, layers } = await blank(page, url)
  await btn('사각형').tap()
  await drag(0.36, 0.36, 0.62, 0.6)
  await btn('선택 · 이동').tap()
  const selection = page.locator('.selection')
  async function center(selector: string) {
    const box = (await selection.locator(selector).boundingBox())!
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  const corner = (key: string) => center('[data-corner="' + key + '"]')
  async function resize(key: string, opposite: string, ratio: number) {
    const from = await corner(key),
      fixed = await corner(opposite)
    const x = fixed.x + (from.x - fixed.x) * ratio,
      y = fixed.y + (from.y - fixed.y) * ratio
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(x, y, { steps: 6 })
    await page.mouse.up()
    const after = await corner(opposite),
      moved = await corner(key)
    expect(Math.hypot(fixed.x - after.x, fixed.y - after.y)).toBeLessThan(2)
    expect(Math.hypot(x - moved.x, y - moved.y)).toBeLessThan(3)
    await expect(layers).toHaveCount(1)
  }
  const initial = (await selection.boundingBox())!
  for (const [key, other] of [
    ['nw', 'se'],
    ['ne', 'sw'],
    ['sw', 'ne'],
    ['se', 'nw'],
  ]) {
    await resize(key, other, 1.25)
    const box = (await selection.boundingBox())!
    expect(box.width / box.height).toBeCloseTo(initial.width / initial.height, 1)
    await btn('실행 취소').tap()
    expect((await selection.boundingBox())!.width).toBeCloseTo(initial.width, 0)
  }
  const turn = await center('.rotate')
  await page.mouse.move(turn.x, turn.y)
  await page.mouse.down()
  await page.mouse.move(turn.x + 60, turn.y + 26, { steps: 5 })
  await page.mouse.up()
  await resize('ne', 'sw', 0.72)
  const left = await center('[data-edge="w"]')
  const right = await center('[data-edge="e"]')
  await pull(page, '[data-edge="e"]', (right.x - left.x) * 0.2, (right.y - left.y) * 0.2)
  const fixed = await center('[data-edge="w"]')
  expect(Math.hypot(left.x - fixed.x, left.y - fixed.y)).toBeLessThan(2)
  const moved = await center('[data-edge="e"]')
  expect(
    Math.hypot(moved.x - fixed.x, moved.y - fixed.y) / Math.hypot(right.x - left.x, right.y - left.y),
  ).toBeCloseTo(1.2, 1)
  const handle = await center('.scale')
  const before = (await selection.boundingBox())!
  await page.mouse.move(handle.x, handle.y)
  await page.mouse.down()
  await page.mouse.move(handle.x + 22, handle.y + 28, { steps: 5 })
  await page.mouse.up()
  const after = (await selection.boundingBox())!
  expect(after.width).toBeGreaterThan(before.width)
  expect(after.x + after.width / 2).toBeCloseTo(before.x + before.width / 2, 0)
  expect(after.y + after.height / 2).toBeCloseTo(before.y + before.height / 2, 0)
})

test('레이어 이름을 누르면 펜을 유지하면서 곧바로 크기를 바꿀 수 있다', async ({ page }) => {
  const { btn, drag, layers } = await blank(page, url)
  await drag(0.3, 0.35, 0.6, 0.65)
  await btn('레이어 추가').tap()
  await btn('레이어 1 선택').tap()
  const selection = page.locator('.selection')
  await expect(selection.locator('i[data-handle="scale"]')).toHaveCount(8)
  await expect(btn('펜')).toHaveAttribute('aria-pressed', 'true')
  const before = (await selection.boundingBox())!
  await pull(page, '[data-edge="s"]', 20, 40)
  const after = (await selection.boundingBox())!
  expect(after.height - before.height).toBeCloseTo(40, 0)
  expect(after.width).toBeCloseTo(before.width, 0)
  await expect(btn('레이어 1 선택')).toHaveAttribute('aria-pressed', 'true')
  await expect(layers).toHaveCount(2)
  await btn('실행 취소').tap()
  expect((await selection.boundingBox())!.height).toBeCloseTo(before.height, 0)
  await btn('펜').tap()
  await btn('레이어 1 선택').tap()
  await drag(0.43, 0.41, 0.43, 0.59)
  await expect(btn('펜')).toHaveAttribute('aria-pressed', 'true')
  await expect(selection).toHaveCount(0)
})

test('첫 선택의 모서리를 손가락으로 조절하고 취소하면 레이어가 남지 않는다 @cdp', async ({ page }) => {
  const { btn, drag, layers } = await blank(page, url)
  await btn('영역 선택').tap()
  await page.getByRole('switch', { name: '원래 위치에도 남기기' }).tap()
  await drag(0.28, 0.27, 0.6, 0.62)
  const area = page.locator('.marquee')
  const box = (await area.boundingBox())!
  const from = { x: box.x + box.width - 1, y: box.y + box.height - 1 }
  const to = { x: from.x + 44, y: from.y + 34 }
  const cd = await page.context().newCDPSession(page)
  for (const type of ['touchCancel', 'touchEnd'] as const) {
    await cd.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] })
    await cd.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [to] })
    await expect.poll(async () => (await area.boundingBox())!.width).toBeGreaterThan(box.width + 20)
    await cd.send('Input.dispatchTouchEvent', { type, touchPoints: [] })
    if (type === 'touchCancel') {
      await expect(layers).toHaveCount(1)
      expect((await area.boundingBox())!.width).toBeCloseTo(box.width, 0)
    }
  }
  await expect(layers).toHaveCount(2)
  const adjusted = (await page.locator('.selection').boundingBox())!
  expect(adjusted.width / adjusted.height).toBeCloseTo(box.width / box.height, 1)
  await btn('실행 취소').tap()
  await expect(layers).toHaveCount(1)
})

test('회전한 획 위에 새 획을 더한 뒤 펜으로 너비만 조절해도 세로 위치는 유지된다 @cdp', async ({ page }) => {
  const { btn, drag } = await blank(page, url)
  await drag(0.36, 0.33, 0.49, 0.67)
  await btn('선택 · 이동').tap()
  await pull(page, '.selection .rotate', 45, 22)
  await btn('펜').tap()
  await btn('#4ab9ff').tap()
  await drag(0.66, 0.43, 0.66, 0.59)
  await btn('선택 · 이동').tap()
  const redRows = () =>
    page.locator('.art canvas').evaluate((c: HTMLCanvasElement) => {
      const { width, height } = c
      const pixels = c.getContext('2d')!.getImageData(0, 0, width, height).data
      let top = height,
        bottom = 0
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] < 225 || pixels[i + 1] > 135) continue
        const y = Math.floor(i / 4 / width)
        top = Math.min(top, y)
        bottom = Math.max(bottom, y)
      }
      return [top, bottom]
    })
  const rows = await redRows()
  expect(rows[1] - rows[0]).toBeGreaterThan(40)
  const handle = (await page.locator('[data-edge="e"]').boundingBox())!
  const cd = await page.context().newCDPSession(page)
  for (const type of ['mousePressed', 'mouseMoved', 'mouseReleased'] as const) {
    await cd.send('Input.dispatchMouseEvent', {
      type,
      pointerType: 'pen',
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      force: type === 'mouseReleased' ? 0 : 0.5,
      x: handle.x + handle.width / 2 + (type === 'mousePressed' ? 0 : 65),
      y: handle.y + handle.height / 2,
    })
  }
  const after = (await page.locator('[data-edge="e"]').boundingBox())!
  expect(after.x - handle.x).toBeCloseTo(65, 0)
  const stretched = await redRows()
  for (const i of [0, 1]) expect(Math.abs(stretched[i] - rows[i])).toBeLessThan(2)
})
