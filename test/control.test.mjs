import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createRelay } from '../server/relay.mjs'
import { createControl, parseEvent } from '../server/control.mjs'

const tap = { type: 'tap', x: 0.12, y: 0.5 }
const spec = { kind: 'mac', windowId: 13 }
test('마우스 호버와 이탈은 웹에서만 허용하고 호버 좌표를 검증한다', () => {
  const hover = { type: 'hover', x: 0, y: 1 }
  for (const event of [hover, { type: 'leave' }]) {
    assert.deepEqual(parseEvent(event, 'web'), event)
    assert.throws(() => parseEvent(event, 'mac'), { status: 400 })
  }
  for (const invalid of [{ x: -0.1 }, { y: 1.1 }, { x: NaN }, { y: undefined }, { x: '0.5' }]) {
    assert.throws(() => parseEvent({ ...hover, ...invalid }, 'web'), { status: 400 })
  }
})

test('웹 글자 선택은 시작점과 현재 위치를 검증하고 Mac 입력과 구분한다', () => {
  const start = { type: 'selectText', gesture: 1, phase: 'start', x: 0.7, y: 0.2, startX: 0.1, startY: 0.2 }
  assert.deepEqual(parseEvent(start, 'web'), start)
  assert.throws(() => parseEvent(start, 'mac'), { status: 400 })
  for (const invalid of [
    { startX: -1 },
    { startY: undefined },
    { x: 1.1 },
    { phase: 'down' },
    { gesture: 0 },
  ]) {
    assert.throws(() => parseEvent({ ...start, ...invalid }, 'web'), { status: 400 })
  }
})

