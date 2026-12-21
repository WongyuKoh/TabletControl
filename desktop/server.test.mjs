import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'

const contents = resolve('release/TabletControl.app/Contents')
const local = '127.0.0.1'

test('내장 Node가 앱 밖에서 패키지 설정을 찾지 않도록 번들에 모듈 형식을 담는다', () => {
  const manifest = JSON.parse(readFileSync(resolve(contents, 'Resources/package.json'), 'utf8'))
  assert.equal(manifest.type, 'module')
})

async function availablePorts() {
  const servers = [createServer(), createServer()]
  try {
    await Promise.all(servers.map((server) => once(server.listen(0, local), 'listening')))
    return servers.map((server) => server.address().port)
  } finally {
    for (const server of servers) server.close()
  }
}

test('번들 서버가 관리·태블릿 포트를 분리하고 앱 파이프가 닫히면 종료한다', { timeout: 15000 }, async (t) => {
  const [host, guest] = await availablePorts()
  const child = spawn(
    resolve(contents, 'Helpers/node'),
    ['--import', './watch-parent.mjs', 'server/start.mjs'],
    {
      cwd: resolve(contents, 'Resources'),
      env: { PORT: String(host), TABLET_PORT: String(guest), TABLET_BIND: local, TABLET_DESKTOP: '1' },
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  )
  t.after(() => child.kill())
  const exited = once(child, 'exit')
  const lines = createInterface({ input: child.stdout })
  // WKWebView를 여는 시점과 같은 신호를 기다린다.
  const messages = lines[Symbol.asyncIterator]()
  const first = await messages.next()
  assert.equal(first.value, 'TabletControl Mac  http://localhost:' + host)
  const displays = [
    { id: 1, name: '주 화면', x: 0, y: 0, width: 1440, height: 900, main: true },
    { id: 2, name: '외장', x: 1440, y: 0, width: 1920, height: 1080, main: false },
  ]
  const report = (id, request) => child.stdin.write(JSON.stringify({ id, displays, request }) + '\n')
  report(1)
  const url = (port) => 'http://' + local + ':' + port
  const session = async (port) => (await fetch(url(port) + '/api/session')).json()
  assert.match(await (await fetch(url(host))).text(), /TabletControl/)
  const admin = await session(host)
  assert.equal(admin.role, 'host')
  assert.equal(admin.desktop, true)
  assert.equal(admin.guestPort, guest)
  assert.equal(admin.enabled, false)
  const tablet = await session(guest)
  assert.equal(tablet.role, 'guest')
  assert.equal(tablet.token, undefined)
  const post = (port, path, token, data) =>
    fetch(url(port) + '/api/' + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  const connected = await (
    await post(host, 'session', admin.token, { enabled: true, autoPaste: false })
  ).json()
  assert.equal(connected.screenId, 1)
  assert.equal(connected.output, undefined)
  const moving = post(guest, 'display', connected.pairKey, { id: 2 })
  const prefix = 'TabletControl Move '
  let message = await messages.next()
  if (message.value.startsWith('태블릿 전용 포트 ')) message = await messages.next()
  assert.ok(message.value.startsWith(prefix))
  const move = JSON.parse(message.value.slice(prefix.length))
  assert.equal(move.id, 2)
  report(2, move.request)
  assert.equal((await moving).status, 204)
  const moved = await session(host)
  assert.equal(moved.screenId, 2)
  assert.equal(moved.pairKey, connected.pairKey)
  child.stdin.end()
  await exited
  for (const port of [host, guest]) {
    const probe = createServer().listen(port, local)
    await once(probe, 'listening')
    probe.close()
  }
})
