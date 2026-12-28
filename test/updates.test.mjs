import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { androidRelease, createUpdates, ipadRelease, readAndroid } from '../server/updates.mjs'
import { createPairings } from '../server/pairings.mjs'
import { createHandler } from '../server/relay.mjs'

const tabletLink = '/api/updates/tablet-link'
const bytes = Buffer.from('TabletControl.apk test')
const android = {
  bytes,
  release: androidRelease(
    { packageName: 'local.tabletcontrol.tablet', versionCode: 12, versionName: '1.11' },
    bytes,
  ),
}
const ipad = { versionCode: 4, versionName: '1.2' }

test('APK의 크기, 패키지 이름과 해시가 배포 기록과 일치해야 한다', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'tablet-release-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  assert.equal(readAndroid(folder), undefined)
  const meta = join(folder, 'TabletControl.android.json')
  const apk = join(folder, 'TabletControl.apk')
  writeFileSync(meta, JSON.stringify(android.release))
  writeFileSync(apk, bytes)
  const loaded = readAndroid(folder)
  assert.deepEqual(loaded, android)
  writeFileSync(apk, Buffer.alloc(bytes.length))
  assert.throws(() => readAndroid(folder))
  assert.deepEqual(loaded.bytes, bytes)
  writeFileSync(apk, bytes)
  for (const patch of [
    { size: 1 },
    { versionCode: 0 },
    { versionCode: '2' },
    { versionName: 'bad' },
    { packageName: 'other' },
  ]) {
    writeFileSync(meta, JSON.stringify({ ...android.release, ...patch }))
    assert.throws(() => readAndroid(folder))
  }
})

test('iPad 빌드 번호가 일치하고 선택한 배포 경로가 Apple 공식 주소여야 한다', () => {
  const settings = 'CURRENT_PROJECT_VERSION = 4;\nMARKETING_VERSION = 1.2;\n'
  assert.deepEqual(ipadRelease(settings + settings), ipad)
  assert.throws(() => ipadRelease(settings + 'CURRENT_PROJECT_VERSION = 3;'))
  for (const url of ['https://testflight.apple.com/join/ABCd1234', 'https://apps.apple.com/app/id12345678'])
    assert.deepEqual(ipadRelease(settings, url), { ...ipad, url })
  for (const url of [
    'https://testflight.apple.com.evil.test/join/ABCd1234',
    'https://apps.apple.com/app/id1?q=evil',
    'http://apps.apple.com/app/id1',
    'https://example.com/',
  ])
    assert.throws(() => ipadRelease(settings, url))
})

