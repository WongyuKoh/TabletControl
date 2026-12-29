import { test, expect, type Page } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { createHandler } from '../server/relay.mjs'
import { preview } from '../server/preview.mjs'
import type { Doc } from '../src/model'

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as { port: number }).port
}
let mac: Server, tablet: Server, site: Server, url: string, guest: string, web: string
let attachment: Buffer | undefined
test.beforeAll(async () => {
  tablet = createServer()
  const port = await listen(tablet)
  const handler = createHandler({
    dist: resolve('dist'),
    guestPort: port,
    preview,
    paste: async (png: Buffer, { autoPaste }: { autoPaste: boolean }) => {
      attachment = png
      return { status: 'copied', message: autoPaste ? '테스트 이미지 수신' : '자동 붙여넣기 꺼짐' }
    },
  })
  mac = createServer(handler)
  tablet.on('request', handler)
  url = 'http://127.0.0.1:' + (await listen(mac))
  guest = 'http://127.0.0.1:' + port
  site = createServer((_, res) =>
    res
      .writeHead(200, { 'Content-Type': 'text/html' })
      .end(
        '<meta name="viewport" content="width=device-width"><body style="background:turquoise">Hello</body>',
      ),
  )
  web = 'http://127.0.0.1:' + (await listen(site))
})
test.afterAll(() => {
  mac.close()
  tablet.close()
  site.close()
})
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const canvas = (p: Page) => p.locator('.art canvas')
const count = (p: Page, n: number) => expect(p.locator('.layer')).toHaveCount(n)
async function drag(p: Page, x: number, y: number, dx: number, dy: number) {
  const r = (await canvas(p).boundingBox())!
  const sx = r.x + x * r.width,
    sy = r.y + y * r.height
  await p.mouse.move(sx, sy)
  await p.mouse.down()
  await p.mouse.move(sx + dx * r.width, sy + dy * r.height, { steps: 8 })
  await p.mouse.up()
}
test('그리기, 실행 취소, 텍스트 수정과 복제, 잠금, 자동 저장', async ({ page: p }) => {
  await p.goto(url)
  await count(p, 3)
  const before = await canvas(p).evaluate((c: HTMLCanvasElement) => c.toDataURL().length)
  await drag(p, 0.2, 0.25, 0.34, 0.25)
  await count(p, 4)
  await btn(p, '원본 비교').click()
  await expect(btn(p, 'T3 Code에 첨부')).toBeDisabled()
  await expect(btn(p, '부분 첨부')).toBeDisabled()
  await btn(p, '원본 비교').click()
  await btn(p, '실행 취소').click()
  await count(p, 3)
  expect(await canvas(p).evaluate((c: HTMLCanvasElement) => c.toDataURL().length)).toBe(before)
  await btn(p, '다시 실행').click()
  await count(p, 4)
  await btn(p, '텍스트').click()
  await canvas(p).tap()
  await p.getByLabel('텍스트 내용').fill('이 버튼은 여기로')
  await btn(p, '텍스트 적용').click()
  await count(p, 5)
  const selected = p.locator('.layer.chosen .layer-name')
  await expect(selected).toHaveText('이 버튼은 여기로')
  await btn(p, '텍스트 수정').click()
  await p.getByLabel('텍스트 내용').fill('문구 변경')
  await btn(p, '텍스트 적용').click()
  await count(p, 5)
  await expect(selected).toHaveText('문구 변경')
  await btn(p, '복제').click()
  await count(p, 6)
  await btn(p, '잠금 · 문구 변경 복사').click()
  await expect(btn(p, '삭제 · 문구 변경 복사')).toBeDisabled()
  await expect(btn(p, '전체 삭제')).toBeEnabled()
  await btn(p, '숨기기 · 문구 변경 복사').click()
  await p.evaluate(() => window.tabletControlFlush?.())
  await p.reload()
  await count(p, 6)
  await expect(btn(p, '표시 · 문구 변경 복사')).toBeVisible()
  await expect(btn(p, '펜 선택')).toBeVisible()
})
test('개별 삭제는 선택을 유지하고 전체 삭제는 확인 후 원본만 남긴다', async ({ page: p }) => {
  await p.setViewportSize({ width: 820, height: 1000 })
  await p.goto(url)
  await count(p, 3)
  await canvas(p).tap()
  await btn(p, '복제').tap()
  const selected = p.locator('.layer.chosen')
  await expect(selected).toContainText('펜 복사')
  await btn(p, '삭제 · 펜').tap()
  await expect(selected).toContainText('펜 복사')
  await count(p, 4)
  await btn(p, '실행 취소').tap()
  await count(p, 5)
  await btn(p, '잠금 · 펜').tap()
  await expect(btn(p, '삭제 · 펜')).toBeDisabled()
  await btn(p, '전체 삭제').tap()
  await expect(p.getByRole('dialog')).toContainText('잠근 레이어')
  await btn(p, '닫기').tap()
  await count(p, 5)
  await btn(p, '전체 삭제').tap()
  await btn(p, '모두 지우기').tap()
  await count(p, 1)
  await expect(p.locator('.layer.base')).toBeVisible()
  await expect(btn(p, '전체 삭제')).toBeDisabled()
  await btn(p, '실행 취소').tap()
  await count(p, 5)
  await expect(btn(p, '삭제 · 펜')).toBeDisabled()
})
test('영역 이동과 확대, 색칠, 지우기 및 PNG 해상도', async ({ page: p }) => {
  await p.goto(url)
  await count(p, 3)
  await btn(p, '영역 선택').click()
  await drag(p, 0.3, 0.32, 0.25, 0.2)
  await count(p, 3)
  const old = (await p.locator('.marquee').boundingBox())!
  await drag(p, 0.4, 0.41, 0.1, 0.04)
  await count(p, 5)
  const selection = p.locator('.selection')
  expect((await selection.boundingBox())!.x).toBeGreaterThan(old.x + 30)
  await btn(p, '확대').click()
  await expect(p.locator('.number')).toHaveText('120%')
  await btn(p, '화면에 맞추기').click()
  await btn(p, '색 채우기').click()
  await canvas(p).tap()
  await count(p, 5)
  await btn(p, '지우개').click()
  await drag(p, 0.3, 0.3, 0.1, 0.1)
  await count(p, 5)
  await btn(p, '모자이크').click()
  await drag(p, 0.1, 0.1, 0.05, 0.05)
  await count(p, 5)
  const download = p.waitForEvent('download')
  await btn(p, 'PNG 저장').click()
  const png = readFileSync(await (await download).path())
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1440, 900])
})
test('두 브라우저에서 QR 연결, 실제 localhost 휴대폰 캡처와 편집본 첨부, 키 폐기', async ({
  page: p,
  browser,
  request,
}) => {
  await p.goto(url)
  await btn(p, '기기 연결').click()
  await btn(p, '연결 시작').click()
  await expect(p.locator('.pair')).toBeVisible()
  const { pairKey } = await (await request.get(url + '/api/session')).json()
  expect(await (await request.get(guest + '/api/session')).json()).toEqual({ role: 'guest' })
  const t = await browser.newPage({ viewport: { width: 1024, height: 768 }, hasTouch: true })
  await t.goto(guest + '/#key=' + pairKey)
  await expect(p.locator('.pair')).not.toBeVisible()
  await expect(canvas(t)).toHaveAttribute('width', '1440')
  await btn(p, '기기 연결').click()
  await p.getByText('localhost 웹을 기기 크기로 캡처').click()
  await p.getByLabel('localhost 웹 주소').fill(web)
  await p.getByLabel('캡처 기기').selectOption('phone')
  await btn(p, '웹 캡처').click()
  await expect(canvas(t)).toHaveAttribute('width', '780', { timeout: 16000 })
  await expect(canvas(t)).toHaveAttribute('height', '1688')
  await drag(t, 0.2, 0.2, 0.6, 0.2)
  await count(t, 2)
  await btn(t, 'T3 Code에 첨부').click()
  await expect(t.getByRole('status').filter({ hasText: '테스트 이미지 수신' })).toBeVisible()
  expect(attachment?.readUInt32BE(16)).toBe(780)
  await btn(p, '기기 연결').click()
  await btn(p, '연결 해제').click()
  await expect(btn(p, '연결 시작')).toBeVisible()
  expect(
    (await request.get(guest + '/api/frame', { headers: { Authorization: 'Bearer ' + pairKey } })).status(),
  ).toBe(401)
  await t.close()
})
test('세로 태블릿, 손가락 드로잉 차단, 오프라인 앱 재실행', async ({ page: p, context }) => {
  await p.setViewportSize({ width: 820, height: 1180 })
  await p.goto(guest)
  await count(p, 3)
  await expect(btn(p, '태블릿')).toHaveAttribute('aria-pressed', 'true')
  await btn(p, '펜 전용 모드').tap()
  await canvas(p).tap()
  await count(p, 3)
  await btn(p, '펜 전용 모드').tap()
  await canvas(p).tap()
  await count(p, 4)
  await p.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await p.waitForTimeout(550)
  await context.setOffline(true)
  await p.reload()
  await count(p, 4)
  await context.setOffline(false)
})
test('손가락 그리기를 켜면 이동과 원본 비교가 끝나고 한 손가락 드래그가 획으로 남는다 @cdp', async ({
  browser,
}) => {
  const p = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 1280, height: 800 } })
  await p.goto(guest)
  const mode = btn(p, '펜 전용 모드')
  await mode.tap()
  await expect(mode).toHaveText('펜 전용')
  await btn(p, '화면 이동').tap()
  await btn(p, '원본 비교').tap()
  await mode.tap()
  await expect(mode).toHaveText('손가락 그리기')
  await expect(btn(p, '원본 비교')).toHaveAttribute('aria-pressed', 'false')
  await expect(p.locator('.toolbar').getByLabel('펜', { exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  const cd = await p.context().newCDPSession(p)
  const r = (await canvas(p).boundingBox())!
  const start = { x: r.x + 90, y: r.y + 100 }
  const end = { x: r.x + 230, y: r.y + 160 }
  const dragFinger = async () => {
    await cd.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
    await cd.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [end] })
    await cd.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await dragFinger()
  await count(p, 4)
  await expect(p.locator('.layer-name').first()).toHaveText('펜')
  expect(await canvas(p).boundingBox()).toEqual(r)
  await cd.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start, end] })
  await cd.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [start, { ...end, x: end.x + 80 }],
  })
  await cd.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(p.locator('.number')).not.toHaveText('100%')
  await count(p, 4)
  await btn(p, '화면에 맞추기').tap()
  await dragFinger()
  await count(p, 4)
  await p.close()
})
test('펜 입력, 두 손가락 확대와 펜 전용 모드 @cdp', async ({ page: p }) => {
  await p.goto(guest)
  await count(p, 3)
  await btn(p, '펜 전용 모드').click()
  const cd = await p.context().newCDPSession(p)
  const { x, y } = (await canvas(p).boundingBox())!
  const send = (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', delta: number, force: number) =>
    cd.send('Input.dispatchMouseEvent', {
      type,
      x: x + 100 + delta,
      y: y + 100 + delta,
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: 1,
      pointerType: 'pen',
      force,
    })
  await send('mousePressed', 0, 0.1)
  await send('mouseMoved', 35, 0.75)
  await send('mouseReleased', 40, 0)
  await count(p, 4)
  const start = [
    { x: x + 100, y: y + 100 },
    { x: x + 200, y: y + 200 },
  ]
  await cd.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: start })
  await cd.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [start[0], { x: x + 300, y: y + 300 }],
  })
  await cd.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(p.locator('.number')).toHaveText('200%')
  await count(p, 4)
})
test('공유 창 영상의 프레임 고정과 공유 중지 @cdp', async ({ page: p, browser, request }) => {
  await p.addInitScript(() => {
    const c = document.createElement('canvas')
    c.width = 960
    c.height = 650
    const ctx = c.getContext('2d')!
    const stream = c.captureStream(4)
    const timer = setInterval(() => {
      ctx.fillStyle = '#1591ee'
      ctx.fillRect(0, 0, c.width, c.height)
    }, 70)
    Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: async () => stream })
    window.addEventListener('pagehide', () => clearInterval(timer))
  })
  await p.goto(url)
  await btn(p, '기기 연결').click()
  await btn(p, '연결 시작').click()
  await expect(p.locator('.pair')).toBeVisible()
  await expect(p.locator('dialog fieldset')).toBeEnabled()
  await btn(p, '창 공유').click()
  await expect(btn(p, '공유 중지')).toBeVisible()
  const { pairKey } = await (await request.get(url + '/api/session')).json()
  const t = await browser.newPage()
  await t.goto(guest + '/#key=' + pairKey)
  await expect(t.locator('.live img')).toBeVisible()
  await btn(t, '화면 고정 후 편집').click()
  await expect(canvas(t)).toHaveAttribute('width', '960')
  await btn(p, '기기 연결').click()
  await btn(p, '공유 중지').click()
  await expect(btn(p, '창 공유')).toBeVisible()
  expect(
    (await request.get(guest + '/api/frame', { headers: { Authorization: 'Bearer ' + pairKey } })).status(),
  ).toBe(204)
  await count(t, 1)
  await t.close()
  await btn(p, '연결 해제').click()
  await expect(btn(p, '연결 시작')).toBeVisible()
})

