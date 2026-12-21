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
      const macServer = createServer(handler)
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
        await expect(page.locator('.tablet-view')).toHaveCount(0)
        expect(await center(page)).toEqual([255, 255, 255, 255])
        const rect = (await canvas(tablet).boundingBox())!
        await tablet.mouse.move(rect.x + rect.width * 0.3, rect.y + rect.height * 0.5)
        await tablet.mouse.down()
        await tablet.mouse.move(rect.x + rect.width * 0.7, rect.y + rect.height * 0.5, { steps: 8 })
        await expect.poll(() => center(page)).toEqual([255, 83, 94, 255])
        await expect(layers(page)).toHaveCount(2)
        await tablet.mouse.up()
        await expect(layers(page)).toHaveCount(3)
        await button(page, '실행 취소').click()
        await expect(layers(tablet)).toHaveCount(2)
        await expect.poll(() => center(tablet)).toEqual([255, 255, 255, 255])
        await button(page, '다시 실행').click()
        await expect(layers(tablet)).toHaveCount(3)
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
        await Promise.all([canvas(tablet).tap(), canvas(page).click()])
        await expect(layers(tablet)).toHaveCount(5)
        await expect(layers(page)).toHaveCount(5)
        await tablet.reload()
        await expect(layers(tablet)).toHaveCount(5)
        await layers(tablet)
          .nth(1)
          .getByRole('button', { name: /^삭제 · / })
          .tap()
        await expect(layers(page)).toHaveCount(4)
        await button(page, '전체 삭제').click()
        await button(page, '모두 지우기').click()
        await expect(layers(tablet)).toHaveCount(1)
        await expect(button(tablet, '전체 삭제')).toBeDisabled()
        await button(tablet, '실행 취소').tap()
        await expect(layers(page)).toHaveCount(4)
        // A reopening host must wait for the shared document before it can edit its saved copy.
        let resume!: () => void
        const pause = new Promise<void>((resolve) => (resume = resolve))
        await page.route(
          '**/api/workspace',
          async (route) => {
            await pause
            await route.continue()
          },
          { times: 1 },
        )
        await page.reload()
        await expect(page.locator('.workspace-loading')).toBeVisible()
        await expect(page.locator('.art')).toHaveCount(1)
        await expect(page.locator('.art').locator('xpath=ancestor::*[@inert]')).toHaveCount(1)
        resume()
        await expect(page.locator('.workspace-loading')).toHaveCount(0)
        await expect(layers(page)).toHaveCount(4)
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
