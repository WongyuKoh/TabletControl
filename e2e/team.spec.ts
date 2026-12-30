import { test, expect, type Page } from '@playwright/test'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { resolve } from 'node:path'
import { readCode } from './qr'
import { createHandler } from '../server/relay.mjs'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const canvas = (p: Page) => p.locator('.art canvas')
const pixel = (p: Page) =>
  canvas(p).evaluate((c: HTMLCanvasElement) =>
    Array.from(c.getContext('2d')!.getImageData(c.width / 2, c.height / 2, 1, 1).data),
  )
const picture = readFileSync('src/alpine.jpg')
let host: Server, guest: Server, admin: string
let texts: string[], inputs: number, apps: string[], urls: string[]
let rejectEdits: boolean
test.beforeEach(async ({ page }) => {
  rejectEdits = false
  texts = []
  inputs = 0
  apps = []
  urls = []
  guest = createServer().listen(0, '127.0.0.1')
  await once(guest, 'listening')
  const guestPort = (guest.address() as { port: number }).port
  const adapter = {
    frame: async () => picture,
    input: async () => {
      inputs++
    },
    close: async () => {},
  }
  const handler = createHandler({
    dist: resolve('dist'),
    guestPort,
    lan: false,
    pasteText: async (text: string) => {
      texts.push(text)
      return { status: 'pasted', message: '문구 붙여넣기 확인' }
    },
    controllers: {
      chooseApp: async () => ({ id: 'app42', name: 'Sketch' }),
      openApp: async ({ appId }: { appId: string }) => {
        apps.push(appId)
        return adapter
      },
      openWeb: async ({ url }: { url: string }) => {
        urls.push(url)
        return adapter
      },
    },
  })
  guest.on('request', (req, res) => {
    if (rejectEdits && req.url === '/api/layers' && req.method === 'PUT') {
      res.writeHead(503).end()
      return
    }
    return handler(req, res)
  })
  host = createServer(handler).listen(0, '127.0.0.1')
  await once(host, 'listening')
  admin = 'http://127.0.0.1:' + (host.address() as { port: number }).port
  await page.goto(admin)
  await expect(button(page, '화면 공유')).toBeVisible()
})
test.afterEach(() => {
  guest.close()
  host.close()
})

async function invite(p: Page, name = '소라') {
  await button(p, '화면 공유').click()
  await p.getByLabel('참여자 이름').fill(name)
  await button(p, '초대 링크 만들기').click()
  return p.getByLabel('참여자 초대 주소').inputValue()
}

test('설치한 태블릿 앱에서는 참여자 링크로만 참여하고 브라우저와 같은 레이어를 연다', async ({
  page,
  browser,
  request,
}) => {
  await button(page, '화면 공유').click()
  await button(page, '공유 연결 켜기').click()
  await button(page, '현재 화면으로 공동 편집 시작').click()
  const url = await invite(page)
  const { origin } = new URL(url)
  const { pairKey } = await (await request.get(admin + '/api/session')).json()
  await button(page, '닫기').click()
  const tablet = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true })
  await tablet.goto(origin)
  await button(tablet, '기기 연결').click()
  await button(tablet, '초대 링크로 참여').click()
  const field = tablet.getByLabel('참여자 초대 링크')
  for (const [address, message] of [
    [origin, '전체를 붙여넣으세요'],
    [admin + new URL(url).hash, '다른 서버의 초대'],
    [origin + '/#key=' + pairKey, '메인 전용 주소'],
  ]) {
    await field.fill(address)
    await button(tablet, '참여하기').click()
    await expect(tablet.getByRole('alert')).toContainText(message)
    expect(await tablet.evaluate(() => localStorage.getItem('paired'))).toBeNull()
  }
  await field.fill(url)
  await button(tablet, '참여하기').click()
  await expect(button(tablet, '기기 연결')).toContainText('소라')
  await expect(button(tablet, 'T3 Code에 첨부')).toHaveCount(0)
  await expect(button(tablet, '화면 설정')).toHaveCount(0)
  await expect(canvas(tablet)).toBeVisible()
  await canvas(tablet).tap()
  await expect(button(page, '소라 레이어')).toContainText('1')
  const web = await browser.newPage()
  await web.goto(url)
  await expect(web.locator('.layer-name').getByText('펜', { exact: true })).toBeVisible()
  await expect(button(web, '기기 연결')).toContainText('소라')
  expect(web.url()).toBe(origin + '/')
  await tablet.close()
  await web.close()
})