test('오른쪽 패널 상태에 따라 하단 버튼의 문구와 동작이 바뀐다', async ({ page: p }) => {
  await p.setViewportSize({ width: 1366, height: 920 })
  await p.goto(url)
  const panel = p.locator('aside')
  await expect(btn(p, '패널 접기')).toHaveText('패널 접기')
  await btn(p, '패널 접기').click()
  await expect(panel).toBeHidden()
  await expect(btn(p, '패널 펼치기')).toHaveText('패널 펼치기')
  await btn(p, '패널 펼치기').click()
  await expect(panel).toBeVisible()
  await btn(p, '속성 패널').click()
  await btn(p, '패널 펼치기').click()
  await expect(panel).toBeVisible()
  await p.keyboard.press('f')
  await expect(btn(p, '패널 펼치기')).toBeVisible()
  await p.keyboard.press('Escape')
  await expect(btn(p, '패널 접기')).toBeVisible()
})

test('레이어 복사·잘라내기·붙여넣기는 키보드로 적용하고 입력 필드는 분리한다', async ({ page: p }) => {
  await p.goto(url)
  await canvas(p).tap()
  await count(p, 4)
  await p.keyboard.press('Control+c')
  await p.keyboard.press('Control+v')
  await count(p, 5)
  await p.keyboard.press('Meta+x')
  await count(p, 4)
  await p.keyboard.press('Meta+v')
  await count(p, 5)
  await p.keyboard.press('Control+z')
  await count(p, 4)
  await btn(p, '텍스트').click()
  await canvas(p).tap()
  await p.getByLabel('텍스트 내용').fill('그림')
  await p.keyboard.press('Control+v')
  await count(p, 4)
})
test('표시 화면과 기기 선택이 함께 이동하고 하단 버튼 사이에서도 그릴 수 있다', async ({ page: p }) => {
  await p.goto(url)
  await btn(p, '화면 이동').click()
  const pos = async () =>
    Promise.all(['.viewbar', '.device', '.viewfooter'].map(async (x) => (await p.locator(x).boundingBox())!))
  const [bar, device, footer] = await pos()
  expect(bar.y + bar.height).toBeLessThan(device.y)
  const dx = 35,
    dy = 72
  await p.mouse.move(device.x + 100, device.y + 70)
  await p.mouse.down()
  await p.mouse.move(device.x + 100 + dx, device.y + 70 + dy, { steps: 5 })
  await p.mouse.up()
  const [after, frame, bottom] = await pos()
  expect(after.x - bar.x).toBeCloseTo(dx)
  expect(after.y - bar.y).toBeCloseTo(dy)
  expect(frame.y - device.y).toBeCloseTo(dy)
  expect(bottom.y).toBe(footer.y)
  await btn(p, '확대').click()
  await btn(p, '펜').click()
  const left = (await btn(p, '원본 비교').boundingBox())!
  const zoom = (await p.locator('.zoom').boundingBox())!
  const x = (left.x + left.width + zoom.x) / 2,
    y = zoom.y + zoom.height / 2
  expect(await p.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, [x, y])).toBe('CANVAS')
  await p.mouse.click(x, y)
  await count(p, 4)
  await btn(p, '화면에 맞추기').click()
  await count(p, 4)
})

