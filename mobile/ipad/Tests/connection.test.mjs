import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { promisify } from 'node:util'
import { createHandler } from '../../../server/relay.mjs'

const dir = await mkdtemp(resolve(tmpdir(), 'tablet-ipad-'))
const binary = resolve(dir, 'connection-tests')
before(async () => {
  // 앱 프로젝트와 다른 버전을 넣어 UA와 버전 비교가 실제 번들 정보를 사용하는지 확인한다.
  const plist = resolve(dir, 'Info.plist')
  await writeFile(plist, `<plist version="1.0"><dict>
    <key>CFBundleVersion</key><string>12</string>
    <key>CFBundleShortVersionString</key><string>3.2.1</string>
  </dict></plist>`)
  await promisify(execFile)('swiftc', [
    '-swift-version', '6', '-parse-as-library',
    '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', plist,
    resolve(import.meta.dirname, '../TabletControl/AppUpdate.swift'),
    resolve(import.meta.dirname, '../TabletControl/Connection.swift'),
    resolve(import.meta.dirname, '../TabletControl/ConnectionModel.swift'),
    resolve(import.meta.dirname, '../TabletControl/PairingKeychain.swift'),
    resolve(import.meta.dirname, '../TabletControl/WebConfiguration.swift'),
    resolve(import.meta.dirname, 'ConnectionTests.swift'), '-o', binary,
  ])
})
after(() => rm(dir, { recursive: true, force: true }))

function run(address, ...args) {
  return new Promise((accept, reject) => {
    const child = execFile(binary, args, { timeout: 15000 }, (error, stdout) =>
      error ? reject(error) : accept(stdout.trim()),
    )
    child.stdin.end(address + '\n')
  })
}

async function listen(t, server) {
  await once(server.listen(0, '127.0.0.1'), 'listening')
  t.after(() => server.close())
  return 'http://127.0.0.1:' + server.address().port
}

test('허용된 호스트·포트·키를 파싱하고 변형된 주소는 거부한다', () => run('', '--addresses'))

