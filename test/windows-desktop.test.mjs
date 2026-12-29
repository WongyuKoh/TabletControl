import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import test from 'node:test'
import { Script } from 'node:vm'
import { centeredBounds, createDisplayBridge } from '../desktop/windows/displays.mjs'
import { launchWindowsInstaller } from '../desktop/windows/update.mjs'
import {
  isGuestResource,
  isSameWebOrigin,
  parseInvitation,
  redactInvitationWarning,
  verifyInvitation,
} from '../desktop/windows/invitation.mjs'

const key = 'aB-_'.repeat(10) + '123'
const suffix = `/#key=${key}`

test('초대 링크는 로컬 HTTP와 유효한 HTTPS만 정규화해 연다', () => {
  for (const [base, origin = base] of [
    ['http://localhost:4176'],
    ['http://LOCALHOST:80', 'http://localhost'],
    ['http://[::1]'],
    ['http://127.0.0.1'],
    ['http://10.0.0.1'],
    ['http://172.16.2.1:65535'],
    ['http://172.31.2.1:4176'],
    ['http://192.168.1.2'],
    ['https://server.example.test:8443'],
    ['https://203.0.113.2:443', 'https://203.0.113.2'],
    ['https://[2001:db8::1]'],
  ]) {
    assert.equal(parseInvitation(base + suffix).href, origin + suffix)
  }
})

test('초대 링크의 모호한 주소, 경로, 쿼리, 사용자 정보와 잘못된 키를 거부한다', () => {
  for (const base of [
    'file://localhost',
    'https://',
    'http://example.test',
    'http://8.8.8.8',
    'http://172.15.0.1',
    'http://172.32.0.1',
    'http://127.1',
    'http://0x7f000001',
    'http://0177.0.0.1',
    'http://10.0.0.256',
    'http://%6cocalhost',
    'http://localhost.example.test',
    'http://[2001:db8::1]',
    'https://a@b',
    'https://@b',
    'https://a:pw@b',
    'https://a:0',
    'https://a:65536',
    'https://a:',
    'https://a:0443',
    'https://a/..',
    'https://a/%2e',
    'https://a/path',
    'https://a?',
    'https://a/?query=x',
    'https://a\\',
    'https://a.',
    'https://a.-test',
    'https://a.123',
  ]) {
    assert.throws(() => parseInvitation(base + suffix), /초대 링크/)
  }
  for (const invalid of [
    undefined,
    42,
    {},
    'https://a',
    'https://a#key=' + key,
    'https://a/?#key=' + key,
    'https://a' + suffix.slice(0, -1),
    'https://a' + suffix + 'a',
    'https://a' + suffix + '\n',
    'https://a' + suffix + '&x',
    'https://a' + suffix + '#',
    'https://a/#key=%61' + key.slice(1),
  ]) {
    assert.throws(() => parseInvitation(invalid), /초대 링크/)
  }
})

test('동일 출처의 HTTP(S) 탐색만 통과하고 참여 창의 로컬 미디어는 유지한다', () => {
  const origin = 'http://127.0.0.1:4175'
  assert.equal(isSameWebOrigin(origin + '/edit?q=1#work', origin), true)
  for (const blocked of [
    'http://localhost:4175/',
    'https://127.0.0.1:4175/',
    'http://127.0.0.1:4176/',
    'http://other.test/?url=' + origin,
    'http://user@127.0.0.1:4175/',
    'mailto:name@example.test',
    'file:///C:/file.html',
    'about:blank',
    'data:text/html,text',
    'blob:' + origin + '/image',
    'not a URL',
  ]) {
    assert.equal(isSameWebOrigin(blocked, origin), false)
  }
  assert.equal(isGuestResource(origin + '/api/status', origin), true)
  assert.equal(isGuestResource('data:image/png;base64,', origin), true)
  assert.equal(isGuestResource('blob:' + origin + '/image', origin), true)
  assert.equal(isGuestResource('blob:https://other.test/image', origin), false)
  assert.equal(isGuestResource('https://other.test/script.js', origin), false)
})