async function blankLayers(p: Page) {
  await p.goto(url)
  await btn(p, '파일 메뉴').click()
  await btn(p, '빈 화면 만들기').click()
  await count(p, 1)
  return drawingTools(p)
}
function drawingTools(p: Page) {
  const art = canvas(p)
  const draw = (x: number) => drag(p, x, 0.3, 0, 0.4)
  const tap = async (x: number, y: number) => {
    const r = (await art.boundingBox())!
    await p.touchscreen.tap(r.x + r.width * x, r.y + r.height * y)
  }
  const sample = (x: number) =>
    art.evaluate(
      (c: HTMLCanvasElement, fraction) =>
        Array.from(c.getContext('2d')!.getImageData(c.width * fraction, c.height / 2, 1, 1).data).slice(0, 3),
      x,
    )
  const active = (name: string) => expect(p.locator('.layer.chosen .layer-name')).toHaveText(name)
  return { draw, tap, sample, active }
}

test('직선·화살표·텍스트를 새 레이어에 추가하고 펜은 직전 레이어에 이어 그리며 각각 실행 취소한다', async ({
  page: p,
}) => {
  const { draw, tap, sample, active } = await blankLayers(p)
  const layers = p.locator('.layer-name')
  const red = [255, 83, 94],
    white = [255, 255, 255]
  await btn(p, '레이어 추가').click()
  await draw(0.12)
  await btn(p, '레이어 추가').click()
  await btn(p, '레이어 1 선택').click()
  await btn(p, '직선').click()
  await draw(0.28)
  await expect(layers).toHaveText(['직선', '레이어 2', '레이어 1'])
  await active('직선')
  await draw(0.44)
  await expect(layers).toHaveText(['직선', '직선', '레이어 2', '레이어 1'])
  await expect(layers.first()).toHaveAttribute('aria-pressed', 'true')
  await btn(p, '화살표').click()
  await draw(0.6)
  await active('화살표')
  await btn(p, '텍스트').click()
  await tap(0.35, 0.15)
  const text = p.getByLabel('텍스트 내용')
  await text.fill('제목')
  await btn(p, '텍스트 적용').click()
  await active('제목')
  await btn(p, '텍스트 수정').click()
  await text.fill('수정한 제목')
  await btn(p, '텍스트 적용').click()
  await active('수정한 제목')
  const stack = ['수정한 제목', '화살표', '직선', '직선', '레이어 2', '레이어 1']
  await expect(layers).toHaveText(stack)
  await btn(p, '펜').click()
  await active('레이어 1')
  await draw(0.8)
  await expect(layers).toHaveText(stack)
  for (const x of [0.12, 0.28, 0.44, 0.6, 0.8]) expect(await sample(x)).toEqual(red)

  await btn(p, '직선 선택').last().click()
  await btn(p, '실행 취소').click()
  await expect(layers).toHaveText(['수정한 제목', '화살표', '직선', '레이어 2', '레이어 1'])
  expect(await sample(0.28)).toEqual(white)
  for (const x of [0.12, 0.44, 0.6, 0.8]) expect(await sample(x)).toEqual(red)
  await btn(p, '다시 실행').click()
  await expect(layers).toHaveText(stack)
  expect(await sample(0.28)).toEqual(red)
  await btn(p, '화살표 선택').click()
  await btn(p, '실행 취소').click()
  expect(await sample(0.6)).toEqual(white)
  await expect(layers).toHaveText(['수정한 제목', '직선', '직선', '레이어 2', '레이어 1'])
  await btn(p, '다시 실행').click()
  expect(await sample(0.6)).toEqual(red)
  await btn(p, '수정한 제목 선택').click()
  await btn(p, '실행 취소').click()
  await active('제목')
  await btn(p, '레이어 1 선택').click()
  await btn(p, '실행 취소').click()
  expect(await sample(0.8)).toEqual(white)
  expect(await sample(0.12)).toEqual(red)
  await btn(p, '제목 선택').click()
  await btn(p, '다시 실행').click()
  await expect(layers).toHaveText(stack)
  expect(await sample(0.8)).toEqual(white)
})

