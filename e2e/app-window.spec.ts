import { test, expect, type Page } from '@playwright/test'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer, type RequestListener, type Server } from 'node:http'
import { resolve } from 'node:path'
import { createHandler } from '../server/relay.mjs'

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as { port: number }).port
}
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const canvas = (page: Page) => page.locator('.art canvas')
const center = (page: Page) =>
  canvas(page).evaluate((c: HTMLCanvasElement) =>
    Array.from(c.getContext('2d')!.getImageData(c.width / 2, c.height / 2, 1, 1).data),
  )
const layers = (page: Page) => page.locator('.layer')
const screens = [
  { id: 1, name: '기본 모니터', main: true, x: 0, y: 0, width: 1728, height: 1117 },
  { id: 4, name: '보조 모니터', main: false, x: 1728, y: 0, width: 1920, height: 1080 },
]
for (const desktop of [true, false]) {
  test(
    (desktop ? 'Mac 앱' : '웹') + '의 현재 작업을 태블릿과 양방향으로 동기화한다',
    async ({ page, context, request }) => {
      let current = screens[0]
      const moves: number[] = []
      const tabletServer = createServer()
      const guestPort = await listen(tabletServer)
      const handler = createHandler({
        dist: resolve('dist'),
        guestPort,
        lan: false,
        displays: desktop
          ? {
              appWindow: {
                listDisplays: () => screens.map((d) => ({ ...d, current: d === current })),
                get screen() {
                  return { id: current.id, name: current.name }
                },
                move: async (id: number) => {
                  current = screens.find((d) => d.id === id)!
                  moves.push(id)
                },
              },
            }
          : undefined,
      })
      tabletServer.on('request', handler)
      let delayWorkspace: Promise<void> | undefined
      const macServer = createServer(async (req, res) => {
        if (delayWorkspace && req.method === 'GET' && req.url === '/api/workspace') await delayWorkspace
        return handler(req, res)
      })
      try {
        const host = 'http://127.0.0.1:' + (await listen(macServer))
        await page.goto(host)
        await expect(button(page, '기기 연결')).toHaveText('태블릿 연결')
        const settings = page.getByRole('dialog', { name: '화면 설정' })
        if (desktop) {
          await button(page, '화면 설정').click()
          await expect(button(page, '1번 모니터 선택')).toHaveAttribute('aria-pressed', 'true')
          await button(page, '2번 모니터 선택').click()
          await button(page, '앱 창 이동').click()
          await expect(settings.getByText('보조 모니터').locator('..')).toContainText('앱 위치')
          await button(page, '닫기').click()
        }
        await button(page, '파일 메뉴').click()
        await button(page, '빈 화면 만들기').click()
        await expect(layers(page)).toHaveCount(1)
        await canvas(page).click({ position: { x: 24, y: 24 } })
        await expect(layers(page)).toHaveCount(2)
        await button(page, '기기 연결').click()
        await button(page, '연결 시작').click()
        await expect(page.locator('.pair')).toBeVisible()
        const { pairKey } = await (await request.get(host + '/api/session')).json()
        const tablet = await context.newPage()
        await tablet.setViewportSize({ width: 820, height: 1180 })
        let projections = 0
        tablet.on('request', (r) => {
          if (r.url().includes('/api/display-frame')) projections++
        })
        await tablet.goto('http://127.0.0.1:' + guestPort + '/#key=' + pairKey)
        await expect(tablet.locator('.filename')).toContainText('새 디자인')
        await expect(canvas(tablet)).toHaveAttribute('width', '1440')
        await expect(layers(tablet)).toHaveCount(2)
        await expect(page.locator('.pair')).toHaveCount(0)
        await expect(button(page, '태블릿 화면')).toHaveCount(0)
        await expect(button(tablet, '태블릿 화면')).toHaveCount(0)
        await expect(page.locator('.tablet-view')).toHaveCount(0)
        expect(await center(page)).toEqual([255, 255, 255, 255])
        const rect = (await canvas(tablet).boundingBox())!
        await tablet.mouse.move(rect.x + rect.width * 0.3, rect.y + rect.height * 0.5)
        await tablet.mouse.down()
        await tablet.mouse.move(rect.x + rect.width * 0.7, rect.y + rect.height * 0.5, { steps: 8 })
        await expect.poll(() => center(page)).toEqual([255, 83, 94, 255])
        await expect(layers(page)).toHaveCount(2)
        await tablet.mouse.up()
        await expect(page.locator('.layer-name canvas')).toHaveCount(1)
        await expect(layers(page)).toHaveCount(2)
        await button(page, '실행 취소').click()
        await expect(layers(tablet)).toHaveCount(2)
        await expect.poll(() => center(tablet)).toEqual([255, 255, 255, 255])
        await button(page, '다시 실행').click()
        await expect.poll(() => center(tablet)).toEqual([255, 83, 94, 255])
        await expect(layers(tablet)).toHaveCount(2)
        await button(tablet, '태블릿').click()
        await expect(button(page, '태블릿')).toHaveAttribute('aria-pressed', 'true')
        if (desktop) {
          await button(tablet, '화면 설정').tap()
          await button(tablet, '1번 모니터 선택').tap()
          await button(tablet, '앱 창 이동').tap()
          await expect.poll(() => moves).toEqual([4, 1])
          await button(tablet, '닫기').tap()
          await button(page, '화면 설정').click()
          await expect(settings.getByText('기본 모니터').locator('..')).toContainText('앱 위치')
          await button(page, '닫기').click()
        }
        // Both clients append to the same layer. Neither stroke may be dropped.
        const mark = async (client: Page, x: number) => {
          const r = (await canvas(client).boundingBox())!
          await client.mouse.move(r.x + r.width * x, r.y + r.height * 0.2)
          await client.mouse.down()
          await client.mouse.move(r.x + r.width * x, r.y + r.height * 0.4)
        }
        await Promise.all([mark(tablet, 0.25), mark(page, 0.75)])
        await Promise.all([tablet.mouse.up(), page.mouse.up()])
        const strokes = (client: Page) =>
          canvas(client).evaluate((c: HTMLCanvasElement) =>
            [0.25, 0.75].map(
              (x) => c.getContext('2d')!.getImageData(c.width * x, c.height * 0.3, 1, 1).data[1],
            ),
          )
        for (const client of [page, tablet]) {
          await expect.poll(() => strokes(client)).toEqual([83, 83])
          await expect(layers(client)).toHaveCount(2)
        }
        await button(tablet, '레이어 추가').tap()
        await expect(layers(page)).toHaveCount(3)
        await tablet.reload()
        await expect(layers(tablet)).toHaveCount(3)
        await expect.poll(() => strokes(tablet)).toEqual([83, 83])
        await layers(tablet)
          .nth(1)
          .getByRole('button', { name: /^삭제 · / })
          .tap()
        await expect(layers(page)).toHaveCount(2)
        await button(page, '전체 삭제').click()
        await button(page, '모두 지우기').click()
        await expect(layers(tablet)).toHaveCount(1)
        await expect(button(tablet, '전체 삭제')).toBeDisabled()
        await button(tablet, '실행 취소').tap()
        await expect(layers(page)).toHaveCount(2)
        // A reopening host must wait for the shared document before it can edit its saved copy.
        let resume!: () => void
        delayWorkspace = new Promise<void>((resolve) => (resume = resolve))
        await page.reload()
        await expect(page.locator('.workspace-loading')).toBeVisible()
        await expect(page.locator('.art')).toHaveCount(1)
        await expect(page.locator('.art').locator('xpath=ancestor::*[@inert]')).toHaveCount(1)
        resume()
        await expect(page.locator('.workspace-loading')).toHaveCount(0)
        await expect(layers(page)).toHaveCount(2)
        await button(tablet, '파일 메뉴').click()
        await button(tablet, '빈 화면 만들기').click()
        await expect(layers(page)).toHaveCount(1)
        await button(page, '기기 연결').click()
        await button(page, '연결 해제').click()
        await expect(button(page, '연결 시작')).toBeVisible()
        await expect(button(tablet, '기기 연결')).toHaveText('Mac 연결', { timeout: 6500 })
        expect(context.pages()).toEqual([page, tablet])
        expect(projections).toBe(0)
        await tablet.close()
      } finally {
        macServer.close()
        tabletServer.close()
      }
    },
  )
}

