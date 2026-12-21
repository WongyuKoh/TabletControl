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
      env: { PORT: String(host), TABLET_PORT: String(guest), TABLET_BIND: local },
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  )
  t.after(() => child.kill())
  const exited = once(child, 'exit')
  const lines = createInterface({ input: child.stdout })
  // WKWebView를 여는 시점과 같은 신호를 기다린다.
  const first = await lines[Symbol.asyncIterator]().next()
  assert.equal(first.value, 'TabletControl Mac  http://localhost:' + host)
  const url = (port) => 'http://' + local + ':' + port
  const session = async (port) => (await fetch(url(port) + '/api/session')).json()
  assert.match(await (await fetch(url(host))).text(), /TabletControl/)
  const admin = await session(host)
  assert.equal(admin.role, 'host')
  assert.equal(admin.guestPort, guest)
  assert.equal(admin.enabled, false)
  const tablet = await session(guest)
  assert.equal(tablet.role, 'guest')
  assert.equal(tablet.token, undefined)
  child.stdin.end()
  await exited
  for (const port of [host, guest]) {
    const probe = createServer().listen(port, local)
    await once(probe, 'listening')
    probe.close()
  }
})