test('네이티브 태블릿에서 메인 작업을 동기화하고 연결 키를 새 창에 남기지 않는다', async ({
  page,
  browser,
}) => {
  await button(page, '기기 연결').click()
  await button(page, '연결 시작').click()
  await expect(page.locator('.pair')).toBeVisible()
  const address = await readCode(page, '.pair > svg')
  const { origin } = new URL(address)
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 TabletControlTablet/1.0',
    hasTouch: true,
    viewport: { width: 1280, height: 800 },
  })
  let tablet = await context.newPage()
  await tablet.goto(address)
  await expect(page.locator('.pair')).toHaveCount(0)
  await expect(button(tablet, '기기 연결')).toHaveText('컴퓨터 연결됨')
  expect(tablet.url()).toBe(origin + '/')
  expect(await tablet.evaluate(() => localStorage.getItem('paired'))).toBeNull()
  const before = await pixel(page)
  await canvas(tablet).tap()
  await expect.poll(() => pixel(page)).not.toEqual(before)
  await tablet.reload()
  await expect(button(tablet, '기기 연결')).toHaveText('컴퓨터 연결됨')
  await button(tablet, '실행 취소').tap()
  await expect.poll(() => pixel(page)).toEqual(before)
  await tablet.close()
  tablet = await context.newPage()
  await tablet.goto(address)
  await button(tablet, '다시 실행').tap()
  await expect.poll(() => pixel(page)).not.toEqual(before)
  await button(tablet, '기기 연결').click()
  await expect(button(tablet, '컴퓨터 선택')).toBeVisible()
  await button(tablet, '컴퓨터 선택').click()
  await expect.poll(() => tablet.evaluate(() => sessionStorage.getItem('paired'))).toBeNull()
  const clean = await context.newPage()
  await clean.goto(origin)
  await expect(button(clean, '다시 연결')).toBeVisible()
  await expect(canvas(clean)).toHaveCount(0)
  await expect(button(page, '기기 연결')).toHaveText('연결 관리')
  await context.close()
})

test('같은 태블릿 앱에서 참여자별 개인 작업을 분리하고 원래 초대로 돌아오면 복원한다', async ({
  page,
  browser,
}) => {
  await button(page, '화면 공유').click()
  await button(page, '공유 연결 켜기').click()
  await button(page, '현재 화면으로 공동 편집 시작').click()
  const first = await invite(page, '혜원')
  expect((await readCode(page, '.invite > svg')) === first).toBe(true)
  await button(page, '닫기').click()
  const second = await invite(page, '해준')
  await button(page, '닫기').click()
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 TabletControlTablet/1.0',
    hasTouch: true,
    viewport: { width: 820, height: 1180 },
  })
  const enter = async (url: string) => {
    const tab = await context.newPage()
    await tab.goto(url)
    return tab
  }
  const a = await enter(first)
  await expect(button(a, '메인 레이어')).toBeVisible()
  await button(a, '화면 공유').click()
  await button(a, '혼자 편집하기').click()
  await button(a, '텍스트').click()
  await canvas(a).tap()
  await a.getByLabel('텍스트 내용').fill('개인 메모')
  await button(a, '텍스트 적용').click()
  await button(a, '파일 메뉴').click()
  await expect(a.getByText(/마지막 작업 하나가 자동 저장됩니다/)).toBeVisible()
  await a.close()
  const b = await enter(second)
  await expect(button(b, '기기 연결')).toContainText('해준')
  await expect(button(b, '메인 레이어')).toBeVisible()
  await expect(button(b, '화면 설정')).toHaveCount(0)
  await expect(button(b, 'T3 Code에 첨부')).toHaveCount(0)
  await expect(b.getByText('개인 메모')).toHaveCount(0)
  await canvas(b).tap()
  await expect(button(page, '해준 레이어')).toContainText('1')
  await b.close()
  const returned = await enter(first)
  await button(returned, '편집기로 돌아가기').click()
  await expect(returned.locator('.layer-name').getByText('개인 메모')).toBeVisible()
  await context.close()
})

