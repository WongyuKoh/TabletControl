import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { appWindow } from '../server/app-window.mjs'
import { createRelay } from '../server/relay.mjs'

const displays = [
  { id: 1, name: '모니터', main: true, x: 0, y: 0, width: 1728, height: 1117 },
  { id: 4, name: '모니터', main: false, x: -1920, y: 0, width: 1920, height: 1080 },
]
const jpg = readFileSync('src/alpine.jpg')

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

test('앱에서 연결 시 자동으로 표시하고 창을 옮겨도 전송 세션과 최신 이미지를 유지한다', async (t) => {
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
  const { pairKey, output: initial } = await (await config(true)).json()
  assert.equal(initial.id, 4)
  assert.deepEqual(moves, [4])
  const path = 'display-frame?session=' + initial.session
  const read = (tag) => call(path, token, 'GET', undefined, tag ? { 'If-None-Match': tag } : {})
  const send = (sequence, method = 'PUT', key = pairKey) =>
    call('display-frame', key, method, method === 'PUT' ? jpg : undefined, {
      'X-Display-Session': initial.session,
      'X-Display-Source': 'a'.repeat(32),
      'X-Display-Sequence': String(sequence),
    })
  const invite = await (await call('invitations', token, 'POST', { name: '참여자' })).json()
  assert.equal((await call(path, pairKey)).status, 403)
  assert.equal((await call(path, invite.key)).status, 403)
  assert.equal((await call(path, 'wrong')).status, 401)
  assert.equal((await move(1, invite.key)).status, 403)
  assert.equal((await send(1, 'PUT', invite.key)).status, 403)
  assert.equal((await send(1, 'PUT', token)).status, 403)
  assert.equal((await call('display-frame?session=wrong', token)).status, 409)
  const empty = await read()
  assert.equal(empty.status, 204)
  const pending = read(empty.headers.get('etag'))
  assert.equal((await send(1)).status, 204)
  const frame = await pending
  assert.equal(frame.status, 200)
  assert.equal(frame.headers.get('content-type'), 'image/jpeg')
  assert.deepEqual(Buffer.from(await frame.arrayBuffer()), jpg)
  assert.equal((await call('frame', pairKey)).status, 204)
  assert.equal((await move(99, pairKey)).status, 409)
  const moved = await (await move(1, pairKey)).json()
  assert.equal(moved.id, 1)
  assert.equal(moved.session, initial.session)
  assert.deepEqual(moves, [4, 1])
  assert.deepEqual(Buffer.from(await (await read()).arrayBuffer()), jpg)
  assert.equal((await send(2, 'POST')).status, 204)
  const clearing = read(frame.headers.get('etag'))
  assert.equal((await send(3, 'DELETE')).status, 204)
  assert.equal((await clearing).status, 204)
  assert.equal((await send(4)).status, 204)
  const stop = () => call('display', token, 'DELETE', { session: initial.session })
  const waiting = read((await read()).headers.get('etag'))
  assert.equal((await stop()).status, 204)
  assert.equal((await waiting).status, 409)
  assert.equal((await send(5)).status, 409)
  assert.equal((await (await config(true)).json()).output, undefined)
  const restarted = await (await move(1)).json()
  assert.notEqual(restarted.session, initial.session)
  assert.equal((await read()).status, 409)
  assert.equal((await stop()).status, 409)
  await config(false)
  assert.equal((await call('display-frame?session=' + restarted.session, token)).status, 409)
  assert.equal((await move(4, pairKey)).status, 401)
  assert.deepEqual(moves, [4, 1])
})
