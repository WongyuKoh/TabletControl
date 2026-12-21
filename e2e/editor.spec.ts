import { test, expect, type Page } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { createHandler } from '../server/relay.mjs'
import { preview } from '../server/preview.mjs'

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
  await btn(p, '텍스트 수정').click()
  await p.getByLabel('텍스트 내용').fill('문구 변경')
  await btn(p, '텍스트 적용').click()
  await btn(p, '복제').click()
  await count(p, 6)
  await btn(p, '잠금 · 문구 변경 복사').click()
  await expect(btn(p, '삭제 · 문구 변경 복사')).toBeDisabled()
  await expect(btn(p, '전체 삭제')).toBeEnabled()
  await btn(p, '숨기기 · 문구 변경 복사').click()
  await p.waitForTimeout(600)
  await p.reload()
  await count(p, 6)
  await expect(btn(p, '표시 · 문구 변경 복사')).toBeVisible()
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
  await btn(p, '영역 옮기기').click()
  await drag(p, 0.3, 0.32, 0.25, 0.2)
  await count(p, 5)
  const selection = p.locator('.selection')
  const old = (await selection.boundingBox())!
  await drag(p, 0.4, 0.41, 0.1, 0.04)
  expect((await selection.boundingBox())!.x).toBeGreaterThan(old.x + 30)
  await btn(p, '확대').click()
  await expect(p.locator('.number')).toHaveText('120%')
  await btn(p, '화면에 맞추기').click()
  await btn(p, '색 채우기').click()
  await canvas(p).tap()
  await count(p, 6)
  await btn(p, '지우개').click()
  await drag(p, 0.3, 0.3, 0.1, 0.1)
  await count(p, 7)
  await btn(p, '모자이크').click()
  await drag(p, 0.1, 0.1, 0.05, 0.05)
  await count(p, 8)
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
