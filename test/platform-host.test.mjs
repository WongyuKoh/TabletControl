import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { register } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { defaultStorage } from '../server/platform.mjs'
import { startHost } from '../server/start.mjs'

const local = '127.0.0.1'
const address = (port) => `http://${local}:${port}`
const startUrl = new URL('../server/start.mjs', import.meta.url).href
const moduleUrl = (source) => 'data:text/javascript,' + encodeURIComponent(source)

// Windows 창과 모니터의 실제 구현은 별도 단위에서 관리한다. 호스트가 올바른 모듈을 고르는지만 검증한다.
register(
  moduleUrl(`
  let data
  export function initialize(options) { data = options }
  export function resolve(specifier, context, nextResolve) {
    if (context.parentURL === data.startUrl && data[specifier])
      return { url: data[specifier], shortCircuit: true }
    return nextResolve(specifier, context)
  }
`),
  {
    parentURL: import.meta.url,
    data: {
      startUrl,
      './win-control.mjs': moduleUrl(`
      export function listWindows() { return [{ id: 3, title: 'Windows 창' }] }
      export function chooseApp() { throw Error('Windows에서 앱 선택을 취소했습니다.') }
      export function openMac() { return { close() { globalThis.testWindowsClose?.() } } }
      export function openApp() {}
    `),
      './win-monitor.mjs': moduleUrl(`
      export function listDisplays() { return [{ id: 4, name: 'Windows 모니터' }] }
      export function openDisplay() { return { close() { globalThis.testMonitorClose?.() } } }
    `),
    },
  },
)

async function freePorts() {
  const servers = [createServer(), createServer()]
  try {
    await Promise.all(servers.map((server) => once(server.listen(0, local), 'listening')))
    return servers.map((server) => server.address().port)
  } finally {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
  }
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'tablet-platform-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'dist'))
  await writeFile(join(root, 'dist', 'index.html'), '<p>호스트</p>')
  await mkdir(join(root, 'release'))
  await writeFile(
    join(root, 'release', 'TabletControl.ipad.json'),
    '{"versionName":"1.2.3","versionCode":42}',
  )
  return root
}

function environment(t, values = {}) {
  for (const name of [
    'PORT',
    'TABLET_PORT',
    'TABLET_BIND',
    'TABLET_ORIGIN',
    'TABLET_DESKTOP',
    'TABLET_WEB_SESSION_DIR',
    'TABLET_PAIRING_DIR',
  ]) {
    const previous = process.env[name]
    t.after(() => (previous === undefined ? delete process.env[name] : (process.env[name] = previous)))
    if (Object.hasOwn(values, name)) process.env[name] = values[name]
    else delete process.env[name]
  }
}

function request(port, path, { method = 'GET', token, data, origin } = {}) {
  return fetch(address(port) + '/api/' + path, {
    method,
    headers: {
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(origin && { Origin: origin }),
      ...(data && { 'Content-Type': 'application/json' }),
    },
    body: JSON.stringify(data),
  })
}

