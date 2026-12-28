import { test, expect, type Page } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { createHandler } from '../server/relay.mjs'

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as { port: number }).port
}
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const picture = readFileSync('src/alpine.jpg')

let host: Server, guest: Server, site: Server, admin: string, client: string, local: string
let events: Record<string, any>[], webState: { clicks: number; text: string; scroll: number }
let frameUnavailable = false
let macClipboard: { change: string; text?: string }
let deliveries: Array<{ autoPaste: boolean; target?: { id: string; name: string } }>
let attachment: Buffer
let shutdown: (() => Promise<void>) | undefined

test.beforeEach(async ({ page, request }) => {
  frameUnavailable = false
  macClipboard = { change: '0' }
  deliveries = []
  events = []
  webState = { clicks: 0, text: '', scroll: 0 }
  const tablet = createServer()
  guest = tablet
  const guestPort = await listen(guest)
  const handler = createHandler({
    dist: resolve('dist'),
    guestPort,
    lan: false,
    controllers: {
      listWindows: async () => [{ id: 45, title: '모바일 앱', app: 'Simulator' }],
      openMac: async ({ windowId }: { windowId: number }) => {
        if (windowId !== 45) throw Error('잘못된 창')
        return {
          frame: async () => {
            if (frameUnavailable) throw Error('일시적인 화면 오류')
            return picture
          },
          input: async (e: Record<string, any>) => {
            events.push(e)
          },
          close: async () => {},
        }
      },
      openWeb: async (spec: unknown, ports: number[]) => {
        const { openWeb } = await import('../server/web-control.mjs')
        const adapter = await openWeb(spec, ports, async (since: string | undefined) =>
          since === 'mark' || since === macClipboard.change ? { change: macClipboard.change } : macClipboard,
        )
        shutdown = () => adapter.close()
        return adapter
      },
    },
    listPasteTargets: async () => [
      { id: 'dev.example.paint', name: '다른 도구' },
      { id: 'dev.example.wide', name: '디자인 프로그램 이름이 아주 긴 앱' },
    ],
    paste: async (png: Buffer, options: (typeof deliveries)[number]) => {
      attachment = png
      deliveries.push(options)
      return { status: 'copied', message: '수정본 받음' }
    },
  })
  host = createServer(handler)
  guest.on('request', handler)
  admin = 'http://127.0.0.1:' + (await listen(host))
  site = createServer((req, res) => {
    if (req.url === '/tabs' || req.url === '/files') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <style>body{margin:0}button,a{display:block;width:100%;height:100vh}</style>
        ${
          req.url === '/tabs'
            ? '<a href="/files" target="_blank">새 탭</a>'
            : `
        <button onclick="field.click()">첨부</button>
        <input id="field" type="file" multiple accept=".txt,application/pdf" hidden>
        <script>
          const report = text => fetch('/state', { method:'POST', body:JSON.stringify({text}) })
          field.onchange = async () => report(JSON.stringify(await Promise.all(
            Array.from(field.files, async f => [f.name, f.type, await f.text()]))))
          field.oncancel = () => report('취소')
        </script>`
        }`)
    } else if (req.url === '/history' || req.url === '/next') {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <a href="/next" style="position:fixed;inset:0;background:${req.url === '/next' ? 'teal' : 'white'}">Next</a>
        <script>
          onpageshow = () => fetch('/state', {method:'POST', body:JSON.stringify({
            text: location.pathname + (performance.getEntriesByType('navigation')[0].type === 'reload' ? ':reload' : '')
          })})
        </script>`)
    } else if (req.url === '/selection') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <style>
          body { margin:0; height:220vh }
          main { padding-left:10vw; font:8vw/30vh sans-serif; white-space:nowrap }
          main::selection { background:#f00060 }
          input { width:100%; height:20vh; box-sizing:border-box; font-size:20px }
        </style>
        <main>가나다라마바사아</main><input>
        <script>
          function report(text) {
            fetch('/state', {method:'POST',body:JSON.stringify({text,scroll:scrollY})})
          }
          document.onselectionchange = () => { if (getSelection().toString()) report(getSelection().toString()) }
          oninput = e => report('입력 ' + e.target.value)
          onscroll = () => report('스크롤')
        </script>`)
    } else if (req.url === '/hover') {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <style>
          main { position:fixed; inset:25%; background:black }
          main:hover button { display:block }
          button { display:none; width:100%; height:100%; border:none; background:lime }
        </style>
        <main title="More &amp; details"><button></button></main>
        <script>
          let clicks = 0
          const report = text => fetch('/state', { method:'POST', body:JSON.stringify({text, clicks}) })
          const menu = document.querySelector('main')
          menu.onmouseenter = () => report('enter')
          menu.onmouseleave = () => report('leave')
          menu.querySelector('button').onclick = () => { clicks++; report('click') }
        </script>`)
    } else if (req.url === '/motion') {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>
        <style>
          body { margin:0; background:white }
          header { height:20px; background:repeating-linear-gradient(to right,#ef1435 0 .5px,#1f51f0 .5px 1px) }
          div { width:40px; height:40px; background:black; animation:slide 1s linear alternate infinite }
          @keyframes slide { to { transform:translateX(800px) } }
        </style>
        <header></header><div></div>`)
    } else if (req.url === '/state') {
      let data = ''
      req.on('data', (chunk) => (data += chunk))
      req.on('end', () => {
        webState = JSON.parse(data)
        res.writeHead(204).end()
      })
    } else
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
   <meta name="viewport" content="width=device-width,initial-scale=1">
   <style>body{margin:0;height:320vh;background:#74d3cb}input,button{width:100%;border:0;height:25vh;display:block;box-sizing:border-box;text-align:center;font-size:30px}button{background:#c7b0ed}@media(max-width:500px){button{background:#f03a34}}</style>
   <button>화면 변경</button><input placeholder="검색"><script>
    let clicks=0
    function send(){fetch('/state',{method:'POST',body:JSON.stringify({clicks,text:document.querySelector('input').value,scroll:scrollY})})}
    document.querySelector('button').onclick=()=>{clicks++;document.body.style.background='#1658f1';send()}
    oninput=send;onscroll=send
   </script>`)
  })
  local = 'http://127.0.0.1:' + (await listen(site))
  await page.goto(admin)
  await button(page, '기기 연결').click()
  await button(page, '연결 시작').click()
  await expect(page.locator('.pair')).toBeVisible()
  const { pairKey } = await (await request.get(admin + '/api/session')).json()
  client = 'http://127.0.0.1:' + guestPort + '/#key=' + pairKey
})
test.afterEach(async () => {
  guest.close()
  host.close()
  site.close()
  await shutdown?.()
  shutdown = undefined
})
test('앱 조작 좌표 및 스와이프, 편집 중 입력 격리와 조작 재개', async ({ page, context }) => {
  await button(page, '앱 · 데스크톱').click()
  await button(page, '창 목록 불러오기').click()
  await page.getByLabel('조작할 창').selectOption('45')
  await button(page, '앱 조작 시작').click()
  await expect(button(page, '조작 종료')).toBeVisible()
  const t = await context.newPage()
  await t.setViewportSize({ width: 820, height: 1180 })
  await t.goto(client)
  const screen = t.locator('.live img')
  await expect(screen).toBeVisible()
  const secondary = await context.newPage()
  await secondary.goto(admin)
  await expect(secondary.getByAltText('Mac 공유 화면')).toBeVisible()
  await secondary.close({ runBeforeUnload: true })
  const r = (await screen.boundingBox())!
  // The image now fits the device exactly. Only the canvas outside it should ignore taps.
  await t.locator('.stage').tap({ position: { x: 6, y: 20 } })
  await screen.tap()
  await expect.poll(() => events.length).toBe(1)
  expect(events[0].x).toBeCloseTo(0.5, 2)
  expect(events[0].y).toBeCloseTo(0.5, 2)
  await t.keyboard.press('Control+c')
  await t.keyboard.press('Meta+v')
  await expect
    .poll(() => events.slice(1))
    .toEqual([
      { type: 'shortcut', key: 'copy' },
      { type: 'shortcut', key: 'paste' },
    ])
  events.splice(1)
  await button(t, '드래그').tap()
  const x = r.x + r.width / 2,
    y = r.y + r.height / 2
  await t.mouse.move(x, y)
  await t.mouse.down()
  await t.mouse.move(x + r.width / 4, y - 50, { steps: 5 })
  await t.mouse.up()
  await expect.poll(() => events[1]?.type).toBe('drag')
  expect(events[1].toX).toBeCloseTo(0.75, 2)
  await button(t, '화면 고정 후 편집').tap()
  await t.locator('.art canvas').tap()
  await expect(t.locator('.layer')).toHaveCount(2)
  expect(events).toHaveLength(2)
  await button(t, '화면 조작').tap()
  await screen.tap()
  await expect.poll(() => events.length).toBe(3)
  await button(t, '편집기로 돌아가기').click()
  await expect(t.locator('.layer')).toHaveCount(2)
  await button(t, '화면 조작').click()
  await expect(screen).toBeVisible()
  await button(page, '기기 연결').click()
  await button(page, '조작 종료').click()
  await expect(screen).not.toBeVisible()
  await t.close()
})

