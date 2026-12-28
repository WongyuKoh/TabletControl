import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { createServer, request } from 'node:http'
import test from 'node:test'
import { createHandler } from '../server/relay.mjs'
import { createWorkspace } from '../server/workspace.mjs'

const base = {
  width: 1,
  height: 1,
  src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
}
const layer = {
  id: 'pen-1',
  name: '펜',
  x: 0,
  y: 0,
  w: 1,
  h: 1,
  originalW: 1,
  originalH: 1,
  angle: 0,
  opacity: 1,
  size: 4,
  color: '#ff535e',
  hidden: false,
  locked: false,
  fill: false,
  pressure: true,
}
const stroke = { ...layer, kind: 'pen', points: [[0, 0, 0.5]] }
const doc = { version: 0, client: 'Mac_1', name: '웹 캡처', device: 'web', live: false, base, layers: [] }
const empty = { version: 0, previewVersion: 0, paired: false, preview: null }
const draft = { version: 1, client: 'tablet-2', preview: stroke }
const poll = (version, previewVersion, paired) =>
  `workspace?version=${version}&previewVersion=${previewVersion}&paired=${Number(paired)}`

async function setup(t) {
  const portal = createServer().listen(0, '127.0.0.1')
  await once(portal, 'listening')
  const handler = createHandler({ guestPort: portal.address().port, lan: false })
  portal.on('request', handler)
  const mac = createServer(handler).listen(0, '127.0.0.1')
  await once(mac, 'listening')
  t.after(() => {
    portal.close()
    mac.close()
  })
  const api =
    (server, key) =>
    (path = 'workspace', body, method = body === undefined ? 'GET' : 'PUT') =>
      fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
        method,
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
  const { token } = await (await api(mac, '')('session')).json()
  const host = api(mac, token)
  const guest = (key) => api(portal, key)
  const configure = async (enabled, autoPaste = false) =>
    (await host('session', { enabled, autoPaste }, 'POST')).json()
  const { pairKey } = await configure(true)
  return { host, tablet: guest(pairKey), guest, configure, pairKey, token, mac, portal }
}

test('메인 태블릿의 첫 조회만 Mac에 연결을 알리고 첫 문서는 Mac만 등록한다', async (t) => {
  const { host, tablet, guest, token, mac, portal } = await setup(t)
  const { key } = await (await host('invitations', { name: '초대자' }, 'POST')).json()
  for (const [caller, status] of [
    [guest(key), 403],
    [guest(token), 401],
    [guest('invalid'), 401],
  ]) {
    assert.equal((await caller()).status, status)
    assert.equal((await caller('workspace', doc)).status, status)
    assert.equal((await caller('workspace-preview', draft)).status, status)
  }
  assert.equal((await tablet('workspace', doc)).status, 403)
  assert.equal((await tablet('workspace-preview', { ...draft, version: 0 })).status, 409)
  assert.deepEqual(await (await host()).json(), empty)

  const started = once(mac, 'request')
  const pending = host(poll(0, 0, false))
  await started
  const paired = { ...empty, paired: true }
  assert.deepEqual(await (await tablet(poll(0, 0, false))).json(), paired)
  assert.deepEqual(await (await pending).json(), paired)
  assert.deepEqual(await (await host()).json(), paired)

  const waiting = once(portal, 'request')
  const first = tablet(poll(0, 0, true))
  await waiting
  const saved = await (await host('workspace', doc)).json()
  assert.deepEqual(await (await first).json(), { ...paired, ...doc, ...saved })
  assert.equal((await guest(key)()).status, 403)
})