test('호스트 모듈을 import해도 포트를 열거나 시그널 핸들러를 설치하지 않는다', () => {
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
    const count = () => ['SIGINT', 'SIGTERM'].map((event) => process.listenerCount(event)).join(',')
    const before = count()
    const { startHost } = await import(${JSON.stringify(startUrl)})
    console.log(typeof startHost, count() === before)
  `,
    ],
    {
      env: { ...process.env, PORT: 'invalid', TABLET_DESKTOP: '1' },
      encoding: 'utf8',
      timeout: 10000,
    },
  )
  assert.equal(child.status, 0, child.stderr || child.error?.message)
  assert.equal(child.stdout.trim(), 'function true')
})

test('플랫폼별 환경과 홈 디렉터리에서 기본 저장 경로를 계산한다', () => {
  assert.equal(
    defaultStorage('win32', { APPDATA: 'D:\\사용자 데이터' }, 'C:\\Users\\user'),
    'D:\\사용자 데이터\\TabletControl',
  )
  assert.equal(
    defaultStorage('win32', {}, 'C:\\Users\\user'),
    'C:\\Users\\user\\AppData\\Roaming\\TabletControl',
  )
  assert.equal(
    defaultStorage('darwin', {}, '/Users/user'),
    '/Users/user/Library/Application Support/TabletControl',
  )
  assert.equal(
    defaultStorage('linux', { XDG_CONFIG_HOME: '/mnt/settings' }, '/home/user'),
    '/mnt/settings/TabletControl',
  )
  assert.equal(defaultStorage('linux', {}, '/home/user'), '/home/user/.config/TabletControl')
})

test('Windows 데스크톱 호스트가 환경, Electron 창 브리지와 분리된 HTTP 포트를 사용한다', async (t) => {
  const root = await fixture(t)
  const [port, guestPort] = await freePorts()
  const origin = 'https://tablet.example'
  const pairs = join(root, 'device-override')
  const profiles = join(root, 'profile-override')
  environment(t, {
    PORT: port,
    TABLET_PORT: guestPort,
    TABLET_BIND: local,
    TABLET_ORIGIN: origin,
    TABLET_DESKTOP: 1,
    TABLET_WEB_SESSION_DIR: profiles,
    TABLET_PAIRING_DIR: pairs,
  })
  const windowBridge = {
    listDisplays: () => [{ id: 7, name: '전자 창', current: true }],
    screen: { id: 7, name: '전자 창' },
    move: t.mock.fn(async () => {}),
  }
  const log = t.mock.fn()
  const host = await startHost({ root, storage: join(root, 'storage'), platform: 'win32', windowBridge, log })
  t.after(() => host.stop())
  assert.equal(host.port, port)
  assert.equal(host.guestPort, guestPort)
  assert.equal(typeof host.handler, 'function')
  assert.deepEqual(
    log.mock.calls.map(({ arguments: args }) => args),
    [
      [
        `TabletControl Windows  http://localhost:${port}\n태블릿 전용 포트 ${guestPort} · Windows에서 기기 연결을 켜세요.`,
      ],
    ],
  )
  assert.equal(await (await fetch(address(port))).text(), '<p>호스트</p>')
  assert.deepEqual(await (await request(guestPort, 'session')).json(), { role: 'guest' })
  const admin = await (await request(port, 'session')).json()
  assert.equal(admin.role, 'host')
  assert.equal(admin.desktop, true)
  assert.equal(admin.screenId, 7)
  assert.equal(admin.guestPort, guestPort)
  assert.equal(admin.origin, origin)
  assert.deepEqual(admin.urls, [])
  assert.equal(admin.updates.ipad.versionCode, 42)
  const { token } = admin
  assert.deepEqual(await (await request(port, 'windows', { token })).json(), [{ id: 3, title: 'Windows 창' }])
  const choose = await request(port, 'choose-app', { method: 'POST', token })
  assert.equal(choose.status, 400)
  assert.equal((await choose.json()).message, 'Windows에서 앱 선택을 취소했습니다.')
  assert.deepEqual(await (await request(port, 'displays', { token })).json(), windowBridge.listDisplays())
  assert.equal((await request(port, 'display', { method: 'POST', token, data: { id: 7 } })).status, 204)
  assert.deepEqual(
    windowBridge.move.mock.calls.map(({ arguments: args }) => args),
    [[7]],
  )
  assert.deepEqual(await (await request(port, 'paste-targets', { token })).json(), [])

  const data = { enabled: true, autoPaste: false }
  const { pairKey } = await (await request(port, 'session', { method: 'POST', token, data })).json()
  assert.equal((await request(guestPort, 'pairing', { method: 'POST', token: pairKey, origin })).status, 200)
  assert.equal(JSON.parse(await readFile(join(pairs, 'devices.json'), 'utf8')).devices.length, 1)
  assert.equal(
    (await request(guestPort, 'status', { token: pairKey, origin: 'https://different.example' })).status,
    403,
  )
  const clear = { method: 'DELETE', token, data: { url: 'http://localhost:3000' } }
  assert.equal((await request(port, 'web-session', clear)).status, 204)
  assert.deepEqual(await readdir(profiles), [])

  const stopped = host.stop()
  assert.equal(host.stop(), stopped)
  await stopped
  for (const closed of [port, guestPort]) {
    const server = createServer()
    await once(server.listen(closed, local), 'listening')
    await new Promise((resolve) => server.close(resolve))
  }
})