test('웹 화면에서 마우스 호버로 메뉴가 열리고 화면을 벗어나면 닫힌다', async ({ page, context }) => {
  await page.getByLabel('localhost 웹 주소').fill(local + '/hover')
  await page.getByLabel('캡처 기기').selectOption('web')
  await button(page, '웹 조작 시작').click()
  await expect(button(page, '조작 종료')).toBeVisible({ timeout: 21000 })
  const tablet = await context.newPage()
  await tablet.goto(client)
  const screen = tablet.getByAltText('Mac 공유 화면')
  await expect(screen).toBeVisible()
  const r = (await screen.boundingBox())!
  const x = r.x + r.width / 2,
    y = r.y + r.height / 2
  const green = () =>
    screen.evaluate((img: HTMLImageElement) => {
      const ctx = document.createElement('canvas').getContext('2d')!
      ctx.drawImage(img, 0, 0, 100, 100)
      return ctx.getImageData(50, 50, 1, 1).data[1]
    })
  await expect.poll(green).toBeLessThan(30)
  await tablet.mouse.move(x, y)
  await expect.poll(() => webState.text).toBe('enter')
  await expect.poll(green).toBeGreaterThan(220)
  await expect(tablet.getByRole('tooltip')).toHaveText('More & details')
  expect(webState.clicks).toBe(0)
  await tablet.mouse.move(1, 1)
  await expect(tablet.getByRole('tooltip')).toBeHidden()
  await expect.poll(() => webState.text).toBe('leave')
  await expect.poll(green).toBeLessThan(30)
  await tablet.mouse.move(x, y)
  await expect.poll(() => webState.text).toBe('enter')
  await tablet.mouse.click(x, y)
  await expect.poll(() => webState.clicks).toBe(1)
  await tablet.close()
})

