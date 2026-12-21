import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { promisify } from 'node:util'
import { createHandler } from '../../../server/relay.mjs'

const dir = await mkdtemp(resolve(tmpdir(), 'tablet-ipad-'))
const binary = resolve(dir, 'connection-tests')
before(async () => {
  await promisify(execFile)('swiftc', [
    '-swift-version', '6', '-parse-as-library',
    resolve(import.meta.dirname, '../TabletControl/Connection.swift'),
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
  await check('web', 'accepted', session, status, ['/', 'none'], ['/same', 'none'])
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