test('브라우저를 완전히 종료하고 다시 열어도 두 레이어의 실행 취소·다시 실행이 이어진다', async ({
  playwright,
  browserName,
}, info) => {
  const open = () =>
    playwright[browserName].launchPersistentContext(info.outputPath('profile'), {
      hasTouch: true,
      viewport: { width: 1100, height: 800 },
    })
  const white = [255, 255, 255],
    red = [255, 83, 94],
    blue = [74, 185, 255]
  let context = await open()
  try {
    let p = await context.newPage()
    const { draw } = await blankLayers(p)
    await btn(p, '레이어 추가').click()
    await draw(0.2)
    await draw(0.4)
    await btn(p, '레이어 추가').click()
    await btn(p, '#4ab9ff').click()
    await draw(0.7)
    await btn(p, '레이어 1 선택').click()
    await btn(p, '실행 취소').click()
    await btn(p, '파일 메뉴').click()
    await expect(p.getByText(/마지막 작업 하나가 자동 저장됩니다/)).toBeVisible()
    await context.close()
    context = await open()
    p = await context.newPage()
    await p.goto(url)
    const { active, sample } = drawingTools(p)
    await active('레이어 1')
    expect(await sample(0.4)).toEqual(white)
    expect(await sample(0.7)).toEqual(blue)
    await btn(p, '레이어 2 선택').click()
    await p.keyboard.press('Control+z')
    expect(await sample(0.7)).toEqual(white)
    await btn(p, '레이어 1 선택').click()
    await btn(p, '다시 실행').tap()
    expect(await sample(0.4)).toEqual(red)
    await p.reload()
    await active('레이어 1')
    await btn(p, '레이어 2 선택').click()
    await btn(p, '다시 실행').tap()
    expect(await sample(0.7)).toEqual(blue)
    await btn(p, '삭제 · 레이어 1').click()
    await p.reload()
    await count(p, 2)
    await btn(p, '실행 취소').click()
    expect(await sample(0.4)).toEqual(red)
    expect(await sample(0.7)).toEqual(blue)
  } finally {
    await context.close()
  }
})