function mockDriver(t) {
  return {
    frame: t.mock.fn(async () => Buffer.from('jpeg')),
    input: t.mock.fn(async () => {}),
    close: t.mock.fn(async () => {}),
  }
}
test('입력은 좌표, 허용 키, 짧은 단일 행 텍스트로 제한한다', () => {
  for (const event of [
    null,
    {},
    { ...tap, x: -1 },
    { ...tap, y: 1.001 },
    { ...tap, y: NaN },
    { type: 'text', text: 'abc\n' },
    { type: 'text', text: 'x'.repeat(513) },
    { type: 'key', key: 'Cmd+Q' },
    { type: 'scroll', x: 0.4, y: 0.3, dx: 0, dy: 6000 },
    { type: 'drag', x: 0, y: 0, toX: 0, toY: 0, duration: 50000 },
    { type: 'shortcut', key: 'back' },
  ]) {
    assert.throws(() => parseEvent(event, 'mac'), { status: 400 })
  }
  assert.deepEqual(parseEvent({ ...tap, command: 'ignored' }, 'web'), tap)
  assert.deepEqual(parseEvent({ type: 'key', key: 'Enter', modifiers: ['cmd'] }, 'mac'), {
    type: 'key',
    key: 'Enter',
  })
  assert.deepEqual(parseEvent({ type: 'text', text: '한국어' }, 'mac'), { type: 'text', text: '한국어' })
})
test('웹과 Mac에서 뒤로 가기, 앞으로 가기, 새로고침은 종류만 받는다', () => {
  for (const type of ['back', 'forward', 'reload']) {
    const event = { type }
    for (const kind of ['web', 'mac']) {
      assert.deepEqual(parseEvent(event, kind), event)
      assert.throws(() => parseEvent({ ...event, windowId: 17 }, kind), { status: 400 })
    }
    assert.throws(() => parseEvent(event, 'unknown'), { status: 400 })
  }
})
test('Mac 탐색 입력은 현재 조작 중인 창에만 전달하고 보기 전용 창에서는 거절한다', async (t) => {
  const driver = mockDriver(t)
  const control = createControl({ openMac: async () => driver })
  t.after(() => control.stop())
  const { id } = await control.start(spec)
  const events = [{ type: 'back' }, { type: 'forward' }, { type: 'reload' }]
  for (const event of events) await control.input({ id, event })
  control.stop()
  const viewer = await control.start({ ...spec, windowId: 17, viewOnly: true })
  for (const event of events) {
    await assert.rejects(control.input({ id, event }), { status: 409 })
    await assert.rejects(control.input({ id: viewer.id, event }), { status: 403 })
  }
  assert.deepEqual(
    driver.input.mock.calls.map((call) => call.arguments),
    events.map((event) => [event]),
  )
})
test('기기 전환은 웹만 허용하고 편집 단축키와 이동 키는 정해진 이름만 전달한다', () => {
  const close = { type: 'closeTab', tab: 1 }
  assert.deepEqual(parseEvent(close, 'web'), close)
  assert.throws(() => parseEvent(close, 'mac'), { status: 400 })
  assert.throws(() => parseEvent({ ...close, tab: 0 }, 'web'), { status: 400 })
  assert.throws(() => parseEvent({ type: 'files', files: ['/tmp/image.png'] }, 'web'), { status: 400 })
  for (const device of ['web', 'desktop', 'tablet', 'phone']) {
    const event = { type: 'device', device }
    assert.deepEqual(parseEvent({ ...event, url: 'http://localhost:1234' }, 'web'), event)
    assert.throws(() => parseEvent(event, 'mac'), { status: 400 })
  }
  for (const device of ['original', 'unknown', ['web'], undefined])
    assert.throws(() => parseEvent({ type: 'device', device }, 'web'), { status: 400 })
  for (const kind of ['mac', 'web']) {
    for (const key of ['Delete', 'Home', 'End', 'PageUp', 'PageDown'])
      assert.deepEqual(parseEvent({ type: 'key', key }, kind), { type: 'key', key })
    for (const key of ['copy', 'cut', 'paste', 'selectAll', 'undo', 'redo'])
      assert.deepEqual(parseEvent({ type: 'shortcut', key, modifiers: ['cmd'], text: '금지' }, kind), {
        type: 'shortcut',
        key,
      })
    for (const key of ['Cmd+Q', 'Control+C', 'Enter', 'constructor', ['paste']])
      assert.throws(() => parseEvent({ type: 'shortcut', key }, kind), { status: 400 })
  }
})
test('새 탭 링크를 연속으로 두 번 눌러도 두 번째 입력을 새 탭에 보내지 않는다', async (t) => {
  const driver = mockDriver(t)
  const control = createControl({ openWeb: async () => driver })
  t.after(() => control.stop())
  const { id } = await control.start({ kind: 'web', url: 'http://localhost', device: 'tablet' })
  driver.input.mock.mockImplementationOnce(async () => {
    driver.webState = { tab: 1 }
  })
  const first = control.input({ id, tab: 0, event: tap })
  const second = control.input({ id, tab: 0, event: tap })
  await first
  await assert.rejects(second, { status: 409 })
  assert.equal(driver.input.mock.callCount(), 1)
  await control.input({ id, tab: 1, event: tap })
  assert.equal(driver.input.mock.callCount(), 2)
})