test('펜 호버가 밀려도 마지막 위치와 다음 클릭을 전달하고 편집 버튼을 잠그지 않는다 @cdp', async ({
  page,
  context,
}) => {
  await page.getByLabel('localhost 웹 주소').fill(local + '/hover')
  await page.getByLabel('캡처 기기').selectOption('tablet')
  await button(page, '웹 조작 시작').click()
  await expect(button(page, '조작 종료')).toBeVisible({ timeout: 21000 })
  const tablet = await context.newPage()
  await tablet.goto(client)
  const screen = tablet.getByAltText('Mac 공유 화면')
  await expect(screen).toBeVisible()
  const r = (await screen.boundingBox())!
  const cd = await context.newCDPSession(tablet)
  const types: string[] = []
  const blocked = Promise.withResolvers<void>()
  await tablet.route('**/api/input', async (route) => {
    types.push(route.request().postDataJSON().event.type)
    if (types.length === 1) {
      await blocked.promise
      return route.abort()
    }
    await route.continue()
  })
  const pen = (fraction: number) =>
    cd.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      pointerType: 'pen',
      buttons: 0,
      x: r.x + r.width * fraction,
      y: r.y + r.height / 2,
    })
  try {
    await pen(0.1)
    await expect.poll(() => types[0]).toBe('hover')
    for (let i = 1; i <= 10; i++) await pen(0.1 + 0.04 * i)
    await expect(button(tablet, '화면 고정 후 편집')).toBeEnabled()
    await tablet.mouse.click(r.x + r.width / 2, r.y + r.height / 2)
  } finally {
    blocked.resolve()
  }
  await expect.poll(() => webState.clicks).toBe(1)
  expect(types).toEqual(['hover', 'hover', 'tap'])
  await tablet.close()
})

test('휴대폰 웹에서 글자를 쓸어 선택 범위를 확인하고 복사해서 붙여넣는다', async ({ page, context }) => {
  await page.getByLabel('localhost 웹 주소').fill(local + '/selection')
  await page.getByLabel('캡처 기기').selectOption('phone')
  await button(page, '웹 조작 시작').click()
  await expect(button(page, '조작 종료')).toBeVisible({ timeout: 21000 })
  const tablet = await context.newPage()
  await tablet.goto(client)
  const screen = tablet.getByAltText('Mac 공유 화면')
  await expect(screen).toBeVisible()
  const r = (await screen.boundingBox())!
  const x = (fraction: number) => r.x + r.width * fraction
  const y = r.y + r.height * 0.15
  await tablet.mouse.move(x(0.1), y)
  await tablet.mouse.down()
  await tablet.mouse.move(x(0.32), y)
  await expect.poll(() => webState.text).toBe('가나다')
  await expect
    .poll(() =>
      screen.evaluate((img: HTMLImageElement) => {
        const ctx = document.createElement('canvas').getContext('2d')!
        ctx.drawImage(img, 0, 0, 100, 100)
        const pixels = ctx.getImageData(10, 12, 20, 6).data
        return pixels.some((r, i) => i % 4 === 0 && r > 180 && pixels[i + 1] < 80)
      }),
    )
    .toBe(true)
  await tablet.mouse.move(x(0.89), y)
  await tablet.mouse.up()
  await expect.poll(() => webState.text).toBe('가나다라마바사아')
  expect(webState.scroll).toBe(0)
  await button(tablet, '패널 접기').tap()
  await button(tablet, '복사').tap()
  await screen.tap({ position: { x: r.width / 2, y: r.height * 0.4 } })
  await button(tablet, '붙여넣기').tap()
  await expect.poll(() => webState.text).toBe('입력 가나다라마바사아')
  await tablet.close()
})

test('태블릿 웹은 펜으로 역방향 선택하고 손가락은 모드에 따라 선택하거나 스크롤한다 @cdp', async ({
  page,
  context,
}) => {
  await page.getByLabel('localhost 웹 주소').fill(local + '/selection')
  await page.getByLabel('캡처 기기').selectOption('tablet')
  await button(page, '웹 조작 시작').click()
  await expect(button(page, '조작 종료')).toBeVisible({ timeout: 21000 })
  const tablet = await context.newPage()
  await tablet.goto(client)
  const screen = tablet.getByAltText('Mac 공유 화면')
  await expect(screen).toBeVisible()
  const r = (await screen.boundingBox())!
  const point = (x: number, y = 0.15) => ({ x: r.x + r.width * x, y: r.y + r.height * y })
  const cd = await context.newCDPSession(tablet)
  const pen = (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', x: number) =>
    cd.send('Input.dispatchMouseEvent', {
      type,
      ...point(x),
      pointerType: 'pen',
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: 1,
    })
  const touch = async (from: ReturnType<typeof point>, to: ReturnType<typeof point>) => {
    await cd.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] })
    await cd.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [to] })
    await cd.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await pen('mousePressed', 0.9)
  await pen('mouseMoved', 0.1)
  await expect.poll(() => webState.text).toBe('가나다라마바사아')
  await pen('mouseReleased', 0.1)
  await screen.tap({ position: { x: r.width / 2, y: r.height * 0.65 } })
  await button(tablet, '텍스트 선택').tap()
  await touch(point(0.1), point(0.32))
  await expect.poll(() => webState.text).toBe('가나다')
  await button(tablet, '자동').tap()
  await touch(point(0.5, 0.85), point(0.5, 0.55))
  await expect.poll(() => webState.scroll).toBeGreaterThan(250)
  await tablet.close()
})

