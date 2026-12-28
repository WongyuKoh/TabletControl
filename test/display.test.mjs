import { tinyJpeg } from './tiny-jpeg.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createDisplay } from '../server/display.mjs'
import { createRelay } from '../server/relay.mjs'

const screens = [
  { id: 1, name: '기본 화면', main: true, x: 0, y: 0, width: 1728, height: 1117 },
  { id: 4, name: '외장 모니터', main: false, x: 1728, y: 0, width: 1920, height: 1080 },
]
const jpg = readFileSync('src/alpine.jpg')
const png = readFileSync('public/icon-192.png')
function devices(t) {
  const opened = []
  const openDisplay = t.mock.fn(async ({ id, onClose }) => {
    const win = {
      id,
      onClose,
      show: t.mock.fn(async () => {}),
      clear: t.mock.fn(async () => {}),
      close: t.mock.fn(async () => onClose()),
    }
    opened.push(win)
    return win
  })
  return { listDisplays: t.mock.fn(async () => screens), openDisplay, opened }
}
const headers = (output, n, source = 'a') => ({
  'x-display-session': output.session,
  'x-display-source': source.repeat(32),
  'x-display-sequence': String(n),
})

test('Mac과 연결한 메인 태블릿에서 모니터를 설정하고 태블릿에서만 화면을 보낸다', async (t) => {
  const displays = devices(t)
  const server = createRelay({ displays, guestPort: 1, lan: false })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port + '/api/'
  function call(path, token, method = 'GET', body, extra = {}) {
    return fetch(base + path, {
      headers: {
        ...extra,
        Authorization: 'Bearer ' + token,
        'Content-Type': Buffer.isBuffer(body) ? 'image/jpeg' : 'application/json',
      },
      method,
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
    })
  }
  const { token } = await (await call('session')).json()
  const config = (enabled) => call('session', token, 'POST', { enabled, autoPaste: false })
  assert.equal((await call('display', token, 'POST', { id: 4 })).status, 409)
  const { pairKey: key } = await (await config(true)).json()
  const invite = await (await call('invitations', token, 'POST', { name: '참여자' })).json()
  for (const [path, method, body] of [
    ['displays', 'GET'],
    ['display', 'POST', { id: 4 }],
    ['display', 'DELETE', { session: 'abc' }],
  ]) {
    assert.equal((await call(path, 'invalid', method, body)).status, 401)
    assert.equal((await call(path, invite.key, method, body)).status, 403)
  }
  assert.equal(displays.listDisplays.mock.callCount(), 0)
  assert.deepEqual(await (await call('displays', token)).json(), screens)
  assert.deepEqual(await (await call('displays', key)).json(), screens)
  assert.equal((await call('display', token, 'POST', { id: '4' })).status, 400)
  assert.equal((await call('display', token, 'POST', { id: 12 })).status, 409)
  const output = await (await call('display', key, 'POST', { id: 4 })).json()
  assert.equal(output.name, screens[1].name)
  assert.ok(output.session)
  const win = displays.opened[0]
  assert.deepEqual((await (await call('session')).json()).output, output)
  assert.deepEqual((await (await call('status', key)).json()).output, output)
  // 권한과 세션 오류는 본문을 읽기 전에 응답한다. 큰 업로드 도중 연결이 닫히면
  // Windows fetch가 HTTP 상태 대신 연결 오류를 반환할 수 있다.
  assert.equal((await call('display-frame', token, 'PUT', tinyJpeg, headers(output, 1))).status, 403)
  assert.equal((await call('display-frame', key, 'PUT', tinyJpeg)).status, 409)
  assert.equal((await call('display-frame', key, 'PUT', Buffer.from('bad'), headers(output, 1))).status, 400)
  assert.equal((await call('display-frame', key, 'PUT', jpg, headers(output, 2))).status, 204)
  assert.deepEqual(win.show.mock.calls[0].arguments[0], jpg)
  assert.equal((await call('frame', key)).status, 204)
  assert.equal((await call('display-frame', key, 'POST', undefined, headers(output, 3))).status, 204)
  assert.equal((await call('frame', token, 'PUT', jpg)).status, 204)
  const original = await call('frame', key)
  assert.equal(win.show.mock.callCount(), 1)
  const unchanged = await call('frame', key, 'GET', undefined, {
    ...headers(output, 4),
    'If-None-Match': original.headers.get('etag'),
  })
  assert.equal(unchanged.status, 304)
  assert.equal(win.show.mock.callCount(), 1)
  await call('frame', key, 'GET', undefined, headers(output, 5))
  assert.equal(win.show.mock.callCount(), 1)
  assert.equal((await call('display-frame', key, 'DELETE', undefined, headers(output, 6))).status, 204)
  assert.equal(win.clear.mock.callCount(), 1)
  const next = await (await call('display', token, 'POST', { id: 1 })).json()
  assert.equal(win.close.mock.callCount(), 1)
  assert.notEqual(output.session, next.session)
  assert.equal((await call('display-frame', key, 'PUT', tinyJpeg, headers(output, 8))).status, 409)
  assert.equal((await call('display', token, 'DELETE', { session: output.session })).status, 409)
  assert.equal((await call('display', key, 'DELETE', { session: next.session })).status, 204)
  assert.equal(displays.opened[1].close.mock.callCount(), 1)
  assert.equal((await (await call('status', key)).json()).output, undefined)
  await call('display', token, 'POST', { id: 1 })
  await config(false)
  assert.equal((await call('displays', key)).status, 401)
  assert.equal(displays.opened[2].close.mock.callCount(), 1)
  assert.equal((await call('display-frame', key, 'PUT', tinyJpeg, headers(output, 10))).status, 401)
})