test('Windows의 독립 호스트는 네이티브 모니터를 열고 호스트 종료 시 창을 닫는다', async (t) => {
  environment(t)
  const [port, guestPort] = await freePorts()
  const storage = await fixture(t)
  const host = await startHost({ platform: 'win32', port, guestPort, bind: local, storage, log() {} })
  t.after(() => host.stop())
  globalThis.testWindowsClose = t.mock.fn()
  globalThis.testMonitorClose = t.mock.fn()
  t.after(() => {
    delete globalThis.testWindowsClose
    delete globalThis.testMonitorClose
  })
  const { token } = await (await request(port, 'session')).json()
  const post = (path, data) => request(port, path, { method: 'POST', token, data })
  assert.equal((await post('session', { enabled: true, autoPaste: false })).status, 200)
  assert.deepEqual(await (await request(port, 'displays', { token })).json(), [
    { id: 4, name: 'Windows 모니터' },
  ])
  assert.equal((await post('display', { id: 4 })).status, 200)
  assert.equal((await post('control', { kind: 'mac', windowId: 3 })).status, 200)
  await host.stop()
  assert.equal(globalThis.testWindowsClose.mock.callCount(), 1)
  assert.equal(globalThis.testMonitorClose.mock.callCount(), 1)
})

test('설정 오류를 보고하고 관리 포트가 이미 사용 중이면 태블릿 포트를 반환한다', async (t) => {
  environment(t)
  await assert.rejects(startHost({ platform: 'linux' }), /지원하지 않는 서버 플랫폼/)
  await assert.rejects(startHost({ platform: 'win32', port: 1, guestPort: 1 }), /서로 다른 유효한 포트/)
  await assert.rejects(
    startHost({ platform: 'win32', origin: 'https://tablet.example/path' }),
    /TABLET_ORIGIN/,
  )
  const [port, guestPort] = await freePorts()
  const existing = createServer().listen(port, local)
  await once(existing, 'listening')
  t.after(() => existing.close())
  await assert.rejects(
    startHost({ platform: 'win32', port, guestPort, bind: local, storage: await fixture(t) }),
    {
      code: 'EADDRINUSE',
    },
  )
  const guest = createServer().listen(guestPort, local)
  await once(guest, 'listening')
  await new Promise((resolve) => guest.close(resolve))
})

test(
  'Mac CLI가 Swift 앱의 준비 로그를 같은 순서로 내보내고 stdin 종료 신호를 처리한다',
  {
    skip: process.platform !== 'darwin',
    timeout: 10000,
  },
  async (t) => {
    const [port, guestPort] = await freePorts()
    const dir = await fixture(t)
    const env = {
      ...process.env,
      PORT: String(port),
      TABLET_PORT: String(guestPort),
      TABLET_BIND: local,
      TABLET_DESKTOP: '1',
      TABLET_WEB_SESSION_DIR: join(dir, 'sessions'),
      TABLET_PAIRING_DIR: join(dir, 'pairings'),
      TABLET_ORIGIN: '',
    }
    const child = spawn(process.execPath, ['--import', './desktop/watch-parent.mjs', 'server/start.mjs'], {
      env,
    })
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    })
    const exited = once(child, 'exit')
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    assert.equal((await lines.next()).value, `TabletControl Mac  http://localhost:${port}`)
    assert.equal((await lines.next()).value, `태블릿 전용 포트 ${guestPort} · Mac에서 기기 연결을 켜세요.`)
    assert.equal((await (await request(port, 'session')).json()).desktop, true)
    assert.deepEqual(await (await request(guestPort, 'session')).json(), { role: 'guest' })
    child.stdin.end()
    assert.deepEqual(await exited, [0, null])
  },
)