test('탐색 실패 경고에서 초대 링크와 키를 제거한다', () => {
  const warning = `Failed to load URL: http://localhost:4176${suffix} with error: ERR_CONNECTION_RESET`
  const sanitized = redactInvitationWarning(warning, 'electron')
  assert.match(sanitized, /초대 화면/)
  assert.doesNotMatch(sanitized, /localhost|#key=/)
  const unrelated = 'Failed to load URL: http://127.0.0.1:4175/ with error: ERR_CONNECTION_RESET'
  assert.equal(redactInvitationWarning(unrelated, 'electron'), unrelated)
})

test('초대 키를 게스트 상태 요청에만 보내고 호스트, 리디렉션, 메인 키를 거부한다', async (t) => {
  let mode = 'guest'
  const requests = []
  const server = createServer((req, res) => {
    requests.push([req.url, req.headers.authorization])
    if (req.url === '/api/session') {
      if (mode === 'session-redirect') return res.writeHead(302, { Location: '/redirect' }).end()
      return res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ role: mode === 'host' ? 'host' : 'guest' }))
    }
    if (req.url !== '/api/status') return res.writeHead(404).end()
    if (mode === 'status-redirect') return res.writeHead(302, { Location: '/redirect' }).end()
    if (mode === 'expired') return res.writeHead(401).end()
    const participant = {
      id: mode === 'main' ? 'main' : 'one',
      name: mode === 'large' ? 'a'.repeat(5000) : '참여자',
    }
    return res
      .writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      .end(JSON.stringify({ participant }))
  })
  t.after(() => new Promise((resolve) => server.close(resolve)))
  await once(server.listen(0, '127.0.0.1'), 'listening')
  const invitation = parseInvitation(`http://127.0.0.1:${server.address().port}${suffix}`)
  const run = () => verifyInvitation(invitation, fetch, AbortSignal.timeout(2000))
  const session = ['/api/session', undefined]
  const status = ['/api/status', 'Bearer ' + key]
  assert.equal(await run(), true)
  assert.deepEqual(requests.splice(0), [session, status])
  for (const scenario of ['host', 'session-redirect', 'status-redirect', 'main', 'expired', 'large']) {
    mode = scenario
    assert.equal(await run(), false, scenario)
    assert.deepEqual(
      requests.splice(0),
      ['host', 'session-redirect'].includes(scenario) ? [session] : [session, status],
    )
  }
})

test('Electron session.fetch처럼 URL 없는 응답에서도 초대를 확인한다', async () => {
  const invitation = parseInvitation('http://localhost:4176' + suffix)
  const calls = []
  const fetch = async (url, options) => {
    calls.push([url, options.redirect, options.credentials, options.headers?.Authorization])
    return Response.json(
      url.endsWith('/session') ? { role: 'guest' } : { participant: { id: 'one', name: '참여자' } },
    )
  }
  assert.equal(await verifyInvitation(invitation, fetch, AbortSignal.timeout(2000)), true)
  assert.deepEqual(calls, [
    ['http://localhost:4176/api/session', 'error', 'omit', undefined],
    ['http://localhost:4176/api/status', 'error', 'omit', 'Bearer ' + key],
  ])
})

function monitor(id, x, width, height, label = 'HDMI', workArea = { x, y: 0, width, height }) {
  return { id, label, bounds: { x, y: 0, width, height }, workArea }
}

