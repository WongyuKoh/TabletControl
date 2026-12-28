import { test, expect, devices, type APIRequestContext, type Browser, type Page } from '@playwright/test'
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

async function startHost() {
  const tablet = createServer()
  const guestPort = await listen(tablet)
  let attachment: Buffer | undefined
  const handler = createHandler({
    dist: resolve('dist'),
    guestPort,
    preview,
    paste: async (png: Buffer, { autoPaste }: { autoPaste: boolean }) => {
      attachment = png
      return { status: 'copied', message: autoPaste ? '테스트 이미지 수신' : '자동 붙여넣기 꺼짐' }
    },
  })
  const host = createServer(handler)
  tablet.on('request', handler)
  const hostPort = await listen(host)
  const site = createServer((_, res) =>
    res
      .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      .end(
        '<!doctype html><meta name="viewport" content="width=device-width"><title>연결 테스트</title><body style="margin:0;background:#1d6b70;color:white;font:32px sans-serif">연결 테스트</body>',
      ),
  )
  const sitePort = await listen(site)
  return {
    url: `http://127.0.0.1:${hostPort}`,
    guest: `http://127.0.0.1:${guestPort}`,
    site: `http://127.0.0.1:${sitePort}`,
    attachment: () => attachment,
    close() {
      host.close()
      tablet.close()
      site.close()
    },
  }
}

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const canvas = (page: Page) => page.locator('.art canvas')
const layers = (page: Page) => page.locator('.layer')

async function connectHost(page: Page, host: Awaited<ReturnType<typeof startHost>>, request: APIRequestContext) {
  await page.goto(host.url)
  await btn(page, '기기 연결').click()
  await btn(page, '연결 시작').click()
  await expect(page.locator('.pair')).toBeVisible()
  const session = await (await request.get(host.url + '/api/session')).json()
  expect(session.pairKey).toMatch(/^[\w-]{43}$/)
  const close = btn(page, '닫기')
  if (await close.isVisible()) await close.click()
  return host.guest + '/#key=' + session.pairKey
}

async function openGuest(browser: Browser, browserName: string, profile: 'phone' | 'pad', url: string) {
  const device =
    profile === 'phone'
      ? browserName === 'webkit'
        ? devices['iPhone 13']
        : devices['Galaxy S24']
      : browserName === 'webkit'
        ? devices['iPad Pro 11']
        : devices['Galaxy Tab S9']
  const context = await browser.newContext({ ...device, acceptDownloads: true })
  const page = await context.newPage()
  await page.goto(url)
  await expect(canvas(page)).toBeVisible()
  await expectLayers(page, 3)
  return { context, page }
}

async function expectLayers(page: Page, count: number) {
  const toggle = btn(page, '속성 패널')
  const open = (await toggle.getAttribute('aria-pressed')) === 'true'
  if (!open) await toggle.tap()
  await expect(layers(page)).toHaveCount(count)
  if (!open) await toggle.tap()
}

async function expectTouchEditor(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  await expect(btn(page, '펜')).toBeVisible()
  await expect(btn(page, 'PNG 저장')).toBeVisible()
  await canvas(page).tap()
  await expectLayers(page, 4)
  await btn(page, '실행 취소').tap()
  await expectLayers(page, 3)
}

test('휴대폰 브라우저에서 웹 연결 후 터치 편집·실행 취소·PNG 저장이 된다', async ({
  page,
  browser,
  browserName,
  request,
}) => {
  const host = await startHost()
  try {
    const guestUrl = await connectHost(page, host, request)
    const { context, page: phone } = await openGuest(browser, browserName, 'phone', guestUrl)
    try {
      await expectTouchEditor(phone)
      const download = phone.waitForEvent('download')
      await btn(phone, 'PNG 저장').tap()
      const png = readFileSync(await (await download).path())
      expect(png.subarray(1, 4).toString()).toBe('PNG')
      expect(png.readUInt32BE(16)).toBeGreaterThan(0)
      expect(png.readUInt32BE(20)).toBeGreaterThan(0)
    } finally {
      await context.close()
    }
  } finally {
    host.close()
  }
})

test('패드 브라우저에서 웹 연결 후 터치 편집과 오프라인 앱 셸 준비가 된다', async ({
  page,
  browser,
  browserName,
  request,
}) => {
  const host = await startHost()
  try {
    const guestUrl = await connectHost(page, host, request)
    const { context, page: pad } = await openGuest(browser, browserName, 'pad', guestUrl)
    try {
      await expectTouchEditor(pad)
      await expect
        .poll(() => pad.evaluate(() => Boolean(navigator.serviceWorker?.controller)))
        .toBe(true)
      const manifest = await pad.evaluate(async () => {
        const href = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')?.href
        if (!href) return null
        const response = await fetch(href, { cache: 'no-store' })
        return response.ok ? await response.json() : null
      })
      expect(manifest?.display).toBe('standalone')
      expect(manifest?.start_url).toBe('/')
      await context.setOffline(true)
      await pad.reload()
      await expect(canvas(pad)).toBeVisible()
      await expectLayers(pad, 3)
      await context.setOffline(false)
    } finally {
      await context.close()
    }
  } finally {
    host.close()
  }
})

test('데스크톱 브라우저에서 로컬 주소의 휴대폰·태블릿·데스크톱 웹 캡처를 구분해 가져온다 @cdp', async ({
  page,
  browserName,
  request,
}) => {
  test.skip(browserName !== 'chromium', '실제 Chrome 캡처는 Chromium 실행에서 한 번만 검증합니다.')
  test.setTimeout(120_000)
  const host = await startHost()
  try {
    await connectHost(page, host, request)
    await page.setViewportSize({ width: 1440, height: 900 })
    for (const [device, width, height] of [
      ['phone', 780, 1688],
      ['tablet', 2048, 2732],
      ['desktop', 2880, 1800],
    ] as const) {
      await btn(page, '기기 연결').click()
      await page.getByText('localhost 웹을 기기 크기로 캡처').click()
      await page.getByLabel('localhost 웹 주소').fill(host.site)
      await page.getByLabel('캡처 기기').selectOption(device)
      await btn(page, '웹 캡처').click()
      await expect(canvas(page)).toHaveAttribute('width', String(width), { timeout: 20000 })
      await expect(canvas(page)).toHaveAttribute('height', String(height))
    }
  } finally {
    host.close()
  }
})