test('실제 웹 조작과 한글 입력, 편집 후 같은 페이지와 스크롤 위치 유지', async ({ page, context }) => {
  test.setTimeout(60000)
  await page.getByLabel('localhost 웹 주소').fill(local)
  await page.getByLabel('캡처 기기').selectOption('phone')
  await button(page, '웹 조작 시작').click()
  await expect(button(page, '조작 종료')).toBeVisible({ timeout: 21000 })
  const t = await context.newPage()
  await t.goto(client)
  const screen = t.locator('.live img')
  await expect(screen).toBeVisible()
  const r = (await screen.boundingBox())!
  await screen.tap({ position: { x: r.width / 2, y: r.height * 0.12 } })
  await expect.poll(() => webState.clicks).toBe(1)
  await screen.tap({ position: { x: r.width / 2, y: r.height * 0.375 } })
  await button(t, '키보드').click()
  await t.getByLabel('전달할 글자').fill('여행지')
  await button(t, '글자 입력').click()
  await expect.poll(() => webState.text).toBe('여행지')
  await button(t, '키보드').click()
  await button(t, '스크롤').click()
  await t.mouse.move(r.x + r.width / 2, r.y + r.height * 0.85)
  await t.mouse.down()
  await t.mouse.move(r.x + r.width / 2, r.y + r.height * 0.1, { steps: 6 })
  await t.mouse.up()
  await expect.poll(() => webState.scroll).toBeGreaterThan(400)
  const blue = () =>
    screen.evaluate((img: HTMLImageElement) => {
      const c = document.createElement('canvas')
      const ctx = c.getContext('2d')!
      ctx.drawImage(img, 0, 0, 10, 10)
      return ctx.getImageData(5, 1, 1, 1).data[2]
    })
  await expect.poll(blue).toBeGreaterThan(230)
  await button(t, '화면 고정 후 편집').click()
  const offset = webState.scroll
  await t.locator('.art canvas').tap()
  await button(t, 'T3 Code에 첨부').click()
  await expect(t.getByText('수정본 받음')).toBeVisible()
  await button(t, '화면 조작').click()
  await expect(screen).toBeVisible()
  await expect.poll(blue).toBeGreaterThan(230)
  expect(webState).toEqual({ text: '여행지', clicks: 1, scroll: offset })
  await t.mouse.move(r.x + r.width / 2, r.y + r.height * 0.3)
  await t.mouse.wheel(0, -1500)
  await expect.poll(() => webState.scroll).toBe(0)
  await screen.tap({ position: { x: r.width / 2, y: r.height * 0.12 } })
  await expect.poll(() => webState.clicks).toBe(2)
  expect(webState.text).toBe('여행지')
  await button(page, '기기 연결').click()
  await button(page, '조작 종료').click()
  await t.close()
})

test('Mac 앱을 조작할 때만 화면 위와 조작 도구에 탐색 버튼을 제공한다', async ({ page, context }) => {
  async function selectWindow() {
    await button(page, '앱 · 데스크톱').click()
    await button(page, '창 목록 불러오기').click()
    await page.getByLabel('조작할 창').selectOption('45')
  }
  await selectWindow()
  await button(page, '앱 조작 시작').click()
  await expect(button(page, '조작 종료')).toBeVisible()
  const tablet = await context.newPage()
  await tablet.setViewportSize({ width: 1180, height: 820 })
  await tablet.goto(client)
  const nav = tablet.getByRole('navigation', { name: '앱 탐색' })
  await expect(nav).toBeVisible()
  for (const name of ['앱 뒤로', '앱 앞으로', '앱 새로고침']) {
    await nav.getByRole('button', { name }).tap()
  }
  await expect.poll(() => events).toEqual([{ type: 'back' }, { type: 'forward' }, { type: 'reload' }])
  await button(tablet, '패널 접기').tap()
  await tablet.locator('.remote-dock').getByRole('button', { name: '앱 뒤로' }).tap()
  await expect.poll(() => events[3]).toEqual({ type: 'back' })
  const rect = (await tablet.getByAltText('Mac 공유 화면').boundingBox())!
  await button(tablet, '텍스트 선택').tap()
  await tablet.mouse.move(rect.x + rect.width * 0.75, rect.y + rect.height * 0.3)
  await tablet.mouse.down()
  await tablet.mouse.move(rect.x + rect.width * 0.25, rect.y + rect.height * 0.3)
  await tablet.mouse.up()
  await button(tablet, '복사').tap()
  await expect.poll(() => events[5]).toEqual({ type: 'shortcut', key: 'copy' })
  expect(events[4]).toMatchObject({ type: 'drag', duration: 60 })
  expect(events[4].x).toBeCloseTo(0.75, 2)
  expect(events[4].toX).toBeCloseTo(0.25, 2)
  await button(page, '기기 연결').click()
  await button(page, '조작 종료').click()
  await expect(nav).toHaveCount(0)
  await selectWindow()
  await button(page, '보기 전용 창 공유').click()
  await expect(tablet.getByText('보기 전용', { exact: true })).toBeVisible()
  await expect(tablet.getByAltText('Mac 공유 화면')).toBeVisible()
  await expect(nav).toHaveCount(0)
  await expect(button(tablet, '앱 뒤로')).toHaveCount(0)
  await tablet.close()
})