test('Mac 앱의 초대 참여는 링크만 전용 창에 넘기고 현재 편집과 공유를 유지한다', async ({ page }) => {
  const opened: string[] = []
  await page.exposeFunction('acceptInvite', (value: string) => opened.push(value))
  await page.addInitScript(() => {
    const bridge = { postMessage: (window as any).acceptInvite }
    Object.defineProperty(window, 'webkit', { value: { messageHandlers: { joinInvitation: bridge } } })
  })
  await page.reload()
  await canvas(page).click()
  const before = await pixel(page)
  await button(page, '화면 공유').click()
  await button(page, '초대 링크로 참여').click()
  const field = page.getByLabel('참여자 초대 링크')
  await field.fill('file:///tmp/#key=' + 'x'.repeat(43))
  await button(page, '참여하기').click()
  await expect(page.getByRole('alert')).toContainText('참여자 초대 링크')
  expect(opened).toEqual([])
  const link = 'https://tablet.example/#key=' + 'a'.repeat(43)
  await field.fill(link)
  await field.press('Enter')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(opened).toEqual([link])
  expect(await pixel(page)).toEqual(before)
  await expect(button(page, '기기 연결')).toHaveText('태블릿 연결')
})

test('공동 화면에서 참여자별 표시, 한 항목 가져오기와 독립적인 실행 취소, 초대 해제', async ({
  page,
  browser,
}) => {
  await button(page, '화면 공유').click()
  await button(page, '공유 연결 켜기').click()
  await button(page, '현재 화면으로 공동 편집 시작').click()
  const url = await invite(page)
  await button(page, '닫기').click()
  const t = await browser.newPage({ viewport: { width: 820, height: 1180 } })
  await t.goto(url)
  await expect(button(t, '메인 레이어')).toContainText('2')
  await expect(button(t, '펜')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(t, 'T3 Code에 첨부')).toHaveCount(0)
  await expect(button(t, '부분 첨부')).toHaveCount(0)
  await expect(button(t, 'T3 Code 문구 작성')).toHaveCount(0)
  await expect(button(t, 'PNG 저장')).toBeVisible()
  const before = await pixel(page)
  await canvas(t).click()
  await expect(button(page, '소라 레이어')).toContainText('1')
  await expect.poll(() => pixel(page)).not.toEqual(before)
  await button(page, '숨기기 · 소라 레이어').click()
  await expect.poll(() => pixel(page)).toEqual(before)
  await button(page, '표시 · 소라 레이어').click()
  await button(page, '소라 레이어').click()
  await button(page, '가져오기 · 소라 · 펜').click()
  await expect(page.locator('.layer')).toHaveCount(4)
  await expect(button(t, '메인 레이어')).toContainText('3')
  await button(t, '실행 취소').click()
  await expect(button(page, '소라 레이어')).toContainText('0')
  await expect.poll(() => pixel(page)).not.toEqual(before)
  await button(page, '실행 취소').click()
  await expect.poll(() => pixel(page)).toEqual(before)
  await button(page, '다시 실행').click()
  await button(page, 'T3 Code 문구 작성').click()
  await page.getByLabel('T3 Code 요청 문구').fill('테스트 문구\n줄 바꿈')
  await button(page, 'T3 Code에 문구 붙여넣기').click()
  await expect(page.getByText('문구 붙여넣기 확인')).toBeVisible()
  expect(texts).toEqual(['테스트 문구\n줄 바꿈'])
  await button(page, '닫기').click()
  await button(page, '화면 공유').click()
  await button(page, '소라 초대 해제').click()
  await button(page, '소라 초대 해제').click()
  await expect(t.getByText(/연결이 만료되었습니다/)).toBeVisible({ timeout: 6500 })
  await expect(button(page, '소라 초대 해제')).toHaveCount(0)
  await button(page, '닫기').click()
  await expect(page.locator('.layer')).toHaveCount(4)
  await t.close()
})

