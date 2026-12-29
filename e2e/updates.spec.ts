import { test, expect, type Page } from '@playwright/test'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { resolve } from 'node:path'
import { createHandler } from '../server/relay.mjs'
import { androidRelease, createUpdates } from '../server/updates.mjs'
import { readCode } from './qr'

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const bytes = Buffer.from('TabletControl test android build 3')
const release = androidRelease(
  { packageName: 'local.tabletcontrol.tablet', versionCode: 3, versionName: '1.2' },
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
  await expect(page.locator('.pair')).toBeVisible()
  const { pairKey } = await (await page.request.get(new URL('/api/session', page.url()).href)).json()
  return origin + '/#key=' + pairKey
}

test('같은 버전과 더 높은 버전에서는 설치를 제안하지 않고 연결을 유지한다', async ({ page, browser }) => {
  const address = await mainAddress(page)
  for (const [code, version, caption] of [
    [3, '1.2', '최신 버전입니다'],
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

test('앱에서 한 번의 확인으로 진행하도록 Android에만 업데이트 창을 요청하고 수동으로 다시 열 수 있다', async ({
  page,
  browser,
}) => {
  const address = await mainAddress(page)
  const tablet = await browser.newPage({
    userAgent: 'Android TabletControlTablet/1.0 TabletControlAndroid/2/1.1',
    viewport: { width: 390, height: 844 },
  })
  const downloads: string[] = []
  tablet.on('request', (req) => {
    if (/updates\/(android\.apk|tablet-link)/.test(req.url())) downloads.push(req.url())
  })
  await tablet.addInitScript(() => {
    Object.assign(window, {
      TabletControlUpdate: {
        postMessage: (value: string) => {
          sessionStorage.setItem('calls', (sessionStorage.getItem('calls') || '') + value + ',')
        },
      },
    })
  })
  const calls = () => tablet.evaluate(() => sessionStorage.getItem('calls'))
  await tablet.goto(address)
  await expect.poll(calls).toBe('check,')
  await expect(tablet.getByRole('dialog')).toHaveCount(0)
  await btn(tablet, '기기 연결').click()
  await expect(btn(tablet, '태블릿 앱 업데이트')).toContainText('1.1 → 1.2')
  await btn(tablet, '태블릿 앱 업데이트').tap()
  await expect.poll(calls).toBe('check,check,')
  await expect(tablet.getByRole('dialog')).toHaveCount(0)
  expect(downloads).toEqual([])
  await tablet.close()
})

test('저장에 실패하면 앱 설치 창을 열지 않는다', async ({ page, browser }) => {
  const tablet = await browser.newPage({
    userAgent: 'Android TabletControlTablet/1.0 TabletControlAndroid/2/1.1',
  })
  await tablet.addInitScript(() => {
    Object.assign(window, {
      TabletControlUpdate: { postMessage: () => sessionStorage.setItem('prompt', 'sent') },
    })
    Object.defineProperty(window, 'tabletControlFlush', {
      configurable: true,
      get: () => () => Promise.reject(new Error('write failed')),
      set: () => {},
    })
  })
  await tablet.goto(await mainAddress(page))
  await expect(tablet.getByRole('alert')).toContainText('작업을 저장하지 못했습니다')
  expect(await tablet.evaluate(() => sessionStorage.getItem('prompt'))).toBeNull()
  await tablet.close()
})

test('iPad는 Apple 배포 링크가 없을 때 기존 Xcode 설치 안내를 유지한다', async ({ page, browser }) => {
  const ipad = await browser.newPage({ userAgent: 'TabletControlTablet/1.0 TabletControlIPad/2/1.1' })
  await ipad.goto(await mainAddress(page))
  await expect(ipad.locator('.versions')).toContainText('1.2')
  await expect(ipad.getByText(/Xcode로/)).toBeVisible()
  await expect(btn(ipad, '업데이트')).toHaveCount(0)
  await expect(btn(ipad, '설치 주소 복사')).toHaveCount(0)
  await ipad.close()
})

const legacyAgent = 'Mozilla/5.0 (Linux; Android 14) TabletControlTablet/1.0'
test('기존 1.0 앱은 QR 없이 설치 주소만 복사하고 브라우저는 설치를 제안하지 않는다', async ({
  page,
  browser,
  request,
}) => {
  const address = await mainAddress(page)
  const legacy = await browser.newPage({ userAgent: legacyAgent, viewport: { width: 390, height: 650 } })
  await legacy.addInitScript(() => {
    document.addEventListener('copy', () => {
      const field = document.activeElement as HTMLInputElement
      sessionStorage.setItem('copied', field.value.slice(field.selectionStart!, field.selectionEnd!))
    })
  })
  await legacy.goto(address)
  const dialog = legacy.getByRole('dialog', { name: '태블릿 앱 업데이트' })
  const field = dialog.getByLabel('APK 설치 주소')
  await expect(field).toBeVisible()
  await expect(dialog).not.toContainText('QR')
  await expect(btn(legacy, '업데이트')).toHaveCount(0)
  const url = await field.inputValue()
  expect(url).toMatch(/^http:\/\/localhost:\d+\/api\/updates\/install\/[\w-]{43}\/TabletControl\.apk$/)
  expect(url).not.toContain(address.split('#key=')[1])
  expect((await request.get(url)).status()).toBe(200)
  expect(await (await request.get(url)).body()).toEqual(bytes)
  await btn(legacy, '설치 주소 복사').tap()
  await expect(dialog.getByRole('status')).toContainText('복사했습니다')
  expect(await legacy.evaluate(() => sessionStorage.getItem('copied'))).toBe(url)
  await btn(legacy, '나중에').tap()
  await expect(dialog).toHaveCount(0)
  await legacy.close()
  const web = await browser.newPage({ userAgent: 'Mozilla/5.0 (Linux; Android 14)' })
  await web.goto(address)
  await expect(btn(web, '기기 연결')).toHaveText('컴퓨터 연결됨')
  await btn(web, '기기 연결').click()
  await expect(web.getByText(/업데이트/)).toHaveCount(0)
  await web.close()
})

test('설치 주소가 외부 경로이면 복사를 차단하고 다시 발급하며 만료 시 갱신할 수 있다', async ({
  page,
  browser,
}) => {
  const legacy = await browser.newPage({ userAgent: legacyAgent })
  let calls = 0
  await legacy.route('**/api/updates/tablet-link', async (route) => {
    calls++
    if (calls === 1) return route.fulfill({ json: { path: '//different.test/file.apk', lifetime: 600000 } })
    if (calls === 2) {
      const response = await route.fetch()
      return route.fulfill({ json: { ...(await response.json()), lifetime: 800 } })
    }
    return route.continue()
  })
  await legacy.goto(await mainAddress(page))
  await expect(legacy.getByRole('alert')).toContainText('주소를 받지 못했습니다')
  await expect(legacy.getByLabel('APK 설치 주소')).toHaveCount(0)
  await btn(legacy, '새 주소 받기').click()
  await expect(btn(legacy, '설치 주소 복사')).toBeEnabled()
  await expect(legacy.getByRole('alert')).toContainText('주소가 만료')
  await btn(legacy, '새 주소 받기').click()
  await expect(btn(legacy, '설치 주소 복사')).toBeEnabled()
  expect(calls).toBe(3)
  await legacy.close()
})
