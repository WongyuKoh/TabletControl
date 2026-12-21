import { test, expect, type Page } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { createHandler } from '../server/relay.mjs'

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as { port: number }).port
}
const screens = [
  { id: 1, name: '기본 모니터', main: true, x: 0, y: 0, width: 1728, height: 1117 },
  { id: 3, name: 'Sculptor (2)', main: false, x: 1728, y: 0, width: 1920, height: 1080 },
  { id: 4, name: 'Sculptor (1)', main: false, x: 3648, y: 0, width: 1920, height: 1080 },
]
const raw = readFileSync('src/alpine.jpg')
const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
let mac: Server, tablet: Server, admin: string, guest: string
let failNext = false
let shown: Buffer | undefined, active: number | undefined
test.beforeEach(async ({ page }) => {
  shown = undefined
  active = undefined
  failNext = false
  tablet = createServer()
  const guestPort = await listen(tablet)
  const handler = createHandler({
    dist: resolve('dist'),
    guestPort,
    lan: false,
    displays: {
      listDisplays: async () => screens,
      openDisplay: async ({ id, onClose }: { id: number; onClose: () => void }) => {
        active = id
        shown = undefined
        return {
          show: async (image: Buffer) => {
            shown = image
          },
          clear: async () => {
            shown = undefined
          },
          close: async () => {
            if (active === id) {
              active = undefined
              shown = undefined
            }
            onClose()
          },
        }
      },
    },
    controllers: {
      listWindows: async () => [{ id: 11, app: '모의 앱', title: '포스터' }],
      openMac: async () => ({ frame: async () => raw, input: async () => {}, close: async () => {} }),
    },
  })
  tablet.on('request', (req, res) => {
    if (failNext && req.url === '/api/display-frame' && req.method === 'PUT') {
      failNext = false
      req.resume()
      res.writeHead(503).end()
      return
    }
    handler(req, res)
  })
  mac = createServer(handler)
  admin = 'http://127.0.0.1:' + (await listen(mac))
  guest = 'http://127.0.0.1:' + guestPort
  await page.goto(admin)
  await expect(btn(page, '화면 설정')).toBeVisible()
  await btn(page, '기기 연결').click()
  await btn(page, '연결 시작').click()
  await expect(page.locator('.pair')).toBeVisible()
})
test.afterEach(() => {
  mac.close()
  tablet.close()
})

test('좁은 창에서도 화면 설정이 보이고 미연결 태블릿의 바로가기는 Mac 연결을 안내한다', async ({ page }) => {
  const path = '/?settings=display'
  const settings = page.getByRole('dialog', { name: '화면 설정' })
  await page.goto(admin + path)
  await expect(settings.getByRole('button', { name: '3번 모니터 선택' })).toBeVisible()
  expect(active).toBeUndefined()
  await settings.getByRole('button', { name: '닫기' }).click()
  const button = btn(page, '화면 설정')
  for (const width of [390, 600, 820]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(button.getByText('화면 설정')).toBeVisible()
    await expect(button).toBeInViewport({ ratio: 1 })
  }
  await button.click()
  await expect(settings).toBeVisible()
  await page.goto(guest + path)
  await expect(settings.getByRole('button', { name: 'Mac 연결' })).toBeVisible()
  await expect(settings.getByRole('button', { name: '모니터에 표시' })).toHaveCount(0)
  await settings.getByRole('button', { name: '닫기' }).click()
  await expect(button.getByText('화면 설정')).toBeVisible()
})