test('마지막 저장이 중단돼도 새로고침 후 레이어 삭제와 실행 취소 기록을 복원한다', async ({ page: p }) => {
  const { draw, sample } = await blankLayers(p)
  await btn(p, '레이어 추가').click()
  await draw(0.2)
  await btn(p, '레이어 추가').click()
  await draw(0.7)
  await p.evaluate(async () => {
    await window.tabletControlFlush?.()
    // Simulate leaving before IndexedDB applies or acknowledges the final write.
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name !== 'work') return put.call(this, value, key)
      this.transaction.oncomplete = null
      return this.get(key!)
    }
  })
  await btn(p, '삭제 · 레이어 1').click()
  await count(p, 2)
  await p.reload()
  await count(p, 2)
  // The restored work must also survive a second reload without the temporary copy.
  await p.reload()
  await count(p, 2)
  await btn(p, '실행 취소').click()
  await count(p, 3)
  expect(await sample(0.2)).toEqual([255, 83, 94])
  expect(await sample(0.7)).toEqual([255, 83, 94])
})

test('여러 획을 선택한 레이어에 누적하고 획과 레이어 추가·삭제를 순서대로 되돌린다', async ({ page: p }) => {
  const { draw, sample, active } = await blankLayers(p)
  const white = [255, 255, 255],
    red = [255, 83, 94],
    blue = [74, 185, 255]
  await btn(p, '레이어 추가').tap()
  await active('레이어 1')
  await draw(0.2)
  await btn(p, '#4ab9ff').tap()
  await draw(0.4)
  await count(p, 2)
  expect(await sample(0.2)).toEqual(red)
  expect(await sample(0.4)).toEqual(blue)
  await p.keyboard.press('Control+z')
  await active('레이어 1')
  expect(await sample(0.2)).toEqual(red)
  expect(await sample(0.4)).toEqual(white)
  await btn(p, '다시 실행').tap()
  expect(await sample(0.4)).toEqual(blue)
  await btn(p, '레이어 추가').tap()
  await active('레이어 2')
  await draw(0.6)
  await btn(p, '실행 취소').tap()
  await count(p, 3)
  await active('레이어 2')
  expect(await sample(0.6)).toEqual(white)
  await btn(p, '실행 취소').tap()
  await count(p, 2)
  await active('레이어 1')
  await btn(p, '다시 실행').tap()
  await btn(p, '다시 실행').tap()
  await active('레이어 2')
  expect(await sample(0.6)).toEqual(blue)
  await btn(p, '레이어 1 선택').tap()
  await expect(btn(p, '펜')).toHaveAttribute('aria-pressed', 'true')
  await draw(0.8)
  await count(p, 3)
  await btn(p, '삭제 · 레이어 1').tap()
  expect(await sample(0.2)).toEqual(white)
  expect(await sample(0.4)).toEqual(white)
  expect(await sample(0.6)).toEqual(blue)
  expect(await sample(0.8)).toEqual(white)
  await btn(p, '실행 취소').tap()
  await active('레이어 1')
  expect(await sample(0.8)).toEqual(blue)
  await btn(p, '실행 취소').tap()
  await active('레이어 1')
  expect(await sample(0.8)).toEqual(white)
  await draw(0.7)
  await expect(btn(p, '다시 실행')).toBeDisabled()
  await count(p, 3)
  await btn(p, '파일 메뉴').click()
  await expect(p.getByText(/마지막 작업 하나가 자동 저장됩니다/)).toBeVisible()
  await p.reload()
  await active('레이어 1')
  expect(await sample(0.7)).toEqual(blue)
  await draw(0.8)
  await count(p, 3)
})