test('초대 후 공동 편집을 시작하면 대기 중인 참여자가 곧바로 그리고 텍스트를 수정한다', async ({
  page,
  browser,
}) => {
  await button(page, '화면 공유').click()
  await button(page, '공유 연결 켜기').click()
  await button(page, '닫기').click()
  const t = await browser.newPage({ viewport: { width: 820, height: 1180 }, hasTouch: true })
  await t.goto(await invite(page))
  await expect(t.getByText('Mac 화면 대기 중')).toBeVisible()
  await button(page, '현재 화면으로 공동 편집 시작').click()
  await expect(button(t, '메인 레이어')).toContainText('2')
  await canvas(t).tap()
  await expect(button(page, '소라 레이어')).toContainText('1')
  await button(t, '텍스트').tap()
  await canvas(t).tap()
  await t.getByLabel('텍스트 내용').fill('첫 문구')
  await button(t, '텍스트 적용').tap()
  await button(page, '소라 레이어').click()
  await expect(page.getByLabel('선택 · 소라 · 펜')).toBeVisible()
  const sharedText = async () => {
    const { token } = await (await page.request.get(admin + '/api/session')).json()
    const headers = { authorization: 'Bearer ' + token }
    const { board, people } = await (await page.request.get(admin + '/api/team', { headers })).json()
    const owner = people.find((p: { name: string }) => p.name === '소라').id
    const { layers } = await (
      await page.request.get(admin + '/api/layers?board=' + board.id + '&owner=' + owner, { headers })
    ).json()
    return layers.find((layer: { kind: string }) => layer.kind === 'text')?.text
  }
  await expect.poll(sharedText).toBe('첫 문구')
  await button(t, '텍스트 수정').tap()
  await t.getByLabel('텍스트 내용').fill('위로 이동')
  await button(t, '텍스트 적용').tap()
  await expect.poll(sharedText).toBe('위로 이동')
  await expect(button(page, '소라 레이어')).toContainText('2')
  await expect(button(t, 'T3 Code 문구 작성')).toHaveCount(0)
  await t.setViewportSize({ width: 390, height: 844 })
  await expect(button(t, '화면 공유').getByText('공동 편집')).toBeInViewport({ ratio: 1 })
  expect(texts).toEqual([])
  expect(inputs).toBe(0)
  await t.close()
})

test('두 참여자의 도형과 펜은 분리되고 가져온 도형은 복사한 사람만 수정한다', async ({ page, browser }) => {
  await button(page, '화면 공유').click()
  await button(page, '공유 연결 켜기').click()
  await button(page, '현재 화면으로 공동 편집 시작').click()
  const first = await browser.newPage()
  const second = await browser.newPage()
  await first.goto(await invite(page))
  await button(page, '닫기').click()
  await second.goto(await invite(page, '지우'))
  await button(page, '닫기').click()
  await expect(button(first, '지우 레이어')).toBeVisible()
  await expect(button(second, '소라 레이어')).toBeVisible()
  await button(first, '사각형').click()
  const { x, y, width, height } = (await canvas(first).boundingBox())!
  await first.mouse.move(x + width * 0.2, y + height * 0.2)
  await first.mouse.down()
  await first.mouse.move(x + width * 0.4, y + height * 0.4, { steps: 5 })
  await first.mouse.up()
  await canvas(second).click()
  await expect(button(first, '지우 레이어')).toContainText('1')
  await button(second, '소라 레이어').click()
  await button(second, '가져오기 · 소라 · 사각형').click()
  await expect(button(page, '지우 레이어')).toContainText('2')
  await second
    .locator('.layer.chosen')
    .getByRole('button', { name: /^삭제 · / })
    .click()
  await expect(button(page, '지우 레이어')).toContainText('1')
  await expect(button(page, '소라 레이어')).toContainText('1')
  await expect(first.locator('.layer-name').getByText('사각형')).toBeVisible()
  await Promise.all([first.close(), second.close()])
})