test('태블릿에서 웹 기기 모양을 바꿔도 상단의 뒤로 가기, 앞으로 가기, 새로고침이 작동한다', async ({
  page,
  context,
}) => {
  await page.getByLabel('localhost 웹 주소').fill(local + '/history')
  await page.getByLabel('캡처 기기').selectOption('web')
  await button(page, '웹 조작 시작').click()
  await expect(button(page, '조작 종료')).toBeVisible({ timeout: 21000 })
  const tablet = await context.newPage()
  await tablet.setViewportSize({ width: 820, height: 1180 })
  await tablet.goto(client)
  const nav = tablet.getByRole('navigation', { name: '웹 탐색' })
  const selectDevice = async (name: string) => {
    const option = button(tablet, name)
    await option.tap()
    await expect(option).toHaveAttribute('aria-pressed', 'true')
    await expect(nav.getByRole('button')).toHaveCount(3)
    await expect(nav).toBeInViewport({ ratio: 1 })
  }
  await expect(nav).toBeVisible()
  await expect.poll(() => webState.text).toBe('/history')
  await tablet.getByAltText('Mac 공유 화면').tap()
  await expect.poll(() => webState.text).toBe('/next')
  await nav.getByRole('button', { name: '웹 뒤로' }).tap()
  await expect.poll(() => webState.text).toBe('/history')
  await selectDevice('태블릿')
  await nav.getByRole('button', { name: '웹 앞으로' }).tap()
  await expect.poll(() => webState.text).toBe('/next')
  await tablet.setViewportSize({ width: 390, height: 844 })
  await selectDevice('휴대폰')
  await nav.getByRole('button', { name: '웹 새로고침' }).tap()
  await expect.poll(() => webState.text).toBe('/next:reload')
  await selectDevice('데스크톱')
  await nav.getByRole('button', { name: '웹 뒤로' }).tap()
  await expect.poll(() => webState.text).toBe('/history')
  await selectDevice('원본 크기')
  await nav.getByRole('button', { name: '웹 앞으로' }).tap()
  await expect.poll(() => webState.text).toBe('/next')
  const nextPageVisible = () =>
    tablet.getByAltText('Mac 공유 화면').evaluate((img: HTMLImageElement) => {
      const canvas = document.createElement('canvas')
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(img, 0, 0, 10, 10)
      return ctx.getImageData(5, 5, 1, 1).data[0] < 50
    })
  await expect.poll(nextPageVisible).toBe(true)
  await button(tablet, '화면 고정 후 편집').tap()
  await expect(tablet.locator('.art canvas')).toBeVisible({ timeout: 12000 })
  await expect(nav).toHaveCount(0)
  await tablet.close()
})

test('태블릿에서 새 탭의 첨부 버튼을 눌러 파일을 전달하고 취소한 뒤 원래 탭으로 돌아간다', async ({
  page,
  context,
  browserName,
}) => {
  await page.getByLabel('localhost 웹 주소').fill(local + '/tabs')
  await page.getByLabel('캡처 기기').selectOption('tablet')
  await button(page, '웹 조작 시작').click()
  await expect(button(page, '조작 종료')).toBeVisible({ timeout: 21000 })
  const tablet = await context.newPage()
  await tablet.setViewportSize({ width: 820, height: 1180 })
  await tablet.goto(client)
  const screen = tablet.getByAltText('Mac 공유 화면')
  await screen.tap()
  const close = button(tablet, '현재 탭 닫기')
  await expect(close).toBeVisible()
  await expect(close).toBeEnabled()
  const panel = tablet.getByRole('dialog', { name: '웹에 파일 첨부' })
  const automatic = tablet.waitForEvent('filechooser', { timeout: 5000 }).catch(() => null)
  await screen.tap()
  await expect(panel).toBeVisible()
  await expect(page.getByRole('dialog', { name: '웹에 파일 첨부' })).toHaveCount(0)
  const fileChooser = await automatic
  if (browserName === 'chromium') expect(fileChooser).toBeTruthy()
  const picker =
    fileChooser ??
    (await Promise.all([tablet.waitForEvent('filechooser'), button(tablet, '파일 선택').tap()]))[0]
  expect(picker.isMultiple()).toBe(true)
  expect(await picker.element().getAttribute('accept')).toBe('.txt,application/pdf')
  await picker.setFiles([
    { name: '첨부.txt', mimeType: 'text/plain', buffer: Buffer.from('첫 파일') },
    { name: 'second.txt', mimeType: 'text/plain', buffer: Buffer.from('둘') },
  ])
  await expect
    .poll(() => webState.text)
    .toBe(
      JSON.stringify([
        ['첨부.txt', 'text/plain', '첫 파일'],
        ['second.txt', 'text/plain', '둘'],
      ]),
    )
  await expect(panel).toHaveCount(0)
  // 시스템 선택기에서 뒤로가기를 누르면 원래 사이트에 cancel만 보낸다.
  const reopened = tablet.waitForEvent('filechooser')
  await screen.tap()
  await (await reopened).element().dispatchEvent('cancel', { bubbles: true })
  await expect.poll(() => webState.text).toBe('취소')
  await expect(panel).toHaveCount(0)
  // 비동기 파일 선택이 차단된 WebView에서도 직접 선택하거나 취소할 수 있다.
  await tablet.evaluate(() =>
    Object.defineProperty(navigator, 'userActivation', { value: { isActive: false } }),
  )
  webState.text = ''
  await screen.tap()
  await expect(panel).toBeVisible()
  await Promise.all([tablet.waitForEvent('filechooser'), button(tablet, '파일 선택').tap()])
  await button(tablet, '취소').tap()
  await expect.poll(() => webState.text).toBe('취소')
  await expect(panel).toHaveCount(0)
  await close.tap()
  await expect(close).toHaveCount(0)
  await screen.tap()
  await expect(close).toBeVisible()
  await tablet.close()
})