test('두 기기가 같은 문서를 편집하고 이미 받은 원본과 변경 없는 문서는 생략한다', async (t) => {
  const { host, tablet } = await setup(t)
  const initial = { ...doc, webControl: 'web-1', pristine: true, sample: false }
  const saved = await (await host('workspace', initial)).json()
  assert.equal(saved.version, 1)
  assert.ok(saved.baseId)
  const state = { ...empty, ...initial, ...saved, paired: true }
  assert.deepEqual(await (await tablet()).json(), state)
  assert.deepEqual(await (await host(poll(1, 0, false))).json(), { ...empty, version: 1, paired: true })

  const edit = {
    ...saved,
    client: 'tablet-2',
    name: '수정',
    device: 'original',
    live: true,
    layers: [stroke],
  }
  const cached = poll(1, 0, true) + '&baseId=' + saved.baseId
  const result = await (await tablet('workspace', edit)).json()
  assert.deepEqual(result, { version: 2, baseId: saved.baseId })
  const changed = { ...empty, paired: true, ...edit, ...result }
  assert.deepEqual(await (await host(cached)).json(), changed)
  assert.deepEqual(await (await host()).json(), { ...changed, base })
  assert.equal((await host('workspace', edit)).status, 409)
  assert.equal((await tablet('workspace', { ...edit, version: 2, baseId: 'old' })).status, 409)
  assert.equal((await tablet('workspace', { ...edit, version: 2, baseId: undefined })).status, 409)

  const next = await (await tablet('workspace', { ...doc, version: 2 })).json()
  assert.equal(next.version, 3)
  assert.notEqual(next.baseId, saved.baseId)
  assert.deepEqual((await (await host(cached)).json()).base, base)
  const writes = await Promise.all([host, tablet].map((send) => send('workspace', { ...edit, ...next })))
  assert.deepEqual(writes.map((r) => r.status).sort(), [200, 409])
  assert.equal((await (await host()).json()).version, 4)
})

test('태블릿의 획 미리보기 대상과 같은 레이어의 추가·실행 취소 결과를 Mac에 전달한다', async (t) => {
  const { host, tablet } = await setup(t)
  const drawing = { ...layer, kind: 'drawing', name: '필기', angle: 30, opacity: 0.5, items: [stroke] }
  const saved = await (await host('workspace', { ...doc, layers: [drawing] })).json()
  assert.deepEqual((await (await tablet()).json()).layers, [drawing])
  const next = { ...stroke, id: 'pen-2', points: [[1, 1, 1]] }
  const preview = { ...next, targetLayerId: drawing.id }
  assert.equal((await tablet('workspace-preview', { ...draft, preview })).status, 204)
  const current = await (await host()).json()
  assert.deepEqual(current.preview, preview)
  assert.deepEqual(current.layers, [drawing])

  const edit = { ...doc, ...saved, base: undefined, client: draft.client }
  const layers = [{ ...drawing, items: [stroke, next] }]
  const added = await (await tablet('workspace', { ...edit, layers })).json()
  const updated = await (await host()).json()
  assert.deepEqual(updated.layers, layers)
  assert.equal(updated.preview, null)
  assert.equal((await tablet('workspace', { ...edit, ...added, layers: [drawing] })).status, 200)
  assert.deepEqual((await (await host()).json()).layers, [drawing])
})

test('채운 타원의 선 스타일과 간격을 태블릿 미리보기부터 드로잉 저장까지 유지한다', async (t) => {
  const { host, tablet } = await setup(t)
  const drawing = { ...layer, kind: 'drawing', name: '필기', items: [stroke] }
  const saved = await (await host('workspace', { ...doc, layers: [drawing] })).json()
  const ellipse = {
    ...layer,
    id: 'ellipse-1',
    kind: 'ellipse',
    name: '타원',
    fill: true,
    lineStyle: 'dotted',
    dashGap: 12,
  }
  const preview = { ...ellipse, targetLayerId: drawing.id }
  assert.equal((await tablet('workspace-preview', { ...draft, preview })).status, 204)
  const invalid = { ...preview, dashGap: 0 }
  assert.equal((await tablet('workspace-preview', { ...draft, preview: invalid })).status, 400)
  assert.deepEqual((await (await host(poll(1, 0, false))).json()).preview, preview)

  const layers = [{ ...drawing, items: [stroke, ellipse] }]
  const edit = { ...doc, ...saved, base: undefined, client: draft.client, layers }
  assert.equal((await tablet('workspace', edit)).status, 200)
  const updated = await (await host()).json()
  assert.deepEqual(updated.layers, layers)
  assert.equal(updated.preview, null)
})