test('참여자가 혼자 편집한 작업은 새로고침해도 자동 입장으로 덮어쓰지 않는다', async ({ page, browser }) => {
  await button(page, '화면 공유').click()
  await button(page, '공유 연결 켜기').click()
  await button(page, '현재 화면으로 공동 편집 시작').click()
  const t = await browser.newPage()
  await t.goto(await invite(page))
  await button(page, '닫기').click()
  await expect(button(t, '메인 레이어')).toContainText('2')
  await button(t, '화면 공유').click()
  await button(t, '혼자 편집하기').click()
  await button(t, '텍스트').click()
  await canvas(t).click()
  await t.getByLabel('텍스트 내용').fill('내 기기에만')
  await button(t, '텍스트 적용').click()
  await expect(t.locator('.layer-name').getByText('내 기기에만')).toBeVisible()
  await button(t, '파일 메뉴').click()
  await expect(t.getByText(/마지막 작업 하나가 자동 저장됩니다/)).toBeVisible()
  await t.reload()
  await expect(button(t, '공동 편집 열기')).toBeVisible()
  await button(t, '편집기로 돌아가기').click()
  await expect(t.locator('.layer-name').getByText('내 기기에만')).toBeVisible()
  await expect(button(page, '소라 레이어')).toContainText('0')
  await button(t, '화면 공유').click()
  await button(t, '공동 편집 열기').click()
  await expect(button(t, '메인 레이어')).toContainText('2')
  await expect(t.locator('.layer-name').getByText('내 기기에만')).toHaveCount(0)
  await t.close()
})

test('전송하지 못한 참여자 그림을 재접속 때 서버의 빈 레이어로 대체하지 않는다', async ({
  page,
  browser,
}) => {
  await button(page, '화면 공유').click()
  await button(page, '공유 연결 켜기').click()
  await button(page, '현재 화면으로 공동 편집 시작').click()
  const t = await browser.newPage()
  rejectEdits = true
  await t.goto(await invite(page))
  await button(page, '닫기').click()
  await expect(button(t, '메인 레이어')).toContainText('2')
  await canvas(t).click()
  await expect(button(t, '동기화 다시 시도')).toBeVisible()
  await button(t, '파일 메뉴').click()
  await expect(t.getByText(/마지막 작업 하나가 자동 저장됩니다/)).toBeVisible()
  await t.reload()
  await expect(button(t, '공동 편집 열기')).toBeVisible()
  await button(t, '편집기로 돌아가기').click()
  await expect(t.locator('.layer-name').getByText('펜', { exact: true })).toBeVisible()
  await expect(button(page, '소라 레이어')).toContainText('0')
  await t.close()
})

