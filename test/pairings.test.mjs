import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createPairings } from '../server/pairings.mjs'
import { createHandler } from '../server/relay.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'tablet-pairings-'))
  const directory = join(root, 'Pairings')
  const file = join(directory, 'devices.json')
  const tablet = createServer().listen(0, '127.0.0.1')
  const mac = createServer().listen(0, '127.0.0.1')
  await Promise.all([tablet, mac].map((server) => once(server, 'listening')))
  t.after(async () => {
    mac.close()
    tablet.close()
    await rm(root, { recursive: true, force: true })
  })
  function restart() {
    const handler = createHandler({
      lan: false,
      guestPort: tablet.address().port,
      pairings: createPairings(directory),
    })
    for (const server of [tablet, mac]) server.removeAllListeners('request').on('request', handler)
  }
  const api =
    (server) =>
    (path, key, method = 'GET', body) =>
      fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
        method,
        headers: { Authorization: 'Bearer ' + (key ?? ''), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
  const host = api(mac)
  const guest = api(tablet)
  const session = async () => (await host('session')).json()
  const configure = async (enabled) =>
    (await host('session', (await session()).token, 'POST', { enabled, autoPaste: enabled })).json()
  restart()
  return { restart, session, host, guest, configure, directory, file }
}

test('메인 QR에서만 기기 키를 발급하고 Mac을 재시작하면 기기 키만 복구한다', async (t) => {
  const { restart, host, guest, session, configure, directory, file } = await fixture(t)
  assert.equal((await session()).enabled, false)
  const { token, pairKey } = await configure(true)
  const { key: invitation } = await (await host('invitations', token, 'POST', { name: '초대' })).json()
  assert.equal((await guest('status', pairKey).then((r) => r.json())).pairable, true)
  assert.equal((await guest('status', invitation).then((r) => r.json())).pairable, undefined)
  assert.equal((await guest('pairing', invitation, 'POST')).status, 403)
  assert.equal((await guest('pairing', token, 'POST')).status, 401)
  assert.equal((await host('pairing', token, 'POST')).status, 403)
  assert.equal((await host('pairing', pairKey, 'POST')).status, 403)
  const { key, serverId } = await (await guest('pairing', pairKey, 'POST')).json()
  for (const value of [key, serverId]) assert.match(value, /^[\w-]{43}$/)
  assert.notEqual(key, pairKey)
  assert.equal((await guest('pairing', key, 'POST')).status, 403)
  assert.equal((await guest('pairing', pairKey, 'DELETE')).status, 403)
  assert.equal((await guest('session', key, 'POST', { enabled: false, autoPaste: false })).status, 403)
  assert.equal((await host('status', key)).status, 401)
  const stored = await readFile(file, 'utf8')
  for (const secret of [token, pairKey, key, invitation]) assert.ok(!stored.includes(secret))
  if (process.platform !== 'win32') {
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.equal((await stat(directory)).mode & 0o777, 0o700)
  }
  const before = await (await guest('status', key)).json()
  assert.equal(before.autoPaste, true)
  assert.equal(before.remembered, true)
  restart()
  const next = await session()
  assert.equal(next.enabled, true)
  assert.notEqual(next.pairKey, pairKey)
  assert.notEqual(next.token, token)
  assert.deepEqual(await (await guest('pairing')).json(), { serverId })
  for (const old of [pairKey, invitation, serverId]) assert.equal((await guest('status', old)).status, 401)
  const after = await (await guest('status', key)).json()
  assert.equal(after.remembered, true)
  assert.notEqual(after.workspaceId, before.workspaceId)
  for (const route of ['workspace', 'workspace-preview'])
    assert.equal((await guest(route, key, 'PUT', { workspaceId: before.workspaceId })).status, 409)
  assert.equal(after.autoPaste, false)
  assert.equal((await guest('workspace', key)).status, 200)
})

test('기기에서 한 대만 해제하고 Mac에서 모두 해제하면 재시작과 새 QR 발급 뒤에도 복구되지 않는다', async (t) => {
  const { restart, session, guest, configure } = await fixture(t)
  const { pairKey } = await configure(true)
  const register = async () => (await (await guest('pairing', pairKey, 'POST')).json()).key
  const [first, second] = await Promise.all([register(), register()])
  assert.notEqual(first, second)
  assert.equal((await guest('pairing', first, 'DELETE')).status, 200)
  assert.equal((await guest('status', first)).status, 401)
  restart()
  assert.equal((await guest('status', first)).status, 401)
  assert.equal((await guest('status', second)).status, 200)
  await configure(false)
  assert.equal((await guest('status', second)).status, 401)
  restart()
  assert.equal((await session()).enabled, false)
  await configure(true)
  assert.equal((await guest('status', second)).status, 401)
  restart()
  assert.equal((await session()).enabled, false)
})

test('손상된 연결 파일은 무시하고 새로운 메인 QR로 복구한다', async (t) => {
  const { restart, session, guest, configure, file } = await fixture(t)
  const { pairKey } = await configure(true)
  const { key } = await (await guest('pairing', pairKey, 'POST')).json()
  await writeFile(file, '{"serverId":"bad","devices":["bad"]}')
  restart()
  assert.equal((await session()).enabled, false)
  const next = await configure(true)
  assert.equal((await guest('status', key)).status, 401)
  assert.equal((await guest('pairing', next.pairKey, 'POST')).status, 200)
})