test('Mac의 자 레이어와 태블릿의 새 측정을 미리보기부터 저장까지 분리한다', async (t) => {
  const { host, tablet } = await setup(t)
  const first = {
    ...layer,
    id: 'ruler-1',
    kind: 'ruler',
    name: '자 · 120 px',
    w: 120,
    originalW: 120,
    pressure: false,
    points: [
      [0, 0, 0.5],
      [120, 0, 0.5],
    ],
  }
  const saved = await (await host('workspace', { ...doc, layers: [first] })).json()
  assert.deepEqual((await (await tablet()).json()).layers, [first])

  const preview = {
    ...first,
    id: 'ruler-2',
    name: '자 · 80 px',
    w: 1,
    originalW: 1,
    h: 80,
    originalH: 80,
    points: [
      [0, 80, 0.5],
      [0, 0, 0.5],
    ],
  }
  assert.equal((await tablet('workspace-preview', { ...draft, preview })).status, 204)
  const invalid = { ...preview, targetLayerId: first.id }
  assert.equal((await tablet('workspace-preview', { ...draft, preview: invalid })).status, 400)
  const current = await (await host()).json()
  assert.deepEqual(current.preview, preview)
  assert.deepEqual(current.layers, [first])

  const layers = [first, preview]
  const edit = { ...doc, ...saved, base: undefined, client: draft.client, layers }
  assert.equal((await tablet('workspace', edit)).status, 200)
  const updated = await (await host()).json()
  assert.deepEqual(updated.layers, layers)
  assert.equal(updated.preview, null)
})

test('잘못된 원본·레이어·메타데이터를 거절해도 기존 문서와 미리보기는 유지한다', async (t) => {
  const { host, tablet } = await setup(t)
  await host('workspace', doc)
  assert.equal((await tablet('workspace-preview', draft)).status, 204)
  const before = await (await host()).json()
  for (const invalid of [
    { client: '' },
    { client: 'a/b' },
    { client: 'x'.repeat(97) },
    { client: 1 },
    { version: '1' },
    { name: 'x'.repeat(513) },
    { device: 'watch' },
    { live: 1 },
    { webControl: {} },
    { pristine: null },
    { sample: 'no' },
    { base: { ...base, width: 2 } },
    { base: { ...base, src: 'https://example.org/a.png' } },
    { layers: [stroke, stroke] },
    { layers: [{ ...stroke, points: [] }] },
  ])
    assert.equal((await host('workspace', { ...doc, version: 1, ...invalid })).status, 400)
  for (const invalid of [{ client: 'a b' }, { preview: [stroke] }, { preview: { ...stroke, points: [] } }])
    assert.equal((await tablet('workspace-preview', { ...draft, ...invalid })).status, 400)
  for (const targetLayerId of ['', 'a/b', 'x'.repeat(97), 1, null]) {
    const preview = { ...stroke, targetLayerId }
    assert.equal((await tablet('workspace-preview', { ...draft, preview })).status, 400)
  }
  assert.deepEqual(await (await host()).json(), before)
})

test('미리보기만 바뀌면 문서를 생략하고 저장 후에 도착한 이전 버전의 획은 거절한다', async (t) => {
  const { host, tablet, mac } = await setup(t)
  const saved = await (await host('workspace', doc)).json()
  const started = once(mac, 'request')
  const pending = host(poll(1, 0, false))
  await started
  assert.equal((await tablet('workspace-preview', draft)).status, 204)
  assert.deepEqual(await (await pending).json(), {
    version: 1,
    previewVersion: 1,
    paired: false,
    preview: stroke,
    previewClient: draft.client,
  })
  assert.equal((await tablet('workspace-preview', { ...draft, preview: null })).status, 204)
  assert.deepEqual(await (await host(poll(1, 1, false))).json(), { ...empty, version: 1, previewVersion: 2 })
  const shape = { ...stroke, kind: 'rect', points: undefined }
  assert.equal((await host('workspace-preview', { ...draft, preview: shape })).status, 204)
  assert.equal((await (await tablet()).json()).preview.kind, 'rect')
  assert.equal((await host('workspace', { ...doc, ...saved, base: undefined, layers: [stroke] })).status, 200)
  assert.equal((await tablet('workspace-preview', draft)).status, 409)
  assert.deepEqual(await (await tablet(poll(2, 3, true))).json(), {
    ...empty,
    version: 2,
    previewVersion: 4,
    paired: true,
  })
})