test('연결 파일과 웹 주소 저장 후 바로 연결, 참여자 실시간 화면은 캡처와 편집만 가능', async ({
  page,
  browser,
}) => {
  await button(page, '기기 연결').click()
  await button(page, '연결 시작').click()
  await expect(page.locator('.pair')).toBeVisible()
  await expect(page.locator('dialog fieldset')).toBeEnabled()
  await page.getByLabel('localhost 웹 주소').fill('https://example.org/test')
  await button(page, '웹 주소 저장').click()
  await button(page, '닫기').click()
  await page.reload()
  await button(page, '바로 연결').click()
  await expect(page.getByAltText('Mac 공유 화면')).toBeVisible()
  expect(urls).toEqual(['https://example.org/test'])
  await button(page, '편집기로 돌아가기').click()
  await button(page, '기기 연결').click()
  await button(page, '조작 종료').click()
  await button(page, '앱 · 데스크톱').click()
  await button(page, '앱 파일 선택').click()
  await button(page, '선택한 앱 연결').click()
  await expect(page.getByAltText('Mac 공유 화면')).toBeVisible()
  await button(page, '편집기로 돌아가기').click()
  const url = await invite(page)
  await button(page, '닫기').click()
  const t = await browser.newPage()
  await t.goto(url)
  await expect(button(t, '키보드')).toHaveCount(0)
  await t.getByAltText('Mac 공유 화면').click()
  await expect(t.locator('header .live-title')).toHaveText('실시간 화면')
  await expect(button(t, '화면 고정 후 편집')).toBeEnabled()
  await button(t, '펜').click()
  await expect(button(t, '펜')).toHaveAttribute('aria-pressed', 'true')
  await canvas(t).click()
  await expect(t.locator('.layer')).toHaveCount(2)
  await button(page, '화면 조작').click()
  await expect(page.getByAltText('Mac 공유 화면')).toBeVisible()
  await button(page, '화면 공유').click()
  await expect(button(page, '현재 화면으로 공동 편집 시작')).toHaveCount(0)
  await button(page, '공유할 장면 고정').click()
  await button(page, '현재 화면으로 공동 편집 시작').click()
  await expect(page.locator('.layer')).toHaveCount(1)
  await expect(button(t, '화면 공유')).toContainText('공동 편집 열기')
  await expect(t.locator('.layer')).toHaveCount(2)
  await expect(button(page, '소라 레이어')).toContainText('0')
  await expect(button(t, 'T3 Code에 첨부')).toHaveCount(0)
  expect(inputs).toBe(0)
  const download = t.waitForEvent('download')
  await button(t, 'PNG 저장').click()
  expect((await download).suggestedFilename()).toMatch(/png$/)
  await t.close()
  await button(page, '기기 연결').click()
  await button(page, '조작 종료').click()
  await button(page, '닫기').click()
  await page.reload()
  await button(page, '바로 연결').click()
  await expect(page.getByAltText('Mac 공유 화면')).toBeVisible()
  expect(apps).toEqual(['app42', 'app42'])
})

test('참여자별 지우개, 겹치는 레이어 순서, 선택한 항목만 가져오기와 재접속', async ({ page, browser }) => {
  await button(page, '화면 공유').click()
  await button(page, '공유 연결 켜기').click()
  await button(page, '현재 화면으로 공동 편집 시작').click()
  const url = await invite(page)
  await button(page, '닫기').click()
  const t = await browser.newPage()
  await t.goto(url)
  await expect(button(t, '메인 레이어')).toContainText('2')
  await button(t, '#4ab9ff').click()
  await Promise.all([canvas(page).click(), canvas(t).click()])
  await expect.poll(() => pixel(page)).toEqual([74, 185, 255, 255])
  await expect.poll(() => pixel(t)).toEqual([74, 185, 255, 255])
  await button(t, '지우개').click()
  await button(t, '레이어별 삭제').click()
  await canvas(t).click()
  await expect(button(page, '소라 레이어')).toContainText('0')
  await expect.poll(() => pixel(t)).toEqual([255, 83, 94, 255])
  await button(t, '실행 취소').click()
  await expect.poll(() => pixel(page)).toEqual([74, 185, 255, 255])
  await button(t, '지우개').click()
  await button(t, '영역 삭제').click()
  await canvas(t).click()
  await expect.poll(() => pixel(page)).toEqual([255, 83, 94, 255])
  await expect.poll(() => pixel(t)).toEqual([255, 83, 94, 255])
  await button(t, '레이어 추가').click()
  await button(t, '텍스트').click()
  await canvas(t).click()
  await t.getByLabel('텍스트 내용').fill('가져올 항목')
  await button(t, '텍스트 적용').click()
  await expect(button(page, '소라 레이어')).toContainText('3')
  await button(page, '소라 레이어').click()
  await page.getByLabel('선택 · 소라 · 펜').check()
  await page.getByLabel('선택 · 소라 · 가져올 항목').check()
  await button(page, '소라 선택 레이어 가져오기').click()
  await expect(page.locator('.layer')).toHaveCount(6)
  await expect(button(t, '메인 레이어')).toContainText('5')
  await button(page, '실행 취소').click()
  await expect(button(t, '메인 레이어')).toContainText('3')
  await t.reload()
  await expect(button(t, '메인 레이어')).toContainText('3')
  await expect(t.locator('.layer')).toHaveCount(4)
  await expect(t.locator('.layer-name').getByText('레이어 1')).toBeVisible()
  await expect(t.locator('.layer-name').getByText('가져올 항목')).toBeVisible()
  await button(t, '실행 취소').click()
  await expect(button(page, '소라 레이어')).toContainText('2')
  await button(t, '실행 취소').click()
  await expect(button(page, '소라 레이어')).toContainText('1')
  await expect(button(t, '메인 레이어')).toContainText('3')
  await t.close()
})