test('겹친 레이어의 영역 지우기, 잠금, 숨김과 순서 변경은 다른 레이어의 획을 유지한다', async ({
  page: p,
}) => {
  const { draw, sample, active } = await blankLayers(p)
  const red = [255, 83, 94],
    blue = [74, 185, 255]
  await btn(p, '레이어 추가').click()
  await draw(0.4)
  await btn(p, '레이어 추가').click()
  await btn(p, '#4ab9ff').click()
  await draw(0.4)
  await draw(0.6)
  await btn(p, '레이어 1 선택').click()
  await btn(p, '#ff535e').click()
  await draw(0.6)
  expect(await sample(0.6)).toEqual(blue)
  await btn(p, '앞으로').click()
  expect(await sample(0.6)).toEqual(red)
  await btn(p, '실행 취소').click()
  expect(await sample(0.6)).toEqual(blue)
  await btn(p, '레이어 2 선택').click()
  await btn(p, '지우개').click()
  await btn(p, '영역 삭제').click()
  await draw(0.4)
  expect(await sample(0.4)).toEqual(red)
  expect(await sample(0.6)).toEqual(blue)
  await btn(p, '실행 취소').click()
  expect(await sample(0.4)).toEqual(blue)
  await btn(p, '다시 실행').click()
  await btn(p, '잠금 · 레이어 2').click()
  await draw(0.6)
  expect(await sample(0.6)).toEqual(blue)
  await btn(p, '잠금 해제 · 레이어 2').click()
  await btn(p, '숨기기 · 레이어 2').click()
  await draw(0.6)
  await active('레이어 2')
  expect(await sample(0.6)).toEqual(red)
  await btn(p, '표시 · 레이어 2').click()
  expect(await sample(0.6)).toEqual(blue)
  await count(p, 3)
})

test('여러 획을 함께 옮기고 색을 바꾼 뒤에도 새 획은 펜이 닿은 자리에 남는다', async ({ page: p }) => {
  const { draw, sample, active } = await blankLayers(p)
  await btn(p, '레이어 추가').click()
  await draw(0.2)
  await draw(0.4)
  await btn(p, '선택 · 이동').click()
  await drag(p, 0.3, 0.5, 0.2, 0)
  await btn(p, '#4ab9ff').click()
  const white = [255, 255, 255],
    red = [255, 83, 94],
    blue = [74, 185, 255]
  expect(await sample(0.2)).toEqual(white)
  expect(await sample(0.4)).toEqual(blue)
  expect(await sample(0.6)).toEqual(blue)
  await btn(p, '펜').click()
  await draw(0.8)
  await active('레이어 1')
  expect(await sample(0.8)).toEqual(red)
  expect(await sample(0.6)).toEqual(blue)
  await btn(p, '지우개').click()
  await btn(p, '레이어별 삭제').click()
  await draw(0.8)
  await count(p, 1)
  expect(await sample(0.4)).toEqual(white)
  await btn(p, '실행 취소').click()
  await active('레이어 1')
  expect(await sample(0.4)).toEqual(blue)
  expect(await sample(0.8)).toEqual(red)
})

test('레이어별 실행 취소와 다시 실행은 다른 레이어의 최근 획과 기록을 건드리지 않는다', async ({
  page: p,
}) => {
  const { draw, sample, active } = await blankLayers(p)
  const white = [255, 255, 255],
    red = [255, 83, 94],
    blue = [74, 185, 255]
  const choose = (n: number) => btn(p, '레이어 ' + n + ' 선택').tap()
  await btn(p, '레이어 추가').tap()
  await draw(0.18)
  await draw(0.32)
  await btn(p, '레이어 추가').tap()
  await btn(p, '#4ab9ff').tap()
  await draw(0.5)
  await draw(0.65)
  await choose(1)
  await btn(p, '실행 취소').tap()
  await active('레이어 1')
  expect(await sample(0.18)).toEqual(red)
  expect(await sample(0.32)).toEqual(white)
  expect(await sample(0.65)).toEqual(blue)
  await choose(2)
  await expect(btn(p, '다시 실행')).toBeDisabled()
  await p.keyboard.press('Control+z')
  expect(await sample(0.5)).toEqual(blue)
  expect(await sample(0.65)).toEqual(white)
  await choose(1)
  await p.keyboard.press('Meta+Shift+z')
  expect(await sample(0.32)).toEqual(red)
  expect(await sample(0.65)).toEqual(white)
  await p.keyboard.press('Meta+z')
  await draw(0.8)
  await expect(btn(p, '다시 실행')).toBeDisabled()
  await choose(2)
  await btn(p, '다시 실행').tap()
  await active('레이어 2')
  expect(await sample(0.32)).toEqual(white)
  expect(await sample(0.65)).toEqual(blue)
  expect(await sample(0.8)).toEqual(blue)
  await count(p, 3)
})