test('선택한 모니터에 조작 화면과 펜을 떼기 전 획을 표시하고 일시 정지·재개·종료', async ({
  page,
  context,
  request,
}) => {
  const connect = page.getByRole('dialog', { name: '태블릿 연결' })
  await connect.getByRole('button', { name: '화면 설정' }).click()
  const settings = page.getByRole('dialog', { name: '화면 설정' })
  await expect(settings).toBeVisible()
  await settings.getByRole('button', { name: '모니터에 표시' }).click()
  await expect.poll(() => active).toBe(4)
  await settings.getByRole('button', { name: '닫기' }).click()
  await btn(page, '앱 · 데스크톱').click()
  await btn(page, '창 목록 불러오기').click()
  await page.getByLabel('조작할 창').selectOption('11')
  await btn(page, '앱 조작 시작').click()
  await expect(btn(page, '조작 종료')).toBeVisible()
  const { pairKey } = await (await request.get(admin + '/api/session')).json()
  const t = await context.newPage()
  await t.setViewportSize({ width: 820, height: 1180 })
  await t.goto(guest + '/#key=' + pairKey)
  await expect(t.getByAltText('Mac 공유 화면')).toBeVisible()
  await expect.poll(() => shown?.equals(raw)).toBe(true)
  await btn(t, '화면 고정 후 편집').click()
  await expect.poll(() => shown && !shown.equals(raw)).toBe(true)
  const before = shown!
  const c = (await t.locator('.art canvas').boundingBox())!
  await t.mouse.move(c.x + c.width * 0.25, c.y + c.height * 0.4)
  await t.mouse.down()
  await t.mouse.move(c.x + c.width * 0.7, c.y + c.height * 0.6, { steps: 6 })
  await expect.poll(() => shown && !shown.equals(before)).toBe(true)
  await t.mouse.up()
  await btn(t, '모니터 표시 일시 정지').click()
  await expect.poll(() => shown).toBeUndefined()
  await btn(t, '실행 취소').click()
  await btn(t, '모니터 표시 재개').click()
  await expect.poll(() => shown?.equals(before)).toBe(true)
  await btn(t, '다시 조작').click()
  await expect.poll(() => shown?.equals(raw)).toBe(true)
  await btn(t, '모니터 표시 일시 정지').click()
  await expect.poll(() => shown).toBeUndefined()
  await btn(t, '모니터 표시 재개').click()
  await expect.poll(() => shown?.equals(raw)).toBe(true)
  await connect.getByRole('button', { name: '닫기' }).click()
  await btn(page, '화면 설정').click()
  await settings.getByRole('button', { name: '표시 종료' }).click()
  await expect.poll(() => active).toBeUndefined()
  await expect(btn(t, '모니터 표시 일시 정지')).not.toBeVisible({ timeout: 6000 })
  await t.close()
})

test('앱 안에서 모니터 옮기기와 전송 실패 후 마지막 그림 재표시', async ({ page, context, request }) => {
  await btn(page, '닫기').click()
  await btn(page, '화면 설정').click()
  const settings = page.getByRole('dialog', { name: '화면 설정' })
  const start = settings.getByRole('button', { name: '모니터에 표시' })
  await start.click()
  await expect.poll(() => active).toBe(4)
  const { pairKey } = await (await request.get(admin + '/api/session')).json()
  const t = await context.newPage()
  await t.goto(guest + '/#key=' + pairKey)
  await btn(t, '편집기로 돌아가기').click()
  await expect.poll(() => !!shown).toBe(true)
  const before = shown!
  failNext = true
  await t.locator('.art canvas').tap()
  await expect.poll(() => failNext).toBe(false)
  await expect.poll(() => shown && !shown.equals(before), { timeout: 6000 }).toBe(true)
  const last = shown!
  await settings.getByRole('button', { name: '2번 모니터 선택' }).click()
  await start.click()
  await expect.poll(() => active).toBe(3)
  await expect.poll(() => shown?.equals(last), { timeout: 6000 }).toBe(true)
  await settings.getByRole('button', { name: '표시 종료' }).click()
  await expect.poll(() => active).toBeUndefined()
  await t.close()
})

test('Mac에서 조작 대상을 바꾸면 태블릿에서 확인하기 전까지 모니터에 표시하지 않는다', async ({
  page,
  context,
  request,
}) => {
  const connect = page.getByRole('dialog', { name: '태블릿 연결' })
  await connect.getByRole('button', { name: '화면 설정' }).click()
  const settings = page.getByRole('dialog', { name: '화면 설정' })
  await settings.getByRole('button', { name: '모니터에 표시' }).click()
  await expect.poll(() => active).toBe(4)
  await settings.getByRole('button', { name: '닫기' }).click()
  async function start() {
    await btn(page, '앱 · 데스크톱').click()
    await btn(page, '창 목록 불러오기').click()
    await page.getByLabel('조작할 창').selectOption('11')
    await btn(page, '앱 조작 시작').click()
    await expect(btn(page, '조작 종료')).toBeVisible()
  }
  await start()
  const { pairKey } = await (await request.get(admin + '/api/session')).json()
  const t = await context.newPage()
  await t.goto(guest + '/#key=' + pairKey)
  await expect.poll(() => shown?.equals(raw)).toBe(true)
  await btn(t, '화면 고정 후 편집').click()
  await expect.poll(() => shown && !shown.equals(raw)).toBe(true)
  await btn(page, '조작 종료').click()
  await start()
  await btn(t, '다시 조작').click()
  await expect(btn(t, '새 화면 조작')).toBeVisible()
  await expect.poll(() => shown).toBeUndefined()
  await expect(btn(t, '모니터 표시 일시 정지')).toBeVisible()
  await btn(t, '새 화면 조작').click()
  await expect.poll(() => shown?.equals(raw)).toBe(true)
  await btn(page, '연결 해제').click()
  await expect.poll(() => active).toBeUndefined()
  await t.close()
})
