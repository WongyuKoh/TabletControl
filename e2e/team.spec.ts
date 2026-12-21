import { test, expect, type Page } from '@playwright/test'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { resolve } from 'node:path'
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
test.beforeEach(async ({ page }) => {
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
  guest.on('request', handler)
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

async function invite(p: Page) {
  await button(p, '화면 공유').click()
  await p.getByLabel('참여자 이름').fill('소라')
  await button(p, '초대 링크 만들기').click()
  return p.getByLabel('참여자 초대 주소').inputValue()
}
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
  await expect(page.getByLabel('선택 · 소라 · 첫 문구')).toBeVisible()
  await button(t, '텍스트 수정').tap()
  await t.getByLabel('텍스트 내용').fill('위로 이동')
  await button(t, '텍스트 적용').tap()
  await expect(page.getByLabel('선택 · 소라 · 위로 이동')).toBeVisible()
  await expect(page.getByLabel('선택 · 소라 · 첫 문구')).toHaveCount(0)
  await expect(button(t, 'T3 Code 문구 작성')).toHaveCount(0)
  expect(texts).toEqual([])
  expect(inputs).toBe(0)
  await t.close()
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
  await t.close()
})

test('연결 파일과 웹 주소 저장 후 바로 연결, 참여자 실시간 화면은 캡처와 편집만 가능', async ({
  page,
  browser,
}) => {
  await button(page, '기기 연결').click()
  await button(page, '연결 시작').click()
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
  await expect(t.getByText('보기 전용')).toBeVisible()
  await button(t, '화면 고정 후 편집').click()
  await canvas(t).click()
  await expect(t.locator('.layer')).toHaveCount(2)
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
  await canvas(t).click()
  await expect.poll(() => pixel(page)).toEqual([255, 83, 94, 255])
  await expect.poll(() => pixel(t)).toEqual([255, 83, 94, 255])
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
  await expect(t.locator('.layer-name').getByText('가져올 항목')).toBeVisible()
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