// Recreate older documents with no history and, optionally, all marks in one drawing layer.
async function reloadLegacy(p: Page, format: 'without-history' | 'single-layer') {
  await p.evaluate(() => window.tabletControlFlush?.())
  await p.evaluate(
    (format) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('tabletcontrol-studio', 1)
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const tx = db.transaction('work', 'readwrite')
          const store = tx.objectStore('work')
          const read = store.get('current')
          read.onsuccess = () => {
            const doc: Doc & { history?: unknown } = read.result
            delete doc.history
            if (format === 'single-layer') {
              const items = doc.layers.flatMap((l) => l.items ?? [l])
              const x = Math.min(...items.map((l) => l.x))
              const y = Math.min(...items.map((l) => l.y))
              const w = Math.max(...items.map((l) => l.x + l.w)) - x
              const h = Math.max(...items.map((l) => l.y + l.h)) - y
              const first = doc.layers[0]
              doc.layers = [{ ...first, kind: 'drawing', items, x, y, w, h, originalW: w, originalH: h }]
              doc.activeLayerId = first.id
            }
            store.put(doc, 'current')
          }
          tx.oncomplete = () => {
            db.close()
            resolve()
          }
          tx.onabort = () => reject(tx.error)
        }
      }),
    format,
  )
  await p.reload()
}

test('구버전의 그림도 복원하고 이력이 없는 레이어에서는 다른 레이어의 획을 취소하지 않는다', async ({
  page: p,
}) => {
  const { draw, sample, active } = await blankLayers(p)
  await btn(p, '레이어 추가').click()
  await draw(0.2)
  await btn(p, '레이어 추가').click()
  await reloadLegacy(p, 'without-history')
  await active('레이어 2')
  await draw(0.7)
  await btn(p, '레이어 1 선택').click()
  await expect(btn(p, '실행 취소')).toBeDisabled()
  await p.keyboard.press('Control+z')
  await active('레이어 1')
  expect(await sample(0.7)).toEqual([255, 83, 94])
  await btn(p, '레이어 2 선택').click()
  await btn(p, '실행 취소').click()
  expect(await sample(0.7)).toEqual([255, 255, 255])
  expect(await sample(0.2)).toEqual([255, 83, 94])
  await expect(btn(p, '실행 취소')).toBeDisabled()
})

test('저장 공간이 부족하면 기록 저장 실패를 알리고 최신 그림을 남긴다', async ({ page: p }) => {
  const { draw, sample, active } = await blankLayers(p)
  await btn(p, '레이어 추가').click()
  await p.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === 'work' && value.history) throw new DOMException('Quota', 'QuotaExceededError')
      return put.call(this, value, key)
    }
  })
  await draw(0.5)
  await expect(
    p.getByText('그림은 저장했지만 실행 취소 기록을 저장하지 못했습니다.', { exact: true }),
  ).toBeVisible()
  await p.reload()
  await active('레이어 1')
  expect(await sample(0.5)).toEqual([255, 83, 94])
  await expect(btn(p, '실행 취소')).toBeDisabled()
})

test('구버전 레이어의 여러 직선 중 누른 선의 스타일과 굵기만 수정한다', async ({ page: p }) => {
  const { draw, tap, active } = await blankLayers(p)
  await btn(p, '레이어 추가').click()
  await btn(p, '직선').click()
  await draw(0.25)
  await draw(0.7)
  await reloadLegacy(p, 'single-layer')
  await active('레이어 1')
  await btn(p, '선택 · 이동').tap()
  await tap(0.25, 0.5)
  await btn(p, '점선').tap()
  await btn(p, '굵기 늘리기').tap()
  const size = p.getByRole('spinbutton', { name: '굵기 입력', exact: true })
  await expect(size).toHaveValue('9')
  await tap(0.7, 0.5)
  await expect(btn(p, '실선')).toHaveAttribute('aria-pressed', 'true')
  await expect(size).toHaveValue('8')
  await tap(0.25, 0.3)
  await expect(btn(p, '점선')).toHaveAttribute('aria-pressed', 'true')
  await expect(size).toHaveValue('9')
  await count(p, 2)
})