test('일시 정지 뒤 늦게 온 펜 입력과 다른 탭에서 보낸 이미지는 폐기하고 연결이 끊기면 비운다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const options = devices(t)
  const display = createDisplay({ ...options, idleMs: 100 })
  const info = await display.open(4)
  const win = options.opened[0]
  const send = (n, s) => display.ticket(headers(info, n, s))
  assert.ok(send(1)('update', { bytes: png }))
  assert.equal(send(2, 'b'), undefined)
  const late = send(2)
  assert.ok(send(3)('update'))
  assert.equal(send(4, 'b'), undefined)
  assert.equal(send(4)('keep'), false)
  assert.equal(late('update', { bytes: jpg }), false)
  assert.equal(send(2), undefined)
  await Promise.resolve()
  assert.equal(win.clear.mock.callCount(), 1)
  assert.ok(send(4)('update', { bytes: jpg }))
  await Promise.resolve()
  t.mock.timers.tick(90)
  assert.ok(send(5)('keep'))
  t.mock.timers.tick(92)
  assert.equal(win.clear.mock.callCount(), 1)
  t.mock.timers.tick(9)
  await Promise.resolve()
  assert.equal(win.clear.mock.callCount(), 2)
  assert.equal(send(6)('keep'), false)
  win.onClose()
  assert.equal(display.info, undefined)
})

test('열리는 동안 연결을 해제하면 새 창을 폐기하고 느린 화면에는 최신 그림만 남긴다', async (t) => {
  const options = devices(t)
  const pending = Promise.withResolvers()
  const window = await options.openDisplay({ id: 4, onClose() {} })
  const started = Promise.withResolvers()
  const display = createDisplay({
    ...options,
    openDisplay: async () => {
      started.resolve()
      return pending.promise
    },
  })
  const opening = display.open(4)
  await started.promise
  await display.stop()
  pending.resolve(window)
  await assert.rejects(opening, { status: 409 })
  assert.equal(window.close.mock.callCount(), 1)
  assert.equal(display.info, undefined)
  const active = createDisplay(options)
  const info = await active.open(1)
  const blocked = Promise.withResolvers()
  const win = options.opened.at(-1)
  win.show.mock.mockImplementationOnce(() => blocked.promise)
  for (let i = 1; i <= 8; i++) active.ticket(headers(info, i))('update', { bytes: Buffer.from([i]) })
  assert.equal(win.show.mock.callCount(), 1)
  blocked.resolve()
  await Promise.resolve()
  assert.equal(win.show.mock.callCount(), 2)
  assert.equal(win.show.mock.calls[1].arguments[0][0], 8)
  await active.stop()
})
