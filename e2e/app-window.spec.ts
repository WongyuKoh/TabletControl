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

test('같은 앱 안에서 태블릿을 보고 창 이동, 편집 복귀, 표시 종료와 재개를 한다', async ({
  page,
  context,
  request,
}) => {
  const screens = [
    { id: 1, name: '기본 모니터', main: true, x: 0, y: 0, width: 1728, height: 1117 },
    { id: 4, name: '보조 모니터', main: false, x: 1728, y: 0, width: 1920, height: 1080 },
  ]
  let current = screens[0]
  const moves: number[] = []
  const tabletServer = createServer()
  const guestPort = await listen(tabletServer)
  const handler = createHandler({
    dist: resolve('dist'),
    guestPort,
    lan: false,
    displays: {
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
    },
  })
  tabletServer.on('request', handler)
  const macServer = createServer(handler)
  try {
    const host = 'http://127.0.0.1:' + (await listen(macServer))
    await page.setViewportSize({ width: 760, height: 520 })
    await page.goto(host)
    await expect(button(page, '기기 연결')).toHaveText('태블릿 연결')
    const settings = page.getByRole('dialog', { name: '화면 설정' })
    await button(page, '화면 설정').click()
    await expect(button(page, '1번 모니터 선택')).toHaveAttribute('aria-pressed', 'true')
    await button(page, '2번 모니터 선택').click()
    await button(page, '앱 창 이동').click()
    await expect(settings.getByText('보조 모니터').locator('..')).toContainText('앱 위치')
    await button(page, '닫기').click()
    await button(page, '기기 연결').click()
    await button(page, '연결 시작').click()
    await expect(page.locator('.pair')).toBeVisible()
    const { pairKey } = await (await request.get(host + '/api/session')).json()
    const tablet = await context.newPage()
    await tablet.setViewportSize({ width: 820, height: 1180 })
    await tablet.goto('http://127.0.0.1:' + guestPort + '/#key=' + pairKey)
    const image = page.getByAltText('태블릿 화면', { exact: true })
    await expect(image).toBeVisible()
    await expect(page.locator('.pair')).toHaveCount(0)
    await expect(image).toHaveJSProperty('naturalWidth', 820)
    await expect(button(page, '편집기로 돌아가기')).toBeInViewport({ ratio: 1 })
    await expect(button(page, '연결 관리')).toBeInViewport({ ratio: 1 })
    await button(tablet, '편집기로 돌아가기').tap()
    await tablet.setViewportSize({ width: 1180, height: 820 })
    await expect(image).toHaveJSProperty('naturalWidth', 1180)
    await button(tablet, '화면 설정').tap()
    await button(tablet, '1번 모니터 선택').tap()
    await button(tablet, '앱 창 이동').tap()
    await expect.poll(() => moves).toEqual([4, 1])
    await button(tablet, '닫기').tap()
    await expect(image).toBeVisible()
    await button(tablet, '모니터 표시 일시 정지').tap()
    await expect(image).not.toBeVisible()
    await expect(page.getByText('태블릿 화면 대기 중')).toBeVisible()
    await button(tablet, '모니터 표시 재개').tap()
    await expect(image).toBeVisible()
    await button(page, '편집기로 돌아가기').click()
    await expect(image).not.toBeVisible()
    await expect(button(page, '태블릿 화면 보기')).toBeInViewport({ ratio: 1 })
    await button(page, '태블릿 화면 보기').click()
    await expect(image).toBeVisible()
    await button(page, '화면 설정').click()
    await expect(settings.getByText('기본 모니터').locator('..')).toContainText('앱 위치')
    await button(page, '표시 종료').click()
    await expect(image).not.toBeVisible()
    await expect(button(page, '앱에 표시')).toBeEnabled()
    await button(page, '앱에 표시').click()
    await button(page, '닫기').click()
    await expect(image).toBeVisible({ timeout: 7000 })
    await button(page, '연결 관리').click()
    await button(page, '연결 해제').click()
    await expect(image).not.toBeVisible()
    await expect(button(page, '연결 시작')).toBeVisible()
    expect(context.pages()).toEqual([page, tablet])
    await tablet.close()
  } finally {
    macServer.close()
    tabletServer.close()
  }
})
