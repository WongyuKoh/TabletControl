import { test, expect, type Page } from '@playwright/test'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { resolve } from 'node:path'
import { createHandler } from '../server/relay.mjs'
import { androidRelease, createUpdates } from '../server/updates.mjs'
import { readCode } from './qr'

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const bytes = Buffer.from('TabletControl test android build 2')
const release = androidRelease(
  { packageName: 'local.tabletcontrol.tablet', versionCode: 2, versionName: '1.1' },
  bytes,
)
let mac: Server, guest: Server, origin: string
test.beforeEach(async ({ page }) => {
  guest = createServer().listen(0, '127.0.0.1')
  await once(guest, 'listening')
  const guestPort = (guest.address() as { port: number }).port
  const relay = createHandler({
    dist: resolve('dist'),
    guestPort,
    lan: false,
    updates: createUpdates({ bytes, release }, { versionCode: 3, versionName: '1.2' }),
  })
  guest.on('request', relay)
  mac = createServer(relay).listen(0, '127.0.0.1')
  await once(mac, 'listening')
  origin = 'http://localhost:' + guestPort
  await page.goto('http://127.0.0.1:' + (mac.address() as { port: number }).port)
  await btn(page, '기기 연결').click()
})
test.afterEach(() => {
  for (const server of [mac, guest]) {
    server.close()
    server.closeAllConnections()
  }
})

test('연결을 켜지 않아도 기본 카메라용 설치 QR이 열리고 새 QR을 만들면 이전 주소는 만료된다', async ({
  page,
  request,
}) => {
  await btn(page, '갤럭시 탭 설치 QR').click()
  await expect(page.getByText(/기본 카메라/)).toBeVisible()
  const qr = await readCode(page, '.install-qr svg')
  expect(qr).toMatch(/^http:\/\/localhost:\d+\/api\/updates\/install\/[\w-]{43}\/TabletControl\.apk$/)
  const response = await request.get(qr)
  expect(await response.body()).toEqual(bytes)
  await btn(page, '새 QR 발급').click()
  await expect.poll(() => readCode(page, '.install-qr svg')).not.toBe(qr)
  expect((await request.get(qr)).status()).toBe(404)
  await btn(page, '연결 설정으로 돌아가기').click()
  await expect(btn(page, '연결 시작')).toBeVisible()
})

async function mainAddress(page: Page) {
  await btn(page, '연결 시작').click()
  const { pairKey } = await (await page.request.get(new URL('/api/session', page.url()).href)).json()
  return origin + '/#key=' + pairKey
}

test('같은 버전과 더 높은 버전에서는 설치를 제안하지 않고 연결을 유지한다', async ({ page, browser }) => {
  const address = await mainAddress(page)
  for (const [code, version, caption] of [
    [2, '1.1', '최신 버전입니다'],
    [12, '1.11', 'Mac에서 제공하는 버전보다 최신입니다'],
  ] as const) {
    const tablet = await browser.newPage({
      userAgent: 'Android TabletControlTablet/1.0 TabletControlAndroid/' + code + '/' + version,
    })
    await tablet.goto(address)
    await btn(tablet, '기기 연결').click()
    await expect(tablet.getByText(new RegExp(caption))).toBeVisible()
    await expect(btn(tablet, '업데이트')).toHaveCount(0)
    await tablet.close()
  }
})

test('플랫폼별 빌드 번호를 비교해 업그레이드만 안내하고 나중에 다시 열 수 있다', async ({
  page,
  browser,
}) => {
  const address = await mainAddress(page)
  const tablet = await browser.newPage({
    userAgent: 'Android TabletControlTablet/1.0 TabletControlAndroid/1/1.0',
    viewport: { width: 390, height: 844 },
  })
  await tablet.addInitScript(() => {
    Object.assign(window, {
      TabletControlUpdate: { postMessage: (value: string) => sessionStorage.setItem('native-call', value) },
    })
  })
  await tablet.goto(address)
  await expect(btn(tablet, '업데이트')).toBeEnabled()
  await expect(tablet.locator('.versions')).toContainText('1.1')
  await btn(tablet, '나중에').tap()
  await btn(tablet, '기기 연결').click()
  await btn(tablet, '태블릿 앱 업데이트').click()
  await expect(btn(tablet, '업데이트')).toBeVisible()
  expect(await tablet.evaluate(() => sessionStorage.getItem('native-call'))).toBeNull()
  await btn(tablet, '업데이트').tap()
  expect(await tablet.evaluate(() => sessionStorage.getItem('native-call'))).toBe('check')
  await tablet.close()
  const ipad = await browser.newPage({ userAgent: 'TabletControlTablet/1.0 TabletControlIPad/2/1.1' })
  await ipad.goto(address)
  await expect(ipad.locator('.versions')).toContainText('1.2')
  await expect(ipad.getByText(/Xcode로/)).toBeVisible()
  await expect(btn(ipad, '업데이트')).toHaveCount(0)
  await ipad.close()
})

test('기존 1.0 갤럭시 탭은 기본 카메라를 안내하고 일반 브라우저는 설치를 제안하지 않는다', async ({
  page,
  browser,
}) => {
  const address = await mainAddress(page)
  const legacy = await browser.newPage({
    userAgent: 'Mozilla/5.0 (Linux; Android 14) TabletControlTablet/1.0',
  })
  await legacy.goto(address)
  await expect(legacy.getByText(/기본 카메라/)).toBeVisible()
  await expect(btn(legacy, '업데이트')).toHaveCount(0)
  await legacy.close()
  const web = await browser.newPage({ userAgent: 'Mozilla/5.0 (Linux; Android 14)' })
  await web.goto(address)
  await expect(btn(web, '기기 연결')).toHaveText('Mac 연결됨')
  await btn(web, '기기 연결').click()
  await expect(web.getByText(/업데이트/)).toHaveCount(0)
  await web.close()
})