test('부분 첨부는 확대 화면에서 역방향으로 선택한 수정본 픽셀만 T3 Code로 보낸다', async ({ context }) => {
  const t = await context.newPage()
  await t.setViewportSize({ width: 768, height: 1024 })
  await t.goto(client)
  const canvas = t.locator('.art canvas')
  await expect(canvas).toHaveAttribute('width', '1440')
  await canvas.tap()
  await expect(t.locator('.layer')).toHaveCount(4)
  await button(t, '확대').tap()
  await button(t, '부분 첨부').tap()
  const confirm = button(t, '선택 영역을 T3 Code에 첨부')
  await expect(confirm).toBeDisabled()
  await expect(button(t, 'T3 Code에 첨부')).toBeHidden()
  await canvas.tap()
  await expect(confirm).toBeDisabled()
  const r = (await canvas.boundingBox())!
  await t.mouse.move(r.x + r.width * 0.65, r.y + r.height * 0.7)
  await t.mouse.down()
  await t.mouse.move(r.x + r.width * 0.25, r.y + r.height * 0.4, { steps: 4 })
  await expect(confirm).toBeDisabled()
  await t.mouse.up()
  const area = (await t.locator('.crop-area').boundingBox())!
  const x = Math.round(((area.x - r.x) * 1440) / r.width)
  const y = Math.round(((area.y - r.y) * 900) / r.height)
  expect(Math.abs(x - 360)).toBeLessThan(3)
  expect(Math.abs(y - 360)).toBeLessThan(3)
  expect(deliveries).toHaveLength(0)
  const posted = t.waitForRequest('**/api/attach')
  await confirm.tap()
  expect((await posted).headers()['x-attachment-target']).toBe('com.t3tools.t3code')
  await expect(t.getByText('수정본 받음')).toBeVisible()
  expect(deliveries).toEqual([{ autoPaste: true }])
  expect(Math.abs(attachment.readUInt32BE(16) - 576)).toBeLessThan(3)
  expect(Math.abs(attachment.readUInt32BE(20) - 270)).toBeLessThan(3)
  const matches = await canvas.evaluate(
    async (c: HTMLCanvasElement, { png, x, y }) => {
      const image = new Image()
      image.src = 'data:image/png;base64,' + png
      await image.decode()
      const out = document.createElement('canvas')
      out.width = image.width
      out.height = image.height
      const ctx = out.getContext('2d')!
      ctx.drawImage(image, 0, 0)
      const actual = ctx.getImageData(0, 0, image.width, image.height).data
      const expected = c.getContext('2d')!.getImageData(x, y, image.width, image.height).data
      return actual.every((byte, i) => byte === expected[i])
    },
    { png: attachment.toString('base64'), x, y },
  )
  expect(matches).toBe(true)
  await expect(button(t, 'T3 Code에 첨부')).toBeVisible()
  await expect(t.locator('.layer')).toHaveCount(4)
  await button(t, '실행 취소').tap()
  await expect(t.locator('.layer')).toHaveCount(3)
  await t.close()
})

test('부분 첨부를 취소하고 전체 화면을 첨부해도 선택 범위가 남지 않는다', async ({ page }) => {
  await button(page, '닫기').click()
  const canvas = page.locator('.art canvas')
  for (const escape of [false, true]) {
    await button(page, '부분 첨부').click()
    await expect(button(page, '선택 영역을 T3 Code에 첨부')).toBeDisabled()
    const r = (await canvas.boundingBox())!
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2)
    await page.mouse.down()
    await page.mouse.move(r.x - 10, r.y - 10)
    await page.mouse.up()
    await expect(page.locator('.crop-hint')).toContainText('720 × 450 px')
    if (escape) await page.keyboard.press('Escape')
    else await button(page, '부분 선택 취소').click()
    await expect(page.locator('.crop-area')).toHaveCount(0)
  }
  expect(deliveries).toHaveLength(0)
  await expect(button(page, '실행 취소')).toBeDisabled()
  await button(page, 'T3 Code에 첨부').click()
  await expect(page.getByText('수정본 받음')).toBeVisible()
  expect([attachment.readUInt32BE(16), attachment.readUInt32BE(20)]).toEqual([1440, 900])
})

test('부분 복사는 손가락으로 다시 선택한 영역만 복사하고 실패하면 재시도할 수 있다 @cdp', async ({
  page,
}) => {
  await page.getByRole('switch', { name: '자동 붙여넣기' }).click()
  await button(page, '닫기').click()
  await button(page, '부분 복사').tap()
  const confirm = button(page, '선택 영역을 Mac에 복사')
  const r = (await page.locator('.art canvas').boundingBox())!
  const cd = await page.context().newCDPSession(page)
  async function select(fraction: number) {
    const point = (at: number) => ({ x: r.x + r.width * at, y: r.y + r.height * at })
    await cd.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(0.2)] })
    await cd.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(0.2 + fraction)] })
    await cd.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await select(0.6)
  await expect(confirm).toBeEnabled()
  await select(0.25)
  await page.route(
    '**/api/attach',
    (route) => route.fulfill({ status: 503, json: { message: '복사 실패' } }),
    { times: 1 },
  )
  await confirm.tap()
  await expect(page.getByText('복사 실패')).toBeVisible()
  await expect(page.locator('.crop-area')).toBeVisible()
  await confirm.tap()
  await expect(page.getByText('수정본 받음')).toBeVisible()
  expect(deliveries).toEqual([{ autoPaste: false }])
  expect(Math.abs(attachment.readUInt32BE(16) - 360)).toBeLessThan(3)
  expect(Math.abs(attachment.readUInt32BE(20) - 225)).toBeLessThan(3)
})

