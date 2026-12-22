import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { androidRelease, createUpdates, ipadRelease, readAndroid } from '../server/updates.mjs'
import { createHandler } from '../server/relay.mjs'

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

async function setup(t) {
  let now = 1000
  const updates = createUpdates(android, ipad, () => now)
  const guest = createServer().listen(0, '127.0.0.1')
  await once(guest, 'listening')
  const relay = createHandler({ guestPort: guest.address().port, lan: false, updates })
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
        headers: { 'Content-Type': 'application/json', ...(key && { Authorization: 'Bearer ' + key }) },
        body: JSON.stringify(data),
      })
  const host = api(mac)
  const { token, enabled } = await (await host('/api/session')).json()
  assert.equal(enabled, false)
  return {
    host,
    token,
    client: api(guest),
    tick: (n) => (now += n),
    configure: async (enabled) =>
      (await host('/api/session', token, 'POST', { enabled, autoPaste: false })).json(),
    issue: async () => (await host('/api/updates/link', token, 'POST')).json(),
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