test('구버전 레이어의 글자만 옮기고 수정해도 다른 글자와 펜은 그대로 남는다', async ({ page: p }) => {
  const { draw, tap, sample, active } = await blankLayers(p)
  await btn(p, '레이어 추가').tap()
  await draw(0.2)
  const r = (await canvas(p).boundingBox())!
  const box = p.locator('.selection')
  const text = p.getByLabel('텍스트 내용')
  for (const [x, label] of [
    [0.38, '제목'],
    [0.7, '내용'],
  ] as const) {
    await btn(p, '텍스트').tap()
    await tap(x, 0.32)
    await expect(text).toBeFocused()
    await text.fill(label)
    await btn(p, '텍스트 적용').tap()
    const rect = (await box.boundingBox())!
    expect(rect.width).toBeLessThan(r.width * 0.18)
    expect(Math.abs(rect.x - (r.x + r.width * x))).toBeLessThan(3)
    await active(label)
  }
  await expect(p.locator('.layer-name')).toHaveText(['내용', '제목', '레이어 1'])
  await reloadLegacy(p, 'single-layer')
  await count(p, 2)
  await active('레이어 1')
  await btn(p, '선택 · 이동').tap()
  await tap(0.39, 0.34)
  await btn(p, '텍스트 수정').tap()
  await expect(text).toHaveValue('제목')
  await text.fill('큰 제목')
  await btn(p, '텍스트 적용').tap()
  await btn(p, '#4ab9ff').click()
  await drag(p, 0.4, 0.34, 0.09, 0.23)
  const moved = (await box.boundingBox())!
  expect(Math.abs(moved.x - (r.x + r.width * 0.47))).toBeLessThan(4)
  expect(Math.abs(moved.y - (r.y + r.height * 0.55))).toBeLessThan(4)
  expect(await sample(0.2)).toEqual([255, 83, 94])
  await tap(0.71, 0.34)
  await btn(p, '텍스트 수정').tap()
  await expect(text).toHaveValue('내용')
  await btn(p, '닫기').tap()
  await btn(p, '선택 텍스트 삭제').tap()
  await expect(box).toHaveCount(0)
  await p.keyboard.press('Delete')
  await count(p, 2)
  await btn(p, '실행 취소').tap()
  await tap(0.71, 0.34)
  await expect(btn(p, '선택 텍스트 삭제')).toBeVisible()
  await tap(0.48, 0.57)
  await expect(btn(p, '#4ab9ff')).toHaveAttribute('aria-pressed', 'true')
  await btn(p, '텍스트 수정').tap()
  await expect(text).toHaveValue('큰 제목')
  expect(await sample(0.2)).toEqual([255, 83, 94])
})

test('빈 곳을 누르면 선택만 풀리고 삭제 키와 다음 펜 입력은 기존 그림을 보존한다', async ({ page: p }) => {
  const { draw, sample, active } = await blankLayers(p)
  await btn(p, '레이어 추가').tap()
  await draw(0.2)
  await draw(0.5)
  await btn(p, '선택 · 이동').tap()
  const r = (await canvas(p).boundingBox())!
  const tap = (x: number) => p.touchscreen.tap(r.x + r.width * x, r.y + r.height * 0.5)
  for (const x of [0.35, 0.83]) {
    await expect(btn(p, '선택 레이어 삭제')).toBeVisible()
    await tap(x)
    await expect(p.locator('.selection')).toHaveCount(0)
    await expect(btn(p, '선택 레이어 삭제')).toHaveCount(0)
    await expect(p.locator('.dimensions')).toHaveCount(0)
    await p.keyboard.press('Backspace')
    await p.keyboard.press('Control+x')
    await p.keyboard.press('Control+d')
    await count(p, 2)
    await active('레이어 1')
    await tap(0.2)
  }
  await tap(0.83)
  await btn(p, '펜').tap()
  await draw(0.78)
  await count(p, 2)
  expect(await sample(0.78)).toEqual([255, 83, 94])
  await btn(p, '실행 취소').tap()
  expect(await sample(0.78)).toEqual([255, 255, 255])
  expect(await sample(0.2)).toEqual([255, 83, 94])
  expect(await sample(0.5)).toEqual([255, 83, 94])
})

test('구버전의 첫 글자가 레이어와 같은 ID여도 글자만 지우고 빈 도형 안을 탭하면 선택을 푼다', async ({
  page: p,
}) => {
  const { tap } = await blankLayers(p)
  await btn(p, '텍스트').tap()
  await tap(0.2, 0.3)
  await p.getByLabel('텍스트 내용').fill('첫 글자')
  await btn(p, '텍스트 적용').tap()
  await btn(p, '사각형').tap()
  await drag(p, 0.5, 0.3, 0.3, 0.3)
  await reloadLegacy(p, 'single-layer')
  await count(p, 2)
  await btn(p, '선택 · 이동').tap()
  await tap(0.21, 0.32)
  await expect(btn(p, '선택 텍스트 삭제')).toBeVisible()
  await p.keyboard.press('Delete')
  await count(p, 2)
  await tap(0.5, 0.44)
  await expect(btn(p, '선택 레이어 삭제')).toBeVisible()
  await tap(0.65, 0.44)
  await expect(p.locator('.selection')).toHaveCount(0)
  await btn(p, '실행 취소').tap()
  await tap(0.21, 0.32)
  await expect(btn(p, '선택 텍스트 삭제')).toBeVisible()
})