async function setup(t, release = android) {
  let now = 1000
  const updates = createUpdates(release, ipad, () => now)
  const folder = mkdtempSync(join(tmpdir(), 'tablet-update-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const pairings = createPairings(folder)
  const guest = createServer().listen(0, '127.0.0.1')
  await once(guest, 'listening')
  const relay = createHandler({ guestPort: guest.address().port, lan: false, updates, pairings })
  guest.on('request', relay)
  const mac = createServer(relay).listen(0, '127.0.0.1')
  await once(mac, 'listening')
  t.after(() => {
    guest.close()
    mac.close()
  })
  const api =
    (server) =>
    (path, key, method = 'GET', data) =>
      fetch('http://127.0.0.1:' + server.address().port + path, {
        method,
        headers: {
          ...(data && { 'Content-Type': 'application/json' }),
          ...(key && { Authorization: 'Bearer ' + key }),
        },
        body: JSON.stringify(data),
      })
  const host = api(mac)
  const client = api(guest)
  const { token, enabled } = await (await host('/api/session')).json()
  assert.equal(enabled, false)
  return {
    host,
    token,
    client,
    tick: (n) => (now += n),
    configure: async (enabled) =>
      (await host('/api/session', token, 'POST', { enabled, autoPaste: false })).json(),
    issue: async () => (await host('/api/updates/link', token, 'POST')).json(),
    issueTablet: async (key) => {
      const response = await client(tabletLink, key, 'POST')
      assert.equal(response.status, 200)
      const link = await response.json()
      assert.deepEqual(link, { path: link.path, lifetime: 600000 })
      assert.match(link.path, /^\/api\/updates\/install\/[\w-]{43}\/TabletControl\.apk$/)
      assert.ok(!link.path.includes(key))
      return link
    },
  }
}

test('설치 QR은 화면 공유 없이 APK만 제공하며 재발급·만료·연결 해제로 폐기된다', async (t) => {
  const { client, host, token, configure, issue, tick } = await setup(t)
  const { path, lifetime } = await issue()
  assert.ok(!path.includes(token))
  const download = await client(path)
  assert.equal(download.status, 200)
  assert.equal(download.headers.get('content-type'), 'application/vnd.android.package-archive')
  assert.equal(download.headers.get('cache-control'), 'no-store')
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes)
  assert.equal((await client(path, '', 'HEAD')).status, 200)
  assert.equal((await host(path)).status, 401)
  assert.equal((await client('/api/status', path.split('/')[4])).status, 401)
  assert.equal((await client('/api/updates/android.apk')).status, 401)
  const next = await issue()
  assert.equal((await client(path)).status, 404)
  tick(lifetime)
  assert.equal((await client(next.path)).status, 404)
  await configure(true)
  const last = await issue()
  await configure(false)
  assert.equal((await client(last.path)).status, 404)
})

test('메인만 연결 키로 내려받을 수 있고 참여자는 설치 QR이나 버전 API를 쓸 수 없다', async (t) => {
  const { client, host, token, configure } = await setup(t)
  const { pairKey } = await configure(true)
  const { key } = await (await host('/api/invitations', token, 'POST', { name: '참여자' })).json()
  for (const path of ['/api/updates', '/api/updates/android.apk']) {
    assert.equal((await client(path)).status, 401)
    assert.equal((await client(path, key)).status, 403)
  }
  assert.deepEqual(await (await client('/api/updates', pairKey)).json(), { android: android.release, ipad })
  assert.deepEqual(
    Buffer.from(await (await client('/api/updates/android.apk', pairKey)).arrayBuffer()),
    bytes,
  )
  assert.equal((await client('/api/updates/link', pairKey, 'POST')).status, 403)
  await configure(false)
  assert.equal((await client('/api/updates/android.apk', pairKey)).status, 401)
})

test('연결 중인 메인 태블릿만 본문 없이 APK 주소를 요청할 수 있다', async (t) => {
  const { client, host, token, configure } = await setup(t)
  const { pairKey } = await configure(true)
  const { key } = await (await host('/api/invitations', token, 'POST', { name: '참여자' })).json()
  assert.equal((await client(tabletLink, '', 'POST')).status, 401)
  assert.equal((await client(tabletLink, token, 'POST')).status, 401)
  assert.equal((await client(tabletLink, key, 'POST')).status, 403)
  assert.equal((await host(tabletLink, token, 'POST')).status, 403)
  assert.equal((await host(tabletLink, pairKey, 'POST')).status, 403)
  assert.equal((await client(tabletLink, pairKey)).status, 404)
  assert.equal((await client(tabletLink, pairKey, 'POST', {})).status, 400)
  await configure(false)
  assert.equal((await client(tabletLink, pairKey, 'POST')).status, 401)
})

test('태블릿 주소는 APK만 제공하고 Mac 설치 QR과 별도로 발급 후 10분에 만료된다', async (t) => {
  const { client, host, configure, issue, issueTablet, tick } = await setup(t)
  const { pairKey } = await configure(true)
  const qr = await issue()
  const { path, lifetime } = await issueTablet(pairKey)
  assert.equal((await client(qr.path)).status, 200)
  const head = await client(path, '', 'HEAD')
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-length'), String(bytes.length))
  assert.equal((await head.arrayBuffer()).byteLength, 0)
  assert.equal((await host(path)).status, 401)
  assert.equal((await client(path, '', 'POST')).status, 401)
  assert.equal((await client('/api/status', path.split('/')[4])).status, 401)
  assert.equal((await client(path.replace('TabletControl.apk', 'other.apk'))).status, 404)
  tick(1)
  const next = await issue()
  assert.equal((await client(qr.path)).status, 404)
  tick(lifetime - 2)
  const apk = await client(path)
  assert.equal(apk.status, 200)
  assert.equal(apk.headers.get('cache-control'), 'no-store')
  assert.equal(apk.headers.get('content-type'), 'application/vnd.android.package-archive')
  assert.deepEqual(Buffer.from(await apk.arrayBuffer()), bytes)
  tick(1)
  assert.equal((await client(path)).status, 404)
  assert.equal((await client(next.path)).status, 200)
})

test('등록한 태블릿의 주소는 기기별로 교체·폐기하고 메인 QR로 발급한 주소 수는 제한한다', async (t) => {
  const { client, configure, issue, issueTablet } = await setup(t)
  const { pairKey } = await configure(true)
  const register = async () => (await (await client('/api/pairing', pairKey, 'POST')).json()).key
  const [first, second] = await Promise.all([register(), register()])
  const qr = await issue()
  const previous = await issueTablet(first)
  const other = await issueTablet(second)
  const current = await issueTablet(first)
  assert.equal((await client(previous.path)).status, 404)
  const oldest = await issueTablet(pairKey)
  const shared = await issueTablet(pairKey)
  assert.equal((await client(oldest.path)).status, 200)
  for (let i = 0; i < 63; i++) await issueTablet(pairKey)
  assert.equal((await client(oldest.path)).status, 404)
  assert.equal((await client(current.path)).status, 200)
  assert.equal((await client('/api/pairing', first, 'DELETE')).status, 200)
  assert.equal((await client(current.path)).status, 404)
  assert.equal((await client(tabletLink, first, 'POST')).status, 401)
  for (const { path } of [other, shared, qr]) assert.equal((await client(path)).status, 200)
  await configure(false)
  await configure(true)
  for (const { path } of [other, shared, qr]) assert.equal((await client(path)).status, 404)
})

test('APK가 없으면 태블릿에도 설치 주소를 발급하지 않는다', async (t) => {
  const { client, configure } = await setup(t, null)
  const { pairKey } = await configure(true)
  assert.equal((await client(tabletLink, pairKey, 'POST')).status, 404)
})
