import { test, expect, type Page } from '@playwright/test'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { createHandler } from '../server/relay.mjs'
import { createWebSessions } from '../server/web-sessions.mjs'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
test.use({ serviceWorkers: 'block' })

let host: Server
let admin: string
let root: string
test.beforeEach(async ({ page }) => {
  root = await mkdtemp(resolve(tmpdir(), 'tablet-web-reset-'))
  const handler = createHandler({
    dist: resolve('dist'),
    guestPort: 4174,
    lan: false,
    controllers: {
      clearWebSession: createWebSessions(root).clear,
      openWeb: async () => ({ frame: async () => readFileSync('src/alpine.jpg'), close: async () => {} }),
    },
  })
  host = createServer(handler).listen(0, '127.0.0.1')
  await once(host, 'listening')
  admin = 'http://127.0.0.1:' + (host.address() as { port: number }).port
  await page.goto(admin)
  await expect(button(page, '서비스 연결')).toBeVisible()
})
test.afterEach(async () => {
  host.close()
  await rm(root, { recursive: true, force: true })
})

test('페어링 전에도 확인한 로컬 출처만 초기화하고 주소를 바꾸면 확인을 취소한다', async ({
  page,
  request,
}) => {
  const session = async () => (await request.get(admin + '/api/session')).json()
  const { token } = await session()
  const resets: unknown[] = []
  await page.route('**/api/web-session', (route) => {
    const req = route.request()
    resets.push({
      method: req.method(),
      authorized: req.headers().authorization === 'Bearer ' + token,
      body: req.postDataJSON(),
    })
    return route.continue()
  })
  await button(page, '서비스 연결').click()
  const address = page.getByLabel('localhost 웹 주소')
  const reset = button(page, '로그인 초기화')
  const confirm = button(page, '삭제 확인')
  await reset.click()
  await button(page, '취소').click()
  await expect(confirm).toHaveCount(0)
  await reset.click()
  await address.fill('http://localhost:3000/next')
  await expect(confirm).toHaveCount(0)
  await reset.click()
  await address.fill('https://[::1]:8443/settings?key=example-query#example-fragment')
  await expect(confirm).toHaveCount(0)
  await reset.click()
  const question = page.getByRole('group', { name: /https:\/\/\[::1\]:8443/ })
  await expect(question).toBeVisible()
  await expect(question).not.toContainText(/settings|example-query|example-fragment/)
  expect(resets).toEqual([])
  await confirm.click()
  await expect(page.getByRole('dialog').getByRole('status')).toContainText('삭제했습니다')
  expect(resets).toEqual([{ method: 'DELETE', authorized: true, body: { url: 'https://[::1]:8443' } }])
  expect((await session()).enabled).toBe(false)
  await address.fill('http://127.0.0.1:3000')
  await expect(page.getByRole('dialog').getByRole('status')).toHaveCount(0)
  await expect(reset).toBeVisible()
  await button(page, '웹 주소 저장').click()
  await button(page, '닫기').click()
  await button(page, '기기 연결').click()
  await button(page, '서비스 연결').click()
  await expect(reset).toBeVisible()
  expect((await session()).enabled).toBe(false)
})

test('기기 연결에서 외부·잘못된 주소와 조작 중인 웹에는 초기화를 제공하지 않는다', async ({ page }) => {
  await button(page, '기기 연결').click()
  await button(page, '연결 시작').click()
  await expect(page.locator('.pair')).toBeVisible()
  await expect(page.locator('dialog fieldset')).toBeEnabled()
  const address = page.getByLabel('localhost 웹 주소')
  const reset = button(page, '로그인 초기화')
  await address.fill('https://localhost.example.org')
  await expect(address).toHaveValue('https://localhost.example.org')
  await expect(page.getByText(/외부 HTTPS 사이트/)).toBeVisible()
  await expect(reset).toHaveCount(0)
  for (const url of ['http://user:pass@localhost', 'http://127.0.0.2', 'ftp://localhost', 'http://']) {
    await address.fill(url)
    await expect(reset).toHaveCount(0)
  }
  await address.fill('https://localhost:8443')
  await page.route('**/api/web-session', (route) => route.fulfill({ status: 409, json: {} }))
  await reset.click()
  await button(page, '삭제 확인').click()
  await expect(page.getByRole('alert')).toContainText('웹 조작을 종료')
  await button(page, '웹 조작 시작').click()
  await expect(button(page, '조작 종료')).toBeVisible()
  await expect(reset).toHaveCount(0)
  await button(page, '조작 종료').click()
  await expect(reset).toBeVisible()
})

test('태블릿에서는 웹 로그인 초기화를 제공하지 않는다', async ({ page }) => {
  await page.route('**/api/session', (route) => route.fulfill({ json: { role: 'guest' } }))
  await page.reload()
  await expect(button(page, '기기 연결')).toHaveText('Mac 연결')
  await button(page, '기기 연결').click()
  await expect(page.getByRole('dialog', { name: 'Mac 연결' })).toBeVisible()
  await expect(button(page, '로그인 초기화')).toHaveCount(0)
})