function displayFixture() {
  const primary = monitor(2 ** 54, 0, 1920, 1080)
  const secondary = monitor(-4159004158, -700, 700, 500, 'HDMI', { x: -700, y: 21, width: 680, height: 479 })
  let connected = [primary, secondary]
  const win = {
    bounds: { x: 10, y: 10, width: 1280, height: 820 },
    minimum: [760, 520],
    destroyed: false,
    maximized: false,
    fullScreen: false,
    minimized: false,
    restore() {
      this.minimized = false
    },
    isDestroyed() {
      return this.destroyed
    },
    isMaximized() {
      return this.maximized
    },
    isFullScreen() {
      return this.fullScreen
    },
    isMinimized() {
      return this.minimized
    },
    getBounds() {
      return this.bounds
    },
    setBounds(bounds) {
      this.bounds = bounds
    },
    getMinimumSize() {
      return this.minimum
    },
    setMinimumSize(...size) {
      this.minimum = size
    },
  }
  const screen = {
    getAllDisplays: () => connected,
    getPrimaryDisplay: () => primary,
    getDisplayMatching: ({ x, width }) => (x + width / 2 >= 0 ? primary : secondary),
  }
  return {
    primary,
    secondary,
    win,
    bridge: createDisplayBridge(screen, () => win),
    setDisplays: (displays) => {
      connected = displays
    },
  }
}

test('모니터 ID는 양의 안전한 정수이며 순서 변경과 재연결 때 유지한다', () => {
  const { primary, secondary, bridge, setDisplays, win } = displayFixture()
  const first = bridge.listDisplays()
  assert.equal(new Set(first.map((display) => display.id)).size, 2)
  assert.ok(first.every(({ id }) => Number.isSafeInteger(id) && id > 0))
  assert.deepEqual(first[0], {
    id: first[0].id,
    name: `HDMI · ${first[0].id}`,
    ...primary.bounds,
    main: true,
    current: true,
  })
  assert.deepEqual(first[1], {
    id: first[1].id,
    name: `HDMI · ${first[1].id}`,
    ...secondary.bounds,
    main: false,
    current: false,
  })
  assert.deepEqual(bridge.screen, { id: first[0].id, name: first[0].name })
  setDisplays([secondary, primary, monitor(-1, 1920, 100, 100)])
  assert.deepEqual(bridge.listDisplays(), first.toReversed())
  setDisplays([primary])
  assert.equal(bridge.listDisplays()[0].id, first[0].id)
  setDisplays([primary, secondary, monitor(-10, 1920, 800, 600, '')])
  assert.equal(bridge.listDisplays()[1].id, first[1].id)
  assert.match(bridge.listDisplays()[2].name, /^모니터 \d+$/)
  win.destroyed = true
  assert.equal(bridge.screen, undefined)
})

test('창을 작업 영역의 가운데로 옮기고 작은 모니터에 맞춰 최소 크기를 조정한다', async () => {
  const { bridge, win, secondary } = displayFixture()
  assert.deepEqual(centeredBounds(win.bounds, { x: -1821, y: 100, width: 1601, height: 1001 }), {
    x: -1661,
    y: 190,
    width: 1280,
    height: 820,
  })
  const [main, target] = bridge.listDisplays()
  win.minimized = true
  assert.equal(await bridge.move(target.id), undefined)
  assert.equal(win.minimized, false)
  assert.deepEqual(win.bounds, secondary.workArea)
  assert.deepEqual(win.minimum, [680, 479])
  assert.deepEqual(bridge.screen, { id: target.id, name: target.name })
  await bridge.move(main.id)
  assert.deepEqual(win.bounds, { x: 580, y: 280, width: 760, height: 520 })
  assert.deepEqual(win.minimum, [760, 520])
})

test('잘못된 모니터·전체 화면·최대화·실제 배치 실패를 거부한다', async () => {
  const { bridge, win, primary, secondary, setDisplays } = displayFixture()
  const target = bridge.listDisplays()[1].id
  for (const invalid of [0, -1, 0.5, String(target), NaN, 2 ** 54])
    await assert.rejects(bridge.move(invalid), /모니터를 찾을 수/)
  win.maximized = true
  await assert.rejects(bridge.move(target), /최대화/)
  win.maximized = false
  win.fullScreen = true
  await assert.rejects(bridge.move(target), /전체 화면/)
  win.fullScreen = false
  setDisplays([primary])
  await assert.rejects(bridge.move(target), /모니터를 찾을 수/)
  setDisplays([primary, secondary])
  win.setBounds = () => {} // 운영체제가 이동을 반영하지 않았다.
  await assert.rejects(bridge.move(target), /위치를 확인하지 못/)
  assert.deepEqual(win.minimum, [760, 520])
})