test('마지막 미리보기부터 4초가 지나면 대기 중인 기기에 삭제를 알린다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const workspace = createWorkspace(() => true)
  const res = new EventEmitter()
  const read = (version, previewVersion) =>
    workspace.read(new URLSearchParams({ version, previewVersion, paired: 0 }), true, res)
  workspace.update(doc, true)
  workspace.updatePreview(draft)
  t.mock.timers.tick(3000)
  workspace.updatePreview(draft)
  t.mock.timers.tick(3999)
  assert.deepEqual((await read(1, 1)).preview, stroke)
  const pending = read(1, 2)
  assert.equal(res.listenerCount('close'), 1)
  t.mock.timers.tick(1)
  assert.deepEqual(await pending, { ...empty, version: 1, previewVersion: 3 })
  assert.equal(res.listenerCount('close'), 0)

  workspace.updatePreview(draft)
  workspace.reset()
  t.mock.timers.tick(4000)
  assert.deepEqual(await read(1, 4), empty)
})

test('버전과 연결 상태가 같으면 1초 뒤 204를 보내고 닫힌 응답은 대기에서 제거한다', async (t) => {
  const { mac, host } = await setup(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const started = once(mac, 'request')
  const pending = host(poll(0, 0, false))
  const [, res] = await started
  t.mock.timers.tick(999)
  assert.equal(res.writableEnded, false)
  t.mock.timers.tick(1)
  assert.equal((await pending).status, 204)

  const workspace = createWorkspace(() => true)
  const closed = new EventEmitter()
  const waiting = workspace.read(new URLSearchParams('version=0&previewVersion=0&paired=0'), true, closed)
  assert.equal(closed.listenerCount('close'), 1)
  closed.destroyed = true
  closed.emit('close')
  assert.equal(closed.listenerCount('close'), 0)
  assert.equal(await waiting, undefined)
})

function upload(mac, token, path, length) {
  const req = request({
    hostname: '127.0.0.1',
    port: mac.address().port,
    method: 'PUT',
    path: '/api/' + path,
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      'Content-Length': length,
    },
  })
  const status = once(req, 'response').then(([res]) => {
    res.resume()
    return res.statusCode
  })
  req.flushHeaders()
  return { req, status }
}

test('문서는 64MiB, 미리보기는 8MiB를 초과하면 업로드 전에 거절한다', async (t) => {
  const { mac, token } = await setup(t)
  for (const [path, limit] of [
    ['workspace', 64],
    ['workspace-preview', 8],
  ]) {
    const { req, status } = upload(mac, token, path, limit * 1024 * 1024 + 1)
    req.end()
    assert.equal(await status, 413)
  }
})

test('팀 편집과 설정 변경은 문서를 유지하고 연결 해제는 대기·업로드 중인 요청까지 무효화한다', async (t) => {
  const { host, tablet, configure, pairKey, token, mac, portal } = await setup(t)
  await host('workspace', doc)
  await tablet('workspace-preview', draft)
  const current = await (await tablet()).json()
  const { board } = await (await host('board', { ...doc, name: '팀 편집' }, 'POST')).json()
  assert.equal((await configure(true, true)).pairKey, pairKey)
  assert.deepEqual(await (await host()).json(), current)
  assert.equal((await host('board', { id: board.id }, 'DELETE')).status, 204)
  assert.deepEqual(await (await host()).json(), current)

  const query = poll(1, 1, true)
  const started = [once(mac, 'request'), once(portal, 'request')]
  const pendingHost = host(query)
  const pendingTablet = tablet(query)
  await Promise.all(started)
  const body = JSON.stringify(doc)
  const uploading = once(mac, 'request')
  const late = upload(mac, token, 'workspace', Buffer.byteLength(body))
  await uploading
  await configure(false)
  assert.equal((await pendingHost).status, 409)
  assert.equal((await pendingTablet).status, 401)
  assert.equal((await host('workspace', doc)).status, 409)
  assert.notEqual((await configure(true)).pairKey, pairKey)
  late.req.end(body)
  assert.equal(await late.status, 409)
  assert.equal((await tablet()).status, 401)
  assert.deepEqual(await (await host()).json(), empty)
})