test('웹 첨부는 요청 상태만 바뀌어도 전달하며 경로 문자열과 한도를 넘는 파일을 거절한다', async (t) => {
  const driver = mockDriver(t)
  driver.chooseFiles = t.mock.fn(async () => {})
  const server = createRelay({ guestPort: 1, lan: false, controllers: { openWeb: async () => driver } })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const api = 'http://127.0.0.1:' + server.address().port + '/api/'
  const { token } = await (await fetch(api + 'session')).json()
  const send = (route, data, method = 'POST') =>
    fetch(api + route, {
      method,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  const { pairKey } = await (await send('session', { enabled: true, autoPaste: false })).json()
  const { id } = await (
    await send('control', { kind: 'web', url: 'http://localhost', device: 'tablet' })
  ).json()
  await send('control', { id }, 'PUT')
  const headers = { Authorization: 'Bearer ' + pairKey }
  const first = await fetch(api + 'frame', { headers })
  driver.webState = { chooser: { id: 'pick', multiple: true, accept: 'image/*' } }
  const frame = await fetch(api + 'frame', {
    headers: { ...headers, 'If-None-Match': first.headers.get('etag') },
  })
  assert.equal(frame.status, 200)
  assert.deepEqual(JSON.parse(decodeURIComponent(frame.headers.get('x-web-state'))), driver.webState)
  const form = new FormData()
  form.set('id', id)
  form.set('chooser', 'pick')
  const submit = async () => (await fetch(api + 'web-files', { method: 'POST', headers, body: form })).status
  form.set('file', '/tmp/image.png')
  assert.equal(await submit(), 400)
  form.set('file', new Blob(['test']), '../image.png')
  assert.equal(await submit(), 400)
  form.set('file', new Blob([new Uint8Array(20 * 1024 * 1024 + 1)]), 'big.txt')
  assert.equal(await submit(), 413)
  form.delete('file')
  for (let i = 0; i < 21; i++) form.append('file', new Blob(['x']), 'x.txt')
  assert.equal(await submit(), 413)
  form.set('file', new Blob(['한글'], { type: 'text/plain' }), '테스트.txt')
  form.set('id', 'old')
  assert.equal(await submit(), 409)
  assert.equal(driver.chooseFiles.mock.callCount(), 0)
  form.set('id', id)
  assert.equal(await submit(), 204)
  assert.deepEqual(driver.chooseFiles.mock.calls[0].arguments, [
    'pick',
    [{ name: '테스트.txt', mimeType: 'text/plain', buffer: Buffer.from('한글') }],
  ])
  await send('control', { id }, 'DELETE')
  assert.equal(await submit(), 409)
})
test('이전 캡처와 기기 전환을 순서대로 처리하고 같은 JPEG에도 새 기기와 ETag를 보낸다', async (t) => {
  const driver = mockDriver(t)
  const controls = createControl({ openWeb: async () => driver })
  t.after(() => controls.stop())
  const info = await controls.start({ kind: 'web', url: 'http://localhost', device: 'web' })
  const capture = Promise.withResolvers()
  const changing = Promise.withResolvers()
  const changed = Promise.withResolvers()
  driver.frame.mock.mockImplementationOnce(() => capture.promise)
  driver.input.mock.mockImplementationOnce(() => {
    changing.resolve()
    return changed.promise
  })
  const before = controls.frame()
  const switchTo = (device) => controls.input({ id: info.id, event: { type: 'device', device } })
  const change = switchTo('desktop')
  const after = controls.frame()
  await Promise.resolve()
  assert.equal(driver.input.mock.callCount(), 0)
  capture.resolve(Buffer.from('jpeg'))
  const first = await before
  await changing.promise
  assert.equal(controls.info.device, 'web')
  assert.equal(driver.frame.mock.callCount(), 1)
  changed.resolve()
  await change
  const next = await after
  assert.equal(first.info.device, 'web')
  assert.deepEqual(next.info, { ...info, device: 'desktop' })
  assert.deepEqual(controls.info, next.info)
  assert.notEqual(next.etag, first.etag)
  assert.equal((await controls.frame()).etag, next.etag)
  driver.input.mock.mockImplementationOnce(async () => {
    throw Error()
  })
  await assert.rejects(switchTo('phone'), { status: 409 })
  assert.equal(controls.info.device, 'desktop')
  assert.equal((await controls.frame()).etag, next.etag)
  await Promise.all([switchTo('phone'), switchTo('tablet')])
  assert.deepEqual((await controls.frame()).info, { ...info, device: 'tablet' })
})
test('웹 탐색은 진행 중인 원본 캡처가 끝난 뒤 실행하고 다음 캡처에 같은 기기를 유지한다', async (t) => {
  const driver = mockDriver(t)
  const control = createControl({ openWeb: async () => driver })
  t.after(() => control.stop())
  const info = await control.start({ kind: 'web', url: 'http://localhost', device: 'tablet' })
  for (const type of ['back', 'forward', 'reload']) {
    const capture = Promise.withResolvers()
    const navigate = Promise.withResolvers()
    driver.frame.mock.mockImplementationOnce(() => capture.promise)
    driver.input.mock.mockImplementationOnce(() => navigate.promise)
    const before = control.frame()
    const calls = driver.input.mock.callCount()
    const input = control.input({ id: info.id, event: { type } })
    const after = control.frame()
    await Promise.resolve()
    assert.equal(driver.input.mock.callCount(), calls)
    capture.resolve(Buffer.from('before'))
    const previous = await before
    navigate.resolve()
    await input
    const current = await after
    assert.deepEqual(current.info, info)
    assert.equal(current.bytes.toString(), 'jpeg')
    assert.notEqual(previous.etag, current.etag)
  }
})
test('실시간 미리보기가 대기 중이어도 원본을 즉시 고정하고 이전 기기 화면은 버린다', async (t) => {
  const driver = mockDriver(t)
  const preview = Buffer.from('jpeg')
  const original = Buffer.from('89504e470d0a1a0a', 'hex')
  driver.liveFrame = t.mock.fn(async () => preview)
  driver.frame.mock.mockImplementation(async () => original)
  const control = createControl({ openWeb: async () => driver })
  t.after(() => control.stop())
  const { id } = await control.start({ kind: 'web', device: 'web', url: 'http://localhost' })
  const moving = await control.frame(true)
  assert.equal(moving.type, 'image/jpeg')
  assert.equal(driver.frame.mock.callCount(), 0)
  const next = Promise.withResolvers()
  driver.liveFrame.mock.mockImplementationOnce(() => next.promise)
  const waiting = control.frame(true, moving.etag)
  assert.equal(driver.liveFrame.mock.calls[1].arguments[0], preview)
  const [a, b] = await Promise.all([control.frame(), control.frame()])
  assert.equal(driver.frame.mock.callCount(), 1)
  assert.equal(a.type, 'image/png')
  assert.equal(a.etag, b.etag)
  assert.notEqual(a.etag, moving.etag)
  await control.input({ id, event: { type: 'device', device: 'tablet' } })
  next.resolve(preview)
  const updated = await waiting
  assert.equal(updated.info.device, 'tablet')
  assert.equal(updated.bytes, original)
  assert.notEqual(updated.etag, a.etag)
})
test('태블릿은 창을 조회하거나 조작 대상을 바꿀 수 없고, 전환 후 이전 대상의 입력은 거부한다', async (t) => {
  const driver = mockDriver(t)
  const listWindows = t.mock.fn(async () => [{ id: 13, app: '테스트', title: '창' }])
  const server = createRelay({
    guestPort: 1,
    lan: false,
    controllers: { listWindows, openMac: async () => driver },
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const api = 'http://127.0.0.1:' + server.address().port + '/api/'
  const request = (route, token, body, method = body ? 'POST' : 'GET') =>
    fetch(api + route, {
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      method,
      body: JSON.stringify(body),
    })
  const { token } = await (await request('session')).json()
  const config = { enabled: true, autoPaste: false }
  const { pairKey: guest } = await (await request('session', token, config)).json()
  assert.equal((await request('windows', guest)).status, 403)
  assert.equal(listWindows.mock.callCount(), 0)
  assert.equal((await request('windows', token)).status, 200)
  assert.equal((await request('control', guest, spec)).status, 403)
  const { id } = await (await request('control', token, spec)).json()
  assert.ok(id)
  for (const method of ['PUT', 'DELETE'])
    assert.equal((await request('control', guest, { id }, method)).status, 403)
  assert.equal((await request('frame', guest)).status, 204)
  assert.equal((await request('input', guest, { id, event: tap })).status, 409)
  assert.equal((await request('control', token, { id }, 'PUT')).status, 204)
  const r = await request('frame', guest)
  assert.equal(r.headers.get('content-type'), 'image/jpeg')
  assert.equal(r.headers.get('x-control-id'), id)
  assert.equal(r.headers.get('x-control-kind'), 'mac')
  assert.equal(await r.text(), 'jpeg')
  assert.equal((await request('input', guest, { id, event: tap })).status, 204)
  assert.equal((await request('control', token, { id }, 'DELETE')).status, 204)
  assert.equal(driver.close.mock.callCount(), 1)
  const next = await (await request('control', token, spec)).json()
  assert.notEqual(next.id, id)
  assert.equal((await request('input', guest, { id, event: tap })).status, 409)
  assert.equal(driver.input.mock.callCount(), 1)
  await request('session', token, { ...config, enabled: false })
  assert.equal((await request('input', guest, { id: next.id, event: tap })).status, 401)
  assert.equal(driver.close.mock.callCount(), 2)
})
test('조작 준비 중 연결 해제로 늦게 열린 창은 즉시 폐기한다', async (t) => {
  const driver = mockDriver(t)
  const pending = Promise.withResolvers()
  const controls = createControl({ openMac: () => pending.promise })
  const opening = controls.start(spec)
  controls.stop()
  pending.resolve(driver)
  await assert.rejects(opening, { status: 409 })
  assert.equal(driver.close.mock.callCount(), 1)
  assert.equal(controls.info, undefined)
})
test('조작 종료 뒤 늦게 도착한 화면과 대기 중인 입력을 폐기한다', async (t) => {
  const driver = mockDriver(t)
  const pending = Promise.withResolvers()
  const controls = createControl({ openMac: async () => driver })
  const { id } = await controls.start(spec)
  driver.frame.mock.mockImplementation(() => pending.promise)
  driver.input.mock.mockImplementation(() => pending.promise)
  const frame = controls.frame()
  const sending = controls.input({ id, event: tap })
  const queued = controls.input({ id, event: tap })
  await Promise.resolve()
  controls.stop()
  pending.resolve(Buffer.from('jpeg'))
  await sending
  await assert.rejects(queued, { status: 409 })
  await assert.rejects(frame, { status: 409 })
  assert.equal(driver.input.mock.callCount(), 1)
})
test('Mac 관리 화면에서 갱신하지 않으면 조작 세션이 만료된다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const driver = mockDriver(t)
  const controls = createControl({ openMac: async () => driver, leaseMs: 900 })
  const { id } = await controls.start(spec)
  t.mock.timers.tick(800)
  controls.renew(id)
  t.mock.timers.tick(101)
  assert.equal(controls.info.id, id)
  t.mock.timers.tick(900)
  assert.equal(driver.close.mock.callCount(), 1)
  await assert.rejects(controls.input({ id, event: tap }), { status: 409 })
})

test('Mac 탭이 닫혀 시작 응답을 확인하지 못하면 접근을 허용하지 않고 해제한다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const driver = mockDriver(t)
  const controls = createControl({ openMac: async () => driver })
  const { id } = await controls.start(spec, [], true)
  assert.equal(controls.info, undefined)
  assert.equal(controls.pending, true)
  await assert.rejects(controls.input({ id, event: tap }), { status: 409 })
  await assert.rejects(controls.frame(), { status: 409 })
  t.mock.timers.tick(10001)
  assert.equal(controls.pending, false)
  assert.equal(driver.close.mock.callCount(), 1)
  assert.throws(() => controls.renew(id), { status: 409 })
})

test('Mac의 권한 안내는 보존하고 내부 실행 오류는 숨긴다', async () => {
  const permission = 'Mac 시스템 설정에서 화면 기록을 허용하세요.'
  const controllers = createControl({
    listWindows: async () => {
      throw Error(permission)
    },
    openMac: async () => {
      throw Error('/private/path/to/helper')
    },
  })
  await assert.rejects(controllers.windows(), { status: 409, message: permission })
  await assert.rejects(
    controllers.start(spec),
    (error) => error.status === 409 && !error.message.includes('/private'),
  )
})