test('preload는 관리 화면의 최상위 프레임에서만 전용 Promise API를 노출한다', async () => {
  const script = new Script(
    await readFile(new URL('../desktop/windows/preload.mjs', import.meta.url), 'utf8'),
  )
  const worlds = new Map()
  const calls = []
  const pending = Promise.resolve(true)
  function load(origin, isMainFrame) {
    script.runInNewContext({
      process: { isMainFrame },
      location: { origin },
      require(module) {
        assert.equal(module, 'electron')
        return {
          contextBridge: { exposeInMainWorld: (name, api) => worlds.set(name, api) },
          ipcRenderer: {
            invoke: (...args) => {
              calls.push(args)
              return pending
            },
          },
        }
      },
    })
  }
  load('https://remote.test', true)
  load('http://127.0.0.1:4175', false)
  assert.equal(worlds.size, 0)
  load('http://127.0.0.1:4175', true)
  assert.deepEqual([...worlds.keys()].sort(), ['tabletControlPlatform', 'webkit'])
  assert.equal(worlds.get('tabletControlPlatform'), 'win32')
  const webkit = worlds.get('webkit')
  assert.deepEqual(Object.keys(webkit), ['messageHandlers'])
  assert.deepEqual(Object.keys(webkit.messageHandlers), ['joinInvitation'])
  const api = webkit.messageHandlers.joinInvitation
  assert.deepEqual(Object.keys(api), ['postMessage'])
  const address = 'http://localhost:4176' + suffix
  assert.equal(api.postMessage(address), pending)
  assert.equal(await pending, true)
  assert.deepEqual(calls, [['tabletcontrol:join-invitation', address]])
})

test('Windows 업데이트 설치 파일을 무인 모드로 실행하고 설치 뒤 앱을 다시 시작하도록 넘긴다', async () => {
  const calls = []
  let unreferenced = false
  const child = new EventEmitter()
  child.unref = () => {
    unreferenced = true
  }
  await launchWindowsInstaller(
    'C:\\Users\\Test\\AppData\\Local\\Temp\\tabletcontrol-update\\TabletControl-0.1.2-windows-x64-setup.exe',
    (file, args, options) => {
      calls.push({ file, args, options })
      queueMicrotask(() => child.emit('spawn'))
      return child
    },
  )
  assert.equal(calls.length, 1)
  assert.match(calls[0].file, /TabletControl-0\.1\.2-windows-x64-setup\.exe$/)
  assert.deepEqual(calls[0].args, ['/S', '--updated', '--force-run'])
  assert.deepEqual(calls[0].options, {
    cwd: 'C:\\Users\\Test\\AppData\\Local\\Temp\\tabletcontrol-update',
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  assert.equal(unreferenced, true)
})

test('Windows 업데이트 설치 파일을 시작하지 못하면 오류를 전달하고 잘못된 경로는 실행하지 않는다', async () => {
  const child = new EventEmitter()
  child.unref = () => {}
  const failure = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
  await assert.rejects(
    launchWindowsInstaller('C:\\Temp\\TabletControl-0.1.2-windows-x64-setup.exe', () => {
      queueMicrotask(() => child.emit('error', failure))
      return child
    }),
    /ENOENT/,
  )
  let called = false
  await assert.rejects(
    launchWindowsInstaller('C:\\Temp\\not-an-installer.txt', () => {
      called = true
      return child
    }),
    /설치 파일/,
  )
  assert.equal(called, false)
})