test('Mac에서 받을 앱을 지정하고 태블릿에서 확인한 뒤 클립보드 전용으로 변경', async ({ page, context }) => {
  const t = await context.newPage()
  await t.setViewportSize({ width: 768, height: 1024 })
  await t.goto(client)
  await expect(button(t, 'T3 Code에 첨부')).toBeVisible()
  await button(page, '기기 연결').click()
  await button(page, '앱 목록 불러오기').click()
  await page.getByLabel('이미지 받을 앱').selectOption('dev.example.paint')
  await expect(button(t, '다른 도구에 첨부')).toBeVisible({ timeout: 7500 })
  await button(t, '다른 도구에 첨부').click()
  await expect.poll(() => deliveries.length).toBe(1)
  expect(deliveries[0]).toEqual({ autoPaste: true, target: { id: 'dev.example.paint', name: '다른 도구' } })
  await page.getByRole('switch', { name: '자동 붙여넣기' }).click()
  await expect(button(t, 'Mac에 복사')).toBeVisible({ timeout: 7500 })
  await button(t, 'Mac에 복사').click()
  await expect.poll(() => deliveries.length).toBe(2)
  expect(deliveries[1]).toEqual({ autoPaste: false })
  await button(page, '연결 해제').click()
  await expect(button(t, 'Mac에 복사')).not.toBeVisible({ timeout: 7500 })
  await expect(t.getByText(/연결이 만료되었습니다/)).toBeVisible()
  await t.close()
})

test('편집 중 다른 창으로 바뀌면 명시적으로 새 화면 조작을 시작해야 한다', async ({ page, context }) => {
  const start = async () => {
    await button(page, '앱 · 데스크톱').click()
    await button(page, '창 목록 불러오기').click()
    await page.getByLabel('조작할 창').selectOption('45')
    await button(page, '앱 조작 시작').click()
  }
  await start()
  await expect(button(page, '조작 종료')).toBeVisible()
  const t = await context.newPage()
  await t.goto(client)
  await button(t, '화면 고정 후 편집').click()
  await button(page, '기기 연결').click()
  await button(page, '조작 종료').click()
  await start()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await t.getByAltText('새 조작 화면 미리보기').tap()
  expect(events).toHaveLength(0)
  await button(t, '새 화면 조작').tap()
  await t.getByAltText('Mac 공유 화면').tap()
  await expect.poll(() => events.length).toBe(1)
  await button(page, '기기 연결').click()
  await button(page, '조작 종료').click()
  await t.close()
})

test('연결 가이드에서 USB 포트와 화면 조작, 앱 첨부를 확인하고 설정으로 돌아온다', async ({
  page,
  context,
}) => {
  await page.getByLabel('localhost 웹 주소').fill('http://localhost:3232')
  await page.getByRole('dialog').getByRole('button', { name: '연결 가이드' }).click()
  const guide = page.getByRole('dialog', { name: '연결 가이드' })
  await expect(guide).toBeVisible()
  await guide.getByText('갤럭시 탭 · USB로 연결하기').click()
  await expect(guide.getByText('127.0.0.1:' + new URL(client).port, { exact: true })).toBeVisible()
  await guide.getByRole('button', { name: '화면 조작' }).click()
  await expect(guide.getByText('화면 고정 후 편집', { exact: true })).toBeVisible()
  await guide.getByRole('button', { name: 'T3 Code · 앱 첨부' }).click()
  await expect(guide.getByText('앱 목록 불러오기', { exact: true })).toBeVisible()
  await guide.getByRole('button', { name: '연결 설정 열기' }).click()
  await expect(guide).toHaveCount(0)
  await expect(page.getByLabel('localhost 웹 주소')).toHaveValue('http://localhost:3232')
  await button(page, '닫기').click()
  await button(page, '연결 가이드').click()
  await expect(guide).toBeVisible()
  await button(page, '연결 설정 열기').click()
  await expect(page.locator('.pair')).toBeVisible()
  const t = await context.newPage()
  await t.setViewportSize({ width: 768, height: 1024 })
  await t.goto(client)
  await button(t, '연결 가이드').click()
  await expect(t.getByRole('dialog', { name: '연결 가이드' })).toBeVisible()
  await t.getByText('iPad와 Android 홈 화면에 설치하기').click()
  await expect(t.getByText('iPad', { exact: true })).toBeVisible()
  await button(t, '연결 설정 열기').click()
  await expect(t.getByRole('dialog', { name: 'Mac 연결' })).toBeVisible()
  await expect(t.getByLabel('이미지 받을 앱')).toHaveCount(0)
  await t.close()
})

test('일시적인 화면 오류에는 원격 입력을 잠그고 입력 중이던 문구를 유지한다', async ({ page, context }) => {
  await button(page, '앱 · 데스크톱').click()
  await button(page, '창 목록 불러오기').click()
  await page.getByLabel('조작할 창').selectOption('45')
  await button(page, '앱 조작 시작').click()
  await expect(button(page, '조작 종료')).toBeVisible()
  const t = await context.newPage()
  await t.goto(client)
  await button(t, '키보드').click()
  const field = t.getByLabel('전달할 글자')
  await field.fill('유지할 문구')
  frameUnavailable = true
  await expect(t.getByRole('alert')).toContainText('일시적인 화면 오류')
  await expect(button(t, '글자 입력')).toBeDisabled()
  await t.getByAltText('Mac 공유 화면').tap()
  expect(events).toHaveLength(0)
  frameUnavailable = false
  await expect(button(t, '글자 입력')).toBeEnabled()
  await expect(field).toHaveValue('유지할 문구')
  await button(t, '글자 입력').click()
  await expect.poll(() => events).toEqual([{ type: 'text', text: '유지할 문구' }])
  await button(page, '기기 연결').click()
  await button(page, '조작 종료').click()
  await t.close()
})