test('화면 고정과 획 저장이 늦어져도 Mac에서 첫 획이 유지되고 입력 취소는 곧바로 반영된다', async ({
  page,
  browser,
  request,
}) => {
  const frame = readFileSync('src/alpine.jpg')
  const tabletServer = createServer()
  const guestPort = await listen(tabletServer)
  const handler = createHandler({
    dist: resolve('dist'),
    guestPort,
    lan: false,
    displays: { appWindow: { screen: screens[0], listDisplays: () => screens } },
    controllers: {
      listWindows: async () => [{ id: 11, app: '모의 앱', title: '포스터' }],
      openMac: async () => ({ frame: async () => frame, close: async () => {} }),
    },
  })
  let pending: { url: string; start: () => void; resume: Promise<void> } | undefined
  function holdPut(path: 'workspace' | 'workspace-preview') {
    const started = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    pending = { url: '/api/' + path, start: started.resolve, resume: resume.promise }
    return { started: started.promise, release: resume.resolve }
  }
  const relay: RequestListener = async (req, res) => {
    if (pending && req.method === 'PUT' && req.url === pending.url) {
      const delay = pending
      pending = undefined
      delay.start()
      await delay.resume
    }
    handler(req, res)
  }
  tabletServer.on('request', relay)
  const macServer = createServer(relay)
  const tablet = await browser.newPage({ viewport: { width: 820, height: 1180 }, hasTouch: true })
  try {
    const host = 'http://127.0.0.1:' + (await listen(macServer))
    await page.goto(host)
    await button(page, '기기 연결').click()
    await button(page, '연결 시작').click()
    await expect(page.locator('.pair')).toBeVisible()
    await expect(page.locator('dialog fieldset')).toBeEnabled()
    await button(page, '앱 · 데스크톱').click()
    await button(page, '창 목록 불러오기').click()
    await page.getByLabel('조작할 창').selectOption('11')
    await button(page, '앱 조작 시작').click()
    await expect(button(page, '조작 종료')).toBeVisible()
    const { pairKey } = await (await request.get(host + '/api/session')).json()
    await tablet.goto('http://127.0.0.1:' + guestPort + '/#key=' + pairKey)
    await expect(button(tablet, '화면 고정 후 편집')).toBeEnabled()
    await expect(button(page, '태블릿 화면')).toHaveCount(0)
    const previews: { version: number; preview: { w: number } | null }[] = []
    tablet.on('request', (r) => {
      if (r.url().endsWith('/api/workspace-preview')) previews.push(r.postDataJSON())
    })
    const freeze = holdPut('workspace')
    await button(tablet, '화면 고정 후 편집').click()
    await freeze.started
    const base = await center(tablet)
    const frameWidth = Number(await canvas(tablet).getAttribute('width'))
    const rect = (await canvas(tablet).boundingBox())!
    const move = (x: number, steps = 1) =>
      tablet.mouse.move(rect.x + rect.width * x, rect.y + rect.height / 2, { steps })
    await move(0.3)
    await tablet.mouse.down()
    await move(0.7, 10)
    await expect.poll(() => center(tablet)).not.toEqual(base)
    const ink = await center(tablet)
    expect(previews).toHaveLength(0)
    const saved = tablet.waitForResponse((r) => r.url().endsWith('/api/workspace') && r.ok())
    freeze.release()
    const { version } = await (await saved).json()
    await expect(layers(page)).toHaveCount(1)
    await expect.poll(() => center(page)).toEqual(ink)
    // Hold the pen still past the relay's four-second expiry, without another pointer event.
    await tablet.waitForTimeout(4300)
    expect(await center(page)).toEqual(ink)
    expect(previews.length).toBeGreaterThan(1)
    expect(previews.every((p) => p.version === version && p.preview)).toBe(true)

    const stroke = holdPut('workspace')
    await tablet.mouse.up()
    await stroke.started
    await expect(layers(tablet)).toHaveCount(2)
    // Even if saving takes longer than the relay's preview expiry, keep the stroke visible.
    await tablet.waitForTimeout(4300)
    expect(previews.every((p) => p.preview)).toBe(true)
    expect(await center(page)).toEqual(ink)
    await expect(layers(page)).toHaveCount(1)
    stroke.release()
    await expect(layers(page)).toHaveCount(2)
    expect(await center(page)).toEqual(await center(tablet))

    await button(tablet, '실행 취소').click()
    await expect(layers(page)).toHaveCount(1)
    await expect.poll(() => center(page)).toEqual(base)
    // Stall one request, then check that only the latest movement and an explicit cancel follow.
    const before = previews.length
    const first = holdPut('workspace-preview')
    await move(0.3)
    await tablet.mouse.down()
    await first.started
    await move(0.7, 12)
    expect(previews).toHaveLength(before + 1)
    first.release()
    await expect.poll(() => center(page)).not.toEqual(base)
    expect(previews).toHaveLength(before + 2)
    expect(previews.at(-1)?.preview?.w).toBeGreaterThanOrEqual(frameWidth * 0.4)
    await tablet.keyboard.press('h')
    await tablet.mouse.up()
    await expect.poll(() => center(page), { timeout: 2000 }).toEqual(base)
    expect(previews.at(-1)?.preview).toBeNull()
    await expect(layers(page)).toHaveCount(1)

    // A new local canvas must never paint the old document's remote preview, even before the PUT.
    await tablet.keyboard.press('p')
    await move(0.3)
    await tablet.mouse.down()
    await move(0.7, 6)
    await expect.poll(() => center(page)).not.toEqual(base)
    const replace = holdPut('workspace')
    await button(page, '파일 메뉴').click()
    await button(page, '빈 화면 만들기').click()
    await replace.started
    const white = [255, 255, 255, 255]
    expect(await center(page)).toEqual(white)
    const replaced = page.waitForResponse((r) => r.url().endsWith('/api/workspace') && r.ok())
    replace.release()
    await replaced
    await tablet.mouse.up()
    await expect(tablet.locator('.filename')).toContainText('새 디자인')
    await expect(layers(tablet)).toHaveCount(1)
    expect(await center(tablet)).toEqual(white)
  } finally {
    await tablet.close()
    macServer.close()
    tabletServer.close()
  }
})
