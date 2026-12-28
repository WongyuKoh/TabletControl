import { test, expect, type Page } from '@playwright/test'
import { once } from 'node:events'
import { createServer, type Server, type RequestListener } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createHandler } from '../server/relay.mjs'
import { createPairings } from '../server/pairings.mjs'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const connection = (page: Page) => button(page, '기기 연결')
let mac: Server, tablet: Server, admin: string, origin: string, directory: string, relay: RequestListener
let offline = false
let authenticated = 0
function restart(folder = directory) {
  relay = createHandler({
    guestPort: (tablet.address() as { port: number }).port,
    dist: resolve('dist'),
    lan: false,
    pairings: createPairings(folder),
  })
}

test.beforeEach(async ({ page }) => {
  directory = await mkdtemp(join(tmpdir(), 'tablet-reconnect-'))
  offline = false
  authenticated = 0
  tablet = createServer((req, res) => {
    if (req.headers.authorization) authenticated++
    if (offline && req.url?.startsWith('/api/')) return res.writeHead(503).end()
    relay(req, res)
  }).listen(0, '127.0.0.1')
  mac = createServer((req, res) => relay(req, res)).listen(0, '127.0.0.1')
  await Promise.all([tablet, mac].map((server) => once(server, 'listening')))
  origin = 'http://127.0.0.1:' + (tablet.address() as { port: number }).port
  admin = 'http://127.0.0.1:' + (mac.address() as { port: number }).port
  restart()
  await page.goto(admin)
  await connection(page).click()
  await button(page, '연결 시작').click()
  await expect(page.locator('.pair')).toBeVisible()
})

test.afterEach(async () => {
  for (const server of [mac, tablet]) {
    server.close()
    server.closeAllConnections()
  }
  await rm(directory, { recursive: true, force: true })
})

async function pair(page: Page) {
  const { pairKey } = await (await page.request.get(admin + '/api/session')).json()
  const client = await page.context().newPage()
  await client.goto(origin + '/#key=' + pairKey)
  await expect(connection(client)).toHaveText('컴퓨터 연결됨')
  await expect(page.locator('.pair')).toHaveCount(0)
  expect(client.url()).toBe(origin + '/')
  const saved = await client.evaluate(() => JSON.parse(localStorage.getItem('paired')!))
  expect(saved.key).not.toEqual(pairKey)
  expect(saved.serverId).toHaveLength(43)
  return { client, saved }
}

test('Mac과 태블릿을 모두 다시 열고 태블릿을 먼저 켜도 자동 연결되며 이 기기만 연결을 끊을 수 있다', async ({
  page,
}) => {
  const { client, saved } = await pair(page)
  await client.close()
  await page.goto('about:blank')
  offline = true
  const reopened = await page.context().newPage()
  await reopened.goto(origin)
  await expect(connection(reopened)).toHaveText('Mac 연결')
  restart()
  await page.goto(admin)
  await expect(connection(page)).toHaveText('연결 관리')
  offline = false
  await expect(connection(reopened)).toHaveText('컴퓨터 연결됨', { timeout: 10000 })
  expect(await reopened.evaluate(() => JSON.parse(localStorage.getItem('paired')!))).toEqual(saved)
  await connection(reopened).click()
  await button(reopened, '연결 끊기').click()
  await expect(connection(reopened)).toHaveText('Mac 연결')
  expect(await reopened.evaluate(() => localStorage.getItem('paired'))).toBeNull()
  const status = await page.request.get(origin + '/api/status', {
    headers: { Authorization: 'Bearer ' + saved.key },
  })
  expect(status.status()).toEqual(401)
})

test('태블릿을 켜 둔 채 Mac을 다시 켜도 새 작업과 동기화하고 Mac에서 해제하면 다시 연결하지 않는다', async ({
  page,
}) => {
  const { client } = await pair(page)
  await client.locator('.art canvas').tap()
  await expect(page.locator('.layer')).toHaveCount(4)
  await page.goto('about:blank')
  restart()
  await page.goto(admin)
  await expect(connection(page)).toHaveText('연결 관리')
  await expect(button(client, 'Mac에 복사')).toBeVisible({ timeout: 7500 })
  await button(page, '레이어 추가').click()
  await expect(client.locator('.layer')).toHaveCount(5, { timeout: 7500 })
  await connection(page).click()
  await button(page, '연결 해제').click()
  await expect(connection(client)).toHaveText('Mac 연결', { timeout: 7500 })
  await client.reload()
  await expect(connection(client)).toHaveText('Mac 연결')
  expect(await client.evaluate(() => localStorage.getItem('paired'))).toBeNull()
})

test('태블릿의 레이어 순서와 실행 취소가 Mac에 반영되고 다시 연결해도 유지된다', async ({ page }) => {
  const { client } = await pair(page)
  const layers = (p: Page) => p.locator('.layer-name')
  const before = ['화살표 표시', '버튼 강조']
  const after = [...before].reverse()
  await expect(layers(client)).toHaveText(before)
  await button(client, '순서 변경 · 버튼 강조').dragTo(button(client, '순서 변경 · 화살표 표시'))
  await expect(layers(page)).toHaveText(after)
  await client.reload()
  await expect(layers(client)).toHaveText(after)
  await button(client, '실행 취소').tap()
  await expect(layers(page)).toHaveText(before)
  await button(client, '다시 실행').tap()
  await expect(layers(page)).toHaveText(after)
})

test('저장된 주소에 다른 Mac이 응답하면 키를 전송하지 않는다', async ({ page }) => {
  const { client } = await pair(page)
  await client.close()
  restart(join(directory, 'other'))
  authenticated = 0
  const reopened = await page.context().newPage()
  await reopened.goto(origin)
  await expect(reopened.getByText(/이 주소의 Mac이 바뀌었습니다/)).toBeVisible()
  expect(authenticated).toBe(0)
})

test('태블릿 앱에서 컴퓨터 선택으로 돌아가도 기존 등록 키를 다시 쓸 수 있다', async ({ page, browser }) => {
  const { pairKey } = await (await page.request.get(admin + '/api/session')).json()
  const issued = await page.request.post(origin + '/api/pairing', {
    headers: { Authorization: 'Bearer ' + pairKey },
  })
  expect(issued.ok()).toBeTruthy()
  const { key } = await issued.json()
  const client = await browser.newPage({ userAgent: 'Mozilla/5.0 TabletControlTablet/1.0' })
  try {
    await client.goto(origin + '/#key=' + key)
    await expect(connection(client)).toHaveText('컴퓨터 연결됨')
    await connection(client).click()
    await button(client, '컴퓨터 선택').click()
    await expect.poll(() => client.evaluate(() => sessionStorage.getItem('paired'))).toBeNull()
    await client.goto('about:blank')
    await client.goto(origin + '/#key=' + key)
    await expect(connection(client)).toHaveText('컴퓨터 연결됨')
  } finally {
    await client.close()
  }
})