test('Mac에서 복사한 내용을 조작 화면에 단축키와 태블릿 버튼으로 붙여넣는다', async ({ page, context }) => {
  await page.getByLabel('localhost 웹 주소').fill(local)
  await button(page, '웹 조작 시작').click()
  await expect(button(page, '조작 종료')).toBeVisible({ timeout: 21000 })
  const t = await context.newPage()
  await t.goto(client)
  const screen = t.getByAltText('Mac 공유 화면')
  await expect(screen).toBeVisible()
  const rect = (await screen.boundingBox())!
  await screen.click({ position: { x: rect.width / 2, y: rect.height * 0.375 } })
  macClipboard = { change: '1', text: 'Mac에서 복사' }
  await t.keyboard.press('Meta+v')
  await expect.poll(() => webState.text).toBe('Mac에서 복사')
  await t.keyboard.press('Control+a')
  await t.keyboard.press('Control+c')
  await t.keyboard.press('ArrowRight')
  await t.keyboard.press('Control+v')
  await expect.poll(() => webState.text).toBe('Mac에서 복사Mac에서 복사')
  macClipboard = { change: '2', text: '새 글' }
  await button(t, '전체 선택').click()
  await button(t, '붙여넣기').click()
  await expect.poll(() => webState.text).toBe('새 글')
  await button(t, '패널 접기').click()
  macClipboard = { change: '3', text: ' 추가' }
  await button(t, '붙여넣기').click()
  await expect.poll(() => webState.text).toBe('새 글 추가')
  await button(page, '기기 연결').click()
  await button(page, '조작 종료').click()
  await t.close()
})

test('움직이는 웹을 태블릿에서 바로 고정해도 양쪽 편집기는 2배 원본의 선과 색을 보존한다', async ({
  page,
  context,
}) => {
  await page.getByLabel('localhost 웹 주소').fill(local + '/motion')
  await button(page, '웹 조작 시작').click()
  await expect(button(page, '조작 종료')).toBeVisible({ timeout: 21000 })
  const tablet = await context.newPage()
  await tablet.goto(client)
  const screen = tablet.getByAltText('Mac 공유 화면')
  await expect(screen).toBeVisible()
  await expect.poll(() => screen.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1440)
  const original = tablet.waitForResponse((res) => res.url().endsWith('/api/frame'))
  await button(tablet, '화면 고정 후 편집').click()
  expect((await original).headers()['content-type']).toBe('image/png')
  for (const view of [tablet, page]) {
    const canvas = view.locator('.art canvas')
    await expect(canvas).toHaveAttribute('width', '2880')
    await expect(canvas).toHaveAttribute('height', '1800')
    expect(
      await canvas.evaluate((c: HTMLCanvasElement) => [...c.getContext('2d')!.getImageData(0, 7, 2, 1).data]),
    ).toEqual([239, 20, 53, 255, 31, 81, 240, 255])
  }
  const download = tablet.waitForEvent('download')
  await button(tablet, 'PNG 저장').click()
  const png = readFileSync(await (await download).path())
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([2880, 1800])
  await tablet.close()
})

test('같은 작업대의 실시간 웹에서 복사·붙여넣기와 기기 전환 후 레이어 복구', async ({ page, context }) => {
  test.setTimeout(60000)
  await page.getByLabel('localhost 웹 주소').fill(local)
  await button(page, '웹 조작 시작').click()
  await expect(button(page, '조작 종료')).toBeVisible({ timeout: 21000 })
  const t = await context.newPage()
  await t.goto(client)
  const stage = t.locator('.workspace .stage')
  const screen = stage.getByAltText('Mac 공유 화면')
  await expect(screen).toBeVisible()
  const node = await stage.elementHandle()
  const rect = (await screen.boundingBox())!
  await screen.click({ position: { x: rect.width / 2, y: rect.height * 0.375 } })
  await t.keyboard.type('repo')
  await expect.poll(() => webState.text).toBe('repo')
  await t.keyboard.press('Control+a')
  await t.keyboard.press('Control+c')
  await t.keyboard.press('ArrowRight')
  await t.keyboard.press('Control+v')
  await expect.poll(() => webState.text).toBe('reporepo')
  const pixels = () =>
    screen.evaluate((img: HTMLImageElement) => {
      const c = document.createElement('canvas')
      const ctx = c.getContext('2d')!
      ctx.drawImage(img, 0, 0, 100, 100)
      return [img.naturalWidth, img.naturalHeight, ...ctx.getImageData(5, 5, 1, 1).data]
    })
  const desktop = [2880, 1800, 199, 176, 237, 255]
  await expect.poll(pixels).toEqual(desktop)
  await button(t, '휴대폰').click()
  await expect.poll(pixels).toEqual([780, 1688, 240, 58, 52, 255])
  await button(t, '펜').click()
  const canvas = stage.locator('.art canvas')
  await expect(canvas).toHaveAttribute('width', '780')
  await canvas.tap()
  await expect(t.locator('.layer')).toHaveCount(2)
  await button(t, '태블릿').click()
  await expect(canvas).toHaveAttribute('width', '2048')
  await expect(canvas).toHaveAttribute('height', '2732')
  await button(t, '실행 취소').click()
  await expect(canvas).toHaveAttribute('width', '780')
  await expect(t.locator('.layer')).toHaveCount(2)
  await button(t, '화면 조작').click()
  await expect.poll(pixels).toEqual([2048, 2732, 199, 176, 237, 255])
  await button(t, '웹').click()
  await expect.poll(pixels).toEqual(desktop)
  await screen.click({ position: { x: rect.width / 2, y: rect.height * 0.12 } })
  await expect.poll(() => webState.clicks).toBe(1)
  expect(webState.text).toBe('reporepo')
  expect(await node?.evaluate((el) => el.isConnected)).toBe(true)
  await button(t, '편집기로 돌아가기').click()
  await expect(t.locator('.layer')).toHaveCount(2)
  await button(page, '기기 연결').click()
  await button(page, '조작 종료').click()
  await t.close()
})
