import assert from 'node:assert/strict'
import { once } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { appWindow } from '../server/app-window.mjs'
import { createRelay } from '../server/relay.mjs'

const displays = [
  { id: 1, name: '모니터', main: true, x: 0, y: 0, width: 1728, height: 1117 },
  { id: 4, name: '모니터', main: false, x: -1920, y: 0, width: 1920, height: 1080 },
]

function desktop(t) {
  const input = new PassThrough()
  const output = new PassThrough()
  const window = appWindow(input, output)
  t.after(() => input.end())
  const report = (id, request, error) => input.write(JSON.stringify({ id, request, error, displays }) + '\n')
  report(1)
  function command() {
    const line = output.read().toString()
    assert.match(line, /^TabletControl Move /)
    return JSON.parse(line.slice('TabletControl Move '.length))
  }
  return { output, report, command, window }
}

test('창을 옮기면 실제 화면을 확인하고, 수동 이동이나 화면 변경도 반영한다', async (t) => {
  const { command, report, window } = desktop(t)
  assert.deepEqual(window.screen, { id: 1, name: '모니터 · 1' })
  const moving = window.move(4)
  const { request, id } = command()
  assert.equal(id, 4)
  await assert.rejects(window.move(4), /옮기는 중/)
  report(1, 'previous', 'missing')
  report(4, request)
  await moving
  assert.deepEqual(window.screen, { id: 4, name: '모니터 · 4' })
  report(1)
  assert.equal(window.screen.id, 1)
  for (const [error, message] of [
    ['fullscreen', /전체 화면/],
    ['missing', /찾을 수 없습니다/],
    [undefined, /확인하지 못했습니다/],
  ]) {
    const failed = window.move(4)
    report(1, command().request, error)
    await assert.rejects(failed, message)
    assert.equal(window.screen.id, 1)
  }
})

test('태블릿이 기존 앱 창을 옮기고 별도 출력 세션은 만들지 않는다', async (t) => {
  const { output, report, window } = desktop(t)
  const server = createRelay({ displays: { appWindow: window }, guestPort: 1, lan: false })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const moves = []
  output.on('data', (data) => {
    const { id, request } = JSON.parse(data.toString().slice('TabletControl Move '.length))
    moves.push(id)
    report(id, request)
  })
  const base = 'http://127.0.0.1:' + server.address().port + '/api/'
  const call = (path, token, method = 'GET', body, extra = {}) =>
    fetch(base + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': Buffer.isBuffer(body) ? 'image/jpeg' : 'application/json',
        ...extra,
      },
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
    })
  const admin = await (await call('session')).json()
  assert.equal(admin.desktop, true)
  const { token } = admin
  const config = (enabled) => call('session', token, 'POST', { enabled, autoPaste: false })
  const move = (id, key = token) => call('display', key, 'POST', { id })
  assert.equal((await move(4)).status, 204)
  assert.equal((await (await call('session')).json()).output, undefined)
  const { pairKey, screenId, output: monitor } = await (await config(true)).json()
  assert.equal(screenId, 4)
  assert.equal(monitor, undefined)
  const invite = await (await call('invitations', token, 'POST', { name: '참여자' })).json()
  assert.equal((await move(1, invite.key)).status, 403)
  assert.equal((await move(99, pairKey)).status, 409)
  assert.equal((await move(1, pairKey)).status, 204)
  assert.deepEqual(moves, [4, 1])
  assert.equal((await (await call('status', pairKey)).json()).screenId, 1)
  report(4)
  assert.equal((await (await call('session')).json()).screenId, 4)
  await config(false)
  assert.equal((await move(4, pairKey)).status, 401)
  assert.deepEqual(moves, [4, 1])
})