test('관리자에게는 키를 보내지 않고 리디렉션과 비정상 응답을 거부한다', async (t) => {
  const key = 'a'.repeat(41) + '_-'
  let scenario
  const requests = []
  const base = await listen(t, createServer((req, res) => {
    const auth = req.headers.authorization
    requests.push([req.url, auth === undefined ? 'none' : auth === 'Bearer ' + key ? 'key' : 'other'])
    if (scenario === req.url) return res.writeHead(302, { Location: '/redirect' }).end()
    if (req.url === '/') {
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<script>
        const received = location.hash === '#key=${key}'
        history.replaceState(null, '', '/')
      </script>`)
    }
    if (req.url === '/same') return res.writeHead(204).end()
    const json = (data) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
    if (req.url === '/api/session') return json({ role: scenario === 'host' ? 'host' : 'guest' })
    if (req.url === '/api/status') {
      if (scenario === 'expired') return res.writeHead(401).end()
      if (scenario === 'large') return json({ sharing: true, body: 'a'.repeat(4096) })
      if (scenario === 'malformed') return json({ sharing: true, participant: true })
      if (scenario === 'closed') return json({ sharing: false })
      return json({ sharing: true })
    }
    res.writeHead(404).end()
  }))
  const session = ['/api/session', 'none']
  const status = ['/api/status', 'key']
  async function check(mode, expected, ...calls) {
    scenario = mode
    requests.length = 0
    assert.equal(await run(base + '/#key=' + key, ...(mode === 'web' ? ['--web'] : [])), expected, mode)
    assert.deepEqual(requests, calls, mode)
  }
  for (const mode of ['host', '/api/session']) await check(mode, 'wrongServer', session)
  for (const mode of ['expired', 'large', 'malformed', 'closed', '/api/status'])
    await check(mode, 'invalidKey', session, status)
  await t.test('WebKit 편집기에서 세션 키 분리, 설치 버전 표시와 업데이트 요청을 확인한다', () =>
    check('web', 'accepted', session, status, ['/', 'none'], ['/same', 'none']),
  )
})

test('등록한 Mac에서 기기 키로 다시 확인한 새 iPad 빌드의 Apple 링크만 허용한다', async (t) => {
  const key = 'd'.repeat(43)
  const serverId = 's'.repeat(43)
  const flight = 'https://testflight.apple.com/join/1BcD23eF'
  const store = 'https://apps.apple.com/app/id12345678'
  const release = { versionCode: 13, versionName: '3.3', url: flight }
  const calls = []
  let response
  const base = await listen(t, createServer((req, res) => {
    const auth = req.headers.authorization
    const credential = auth === undefined ? 'none' : auth === 'Bearer ' + key ? 'device' : 'other'
    calls.push([req.method, req.url, credential].join(' '))
    const json = (value) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
    if (req.url === '/api/session') return json({ role: 'guest' })
    if (req.url === '/api/pairing')
      return json({ serverId: response === 'changed' && calls.length > 3 ? 'x'.repeat(43) : serverId })
    if (req.url === '/api/status') return json({ sharing: true, pairable: true })
    if (req.url !== '/api/updates') return res.writeHead(404).end()
    if (response === 'redirect') return res.writeHead(307, { Location: '/redirect' }).end()
    if (response === 'revoked') return res.writeHead(401).end()
    if (response === 'html')
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end(JSON.stringify({ ipad: release }))
    return json({ android: release, ipad: response })
  }))
  const identity = ['GET /api/session none', 'GET /api/pairing none']
  const address = base + '/#key=' + 'q'.repeat(43)
  assert.equal(await run(address, '--model', 'cancelUpdate'), 'cancelled')
  assert.deepEqual(calls, [...identity, 'GET /api/status device'])
  async function check(value, expected = 'blocked') {
    response = value
    calls.length = 0
    assert.equal(await run(address, '--model', 'update'), expected, JSON.stringify(value))
    assert.deepEqual(calls, [
      ...identity, 'GET /api/status device', ...identity,
      ...(value === 'changed' ? [] : ['GET /api/updates device']),
    ])
  }
  await check(release, '13 3.3 ' + flight)
  await check({ ...release, url: store }, '13 3.3 ' + store)
  for (const value of ['changed', 'redirect', 'revoked', 'html', undefined, null]) await check(value)
  for (const versionCode of [0, 11, 12, 12.5, '13', true, null]) await check({ ...release, versionCode })
  for (const versionName of ['', '3.x', '3.3\n주소', null]) await check({ ...release, versionName })
  for (const url of [
    undefined, '', flight + '/', flight + 'A', flight.slice(0, -1), flight.slice(0, -1) + '_',
    flight + '?', flight + '#', flight + '\n', flight.replace('https:', 'http:'),
    flight.replace('com/', 'com:443/'), flight.replace('//', '//user:password@'),
    flight.replace('apple.com', 'apple.com.example'), flight.replace('1B', '%31B'),
    store + '/extra', store + '?id=1', store + '#fragment', store + 'a', store + '９',
    store.replace('/app/', '/kr/app/'), 'itms-services://example', 'https://example.com/app/id1',
  ]) await check({ ...release, url })
})

test('기존 Mac 서버에서 메인 키와 참여자 키를 검증하고 초대 해제를 반영한다', async (t) => {
  const tablet = createServer()
  const guest = await listen(t, tablet)
  const handler = createHandler({ guestPort: tablet.address().port, lan: false })
  tablet.on('request', handler)
  const mac = await listen(t, createServer(handler))
  const { token } = await (await fetch(mac + '/api/session')).json()
  const send = (path, data, method = 'POST') =>
    fetch(mac + '/api/' + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  const { pairKey } = await (await send('session', { enabled: true, autoPaste: false })).json()
  const { key, id } = await (await send('invitations', { name: '테스트' })).json()
  const verify = (value) => run(guest + '/#key=' + value)
  assert.equal(await verify(pairKey), 'accepted')
  assert.equal(await verify(key), 'accepted')
  assert.equal(await verify(token), 'invalidKey')
  assert.equal(await run(mac + '/#key=' + pairKey), 'wrongServer')
  await send('invitations', { id }, 'DELETE')
  assert.equal(await verify(key), 'invalidKey')
})

test('메인 QR만 등록하고 기기 키로 재연결·취소·삭제한다', async (t) => {
  const qr = 'q'.repeat(43)
  const key = 'd'.repeat(43)
  const serverId = 's'.repeat(43)
  const session = 'GET /api/session none'
  const identity = 'GET /api/pairing none'
  const registration = 'POST /api/pairing qr'
  const deletion = 'DELETE /api/pairing device'
  const initial = 'GET /api/status qr'
  const restored = 'GET /api/status device'
  const calls = []
  let scenario
  const base = await listen(t, createServer((req, res) => {
    const auth = req.headers.authorization
    const token = !auth ? 'none' : auth === 'Bearer ' + qr ? 'qr' : auth === 'Bearer ' + key ? 'device' : 'other'
    const route = [req.method, req.url, token].join(' ')
    calls.push(route)
    const json = (data) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
    if (scenario === route) return res.writeHead(307, { Location: '/redirect' }).end()
    if (route === session) {
      if (scenario === 'unavailable' && calls.length === 1) return res.writeHead(503).end()
      return json({ role: scenario === 'host' ? 'host' : 'guest' })
    }
    if (route === identity) {
      if (scenario === 'unknown') return res.writeHead(401).end()
      return json({ serverId: scenario === 'changed' ? 'x'.repeat(43) : serverId })
    }
    if (route === initial) {
      if (scenario === 'invite' || scenario === 'cancel')
        return json({ sharing: true, pairable: true, participant: { id: 'p', name: '참여자' } })
      if (scenario === 'legacy') return json({ sharing: true })
      if (scenario === 'null') return json({ sharing: true, participant: null, pairable: true })
      if (scenario === 'string') return json({ sharing: true, pairable: 'true' })
      return json({ sharing: true, pairable: true })
    }
    if (route === registration) {
      if (scenario === 'error') return res.writeHead(503).end()
      if (scenario === 'echo') return json({ key: qr, serverId })
      if (scenario === 'badKey') return json({ key: key + '/', serverId })
      if (scenario === 'badId') return json({ key, serverId: 'bad' })
      return json({ key, serverId })
    }
    if (route === restored) {
      if (scenario === 401 || scenario === 403) return res.writeHead(scenario).end()
      if (scenario === 'cancel') return res.writeHead(503).end()
      return json({ sharing: true, pairable: true })
    }
    if (route === deletion) return res.writeHead(204).end()
    res.writeHead(404).end()
  }))
  const offline = await listen(t, createServer((req, res) => res.writeHead(503).end()))
  async function check(mode, response, expected, ...requests) {
    calls.length = 0
    scenario = response
    assert.equal(await run(base + '/#key=' + qr, '--model', offline, mode), expected, mode + ' ' + response)
    assert.deepEqual(calls, requests, mode + ' ' + response)
  }

  await check('initial', 'ok', 'device saved', session, initial, registration)
  for (const response of ['legacy', 'invite', 'null', 'string'])
    await check('initial', response, 'temporary empty', session, initial)
  for (const response of ['badKey', 'badId', 'echo', 'error', registration])
    await check('initial', response, 'temporary empty', session, initial, registration)
  await check('restore', 'host', 'closed saved', session)
  for (const response of ['changed', 'unknown', identity])
    await check('restore', response, 'closed saved', session, identity)
  await check('restore', 'ok', 'device saved', session, identity, restored)
  await check('restore', 'unavailable', 'device saved', session, session, identity, restored)
  await check('cancel', 'cancel', 'temporary saved', session, identity, restored, session, initial)
  for (const response of [401, 403])
    await check('restore', response, 'closed empty', session, identity, restored)
  await check('add', 'ok', 'added', session, initial, registration, session, initial, registration)
  await check('switch', 'ok', 'switched', session, identity, restored, session, identity, restored)
  await check('delete', 'host', 'closed empty', session)
  await check('delete', 'changed', 'closed empty', session, identity)
  await check('delete', deletion, 'closed empty', session, identity, deletion)
  await check('delete', 'ok', 'closed empty', session, identity, deletion)
})