test('태블릿 연결 전 서비스 등록과 바로 연결', async ({ page, request }) => {
  await button(page, '서비스 연결').click()
  await page.getByLabel('localhost 웹 주소').fill('http://localhost:8090')
  await button(page, '웹 주소 저장').click()
  await button(page, '닫기').click()
  expect((await (await request.get(admin + '/api/session')).json()).enabled).toBe(false)
  await button(page, '바로 연결').click()
  await expect(page.getByAltText('Mac 공유 화면')).toBeVisible()
  expect(urls).toEqual(['http://localhost:8090'])
})

test('바로 연결 순서를 바꾸면 우선 항목이 바뀌고 다시 열어도 유지된다', async ({ page }) => {
  await button(page, '서비스 연결').click()
  const address = page.getByLabel('localhost 웹 주소')
  await address.fill('https://first.example')
  await button(page, '웹 주소 저장').click()
  await address.fill('https://second.example')
  await button(page, '웹 주소 저장').click()
  await button(page, '닫기').click()

  await button(page, '기기 연결').click()
  const rows = page.locator('.shortcut-row')
  await expect(page.locator('.shortcut-hint')).toHaveText('맨 위 항목이 우선 연결됩니다.')
  await expect(rows).toHaveCount(2)
  await expect(
    rows.nth(0).getByRole('button', { name: 'https://second.example · 웹 바로 연결' }),
  ).toBeVisible()
  await expect(rows.nth(0).getByText('1순위')).toBeVisible()
  await expect(rows.nth(1).getByText('1순위')).toHaveCount(0)

  const grip = (name: string) => page.getByRole('button', { name: name + ' 순서 변경' })
  const dragTo = async (name: string, target: number, edge: 'top' | 'bottom') => {
    const handle = await grip(name).boundingBox()
    const row = await rows.nth(target).boundingBox()
    await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + handle!.height / 2)
    await page.mouse.down()
    const y = row!.y + row!.height * (edge === 'top' ? 0.25 : 0.75)
    await page.mouse.move(row!.x + row!.width / 2, y, { steps: 8 })
    await page.mouse.up()
  }

  await dragTo('https://first.example · 웹', 0, 'top')
  await expect(
    rows.nth(0).getByRole('button', { name: 'https://first.example · 웹 바로 연결' }),
  ).toBeVisible()
  await expect(rows.nth(0).getByText('1순위')).toBeVisible()
  await expect(rows.nth(1).getByText('1순위')).toHaveCount(0)

  await dragTo('https://first.example · 웹', 1, 'bottom')
  await expect(
    rows.nth(0).getByRole('button', { name: 'https://second.example · 웹 바로 연결' }),
  ).toBeVisible()
  await grip('https://first.example · 웹').focus()
  await page.keyboard.press('ArrowUp')
  await button(page, '닫기').click()

  await page.reload()
  await button(page, '기기 연결').click()
  await expect(
    rows.nth(0).getByRole('button', { name: 'https://first.example · 웹 바로 연결' }),
  ).toBeVisible()
  await button(page, '닫기').click()
  await button(page, '바로 연결').click()
  await expect(page.getByAltText('Mac 공유 화면')).toBeVisible()
  expect(urls).toEqual(['https://first.example'])
})
