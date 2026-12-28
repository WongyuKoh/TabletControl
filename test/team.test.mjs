import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createHandler } from '../server/relay.mjs'
import { previewSpec } from '../server/preview.mjs'
import { validateLayers } from '../server/team.mjs'

const base = {
  width: 1,
  height: 1,
  src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
}
const mark = {
  id: 'stroke',
  name: '다음',
  kind: 'pen',
  points: [[0, 0, 0.5]],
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
}
const doc = { device: 'web', name: '웹 캡처', base, layers: [mark] }
const drawing = { ...mark, kind: 'drawing', items: [] }
const eraser = { ...mark, id: 'eraser', kind: 'eraser' }
const area = { ...eraser, id: 'area', rectangular: true, points: undefined, angle: 0.5 }
const ruler = {
  ...mark,
  id: 'ruler-1',
  kind: 'ruler',
  name: '자 · 5 px',
  x: 10,
  y: 20,
  w: 3,
  h: 4,
  originalW: 3,
  originalH: 4,
  hidden: false,
  locked: false,
  fill: false,
  pressure: false,
  points: [
    [0, 4, 0],
    [3, 0, 1],
  ],
}

async function setup(t) {
  const portal = createServer().listen(0, '127.0.0.1')
  await once(portal, 'listening')
  const guestPort = portal.address().port
  const pasteText = t.mock.fn(async () => ({ status: 'copied' }))
  const handler = createHandler({
    guestPort,
    lan: false,
    pasteText,
    controllers: {
      openApp: async () => ({ frame: async () => Buffer.from('frame'), close: async () => {} }),
      chooseApp: async () => ({ id: 'registered', name: '앱' }),
    },
  })
  portal.on('request', handler)
  const mac = createServer(handler).listen(0, '127.0.0.1')
  await once(mac, 'listening')
  t.after(() => {
    portal.close()
    mac.close()
  })
  function api(port) {
    return (token, route, body, method = body ? 'POST' : 'GET') =>
      fetch('http://127.0.0.1:' + port + '/api/' + route, {
        method,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
  }
  const admin = api(mac.address().port)
  const request = api(guestPort)
  const { token } = await (await admin('', 'session')).json()
  const host = (...args) => admin(token, ...args)
  const { pairKey } = await (await host('session', { enabled: true, autoPaste: true })).json()
  const invite = await (await host('invitations', { name: '가영' })).json()
  const other = await (await host('invitations', { name: '지호' })).json()
  return { host, request, pairKey, pasteText, invite, other }
}

test('참여자 초대에는 조작·클립보드·공유 제어 권한과 메인 연결 정보가 없다', async (t) => {
  const { host, request, pairKey, pasteText, invite, other } = await setup(t)
  const { key } = invite
  assert.notEqual(key, pairKey)
  const invitePath = 'invitations?id=' + invite.id
  assert.deepEqual(await (await host(invitePath)).json(), invite)
  for (const token of [pairKey, key, other.key]) assert.equal((await request(token, invitePath)).status, 403)
  const status = await (await request(key, 'status')).json()
  assert.deepEqual(status, { sharing: true, participant: { id: invite.id, name: '가영' } })
  const summary = await (await request(key, 'team')).text()
  for (const secret of [other.key, pairKey, key]) assert.ok(!summary.includes(secret))
  assert.equal((await host('invitations', { name: '가영' })).status, 409)
  assert.equal((await host('invitations', { name: '\n' })).status, 400)
  for (const route of [
    'POST input',
    'POST web-files',
    'POST attach',
    'POST text',
    'POST invitations',
    'DELETE invitations',
    'POST session',
    'GET windows',
    'POST control',
    'POST choose-app',
    'GET paste-targets',
    'POST display',
    'PUT display-frame',
    'PUT frame',
    'DELETE frame',
    'POST preview',
    'POST board',
    'DELETE board',
  ]) {
    const [method, path] = route.split(' ')
    assert.equal((await request(key, path, method === 'GET' ? undefined : {}, method)).status, 403, route)
  }
  assert.equal(pasteText.mock.callCount(), 0)
  assert.equal((await request(pairKey, 'choose-app', {})).status, 403)
  const app = await (await host('choose-app', {})).json()
  const { id } = await (await host('control', { kind: 'mac', appId: app.id })).json()
  assert.ok(id)
  assert.equal((await host('control', { id }, 'PUT')).status, 204)
  const frame = await request(key, 'frame')
  assert.equal(await frame.text(), 'frame')
  assert.ok(!frame.headers.has('x-control-id'))
  assert.equal((await request(pairKey, 'frame')).headers.get('x-control-id'), id)
  assert.equal((await host('control', { id }, 'DELETE')).status, 204)
  const text = '메인 문구\n두 줄'
  assert.equal((await request(pairKey, 'text', { text, autoPaste: true })).status, 200)
  assert.deepEqual(pasteText.mock.calls[0].arguments, [text, { autoPaste: true }])
  for (const invalid of ['   ', '\0', 'x'.repeat(8001), 42])
    assert.equal((await host('text', { text: invalid, autoPaste: true })).status, 400)
  await host('session', { enabled: true, autoPaste: false })
  assert.equal((await host('text', { text, autoPaste: true })).status, 409)
  assert.equal((await host('text', { text, autoPaste: false })).status, 200)
  assert.deepEqual(pasteText.mock.calls[1].arguments, [text, { autoPaste: false }])
})

test('화면별·사용자별 버전과 레이어를 분리하고 재연결·초대 취소를 처리한다', async (t) => {
  const { host, request, pairKey, invite, other } = await setup(t)
  const state = await (await request(pairKey, 'board', doc)).json()
  const board = state.board.id
  assert.deepEqual(await (await request(invite.key, 'board?id=' + board)).json(), base)
  assert.equal((await host('board', doc)).status, 409)
  const data = { board, version: 0, layers: [{ ...mark, kind: 'image', asset: base }] }
  const save = (who, body) => request(who.key, 'layers', body, 'PUT')
  const load = (id) => request(other.key, 'layers?board=' + board + '&owner=' + id)
  assert.equal((await save(invite, { ...data, owner: 'main' })).status, 400)
  assert.equal((await save(invite, data)).status, 200)
  assert.equal((await save(invite, data)).status, 409)
  assert.equal((await save(other, { ...data, layers: [{ ...mark, name: '다른 사람' }] })).status, 200)
  assert.equal((await (await load(invite.id)).json()).layers[0].kind, 'image')
  assert.equal((await (await load(other.id)).json()).layers[0].name, '다른 사람')
  assert.equal((await (await load('main')).json()).layers[0].kind, 'pen')
  await host('invitations', { id: invite.id }, 'DELETE')
  assert.equal((await save(invite, data)).status, 401)
  assert.equal((await request(invite.key, 'status')).status, 401)
  assert.equal((await load(invite.id)).status, 409)
  assert.equal((await host('board', { id: board }, 'DELETE')).status, 204)
  const next = await (await host('board', doc)).json()
  assert.notEqual(next.board.id, board)
  assert.equal((await save(other, data)).status, 409)
  await host('session', { enabled: false, autoPaste: false })
  assert.equal((await request(other.key, 'frame')).status, 401)
  assert.deepEqual(
    (await (await host('team')).json()).people.map((p) => p.id),
    ['main'],
  )
})

test('공동 편집은 드로잉을 한 레이어로 세고 복제된 레이어마다 자식 ID와 순서를 유지한다', async (t) => {
  const { host, request, invite } = await setup(t)
  const { board } = await (await host('board', { ...doc, layers: [drawing] })).json()
  const load = async (owner) => (await host('layers?board=' + board.id + '&owner=' + owner)).json()
  assert.deepEqual((await load('main')).layers[0].items, [])
  const items = [
    mark,
    { ...mark, id: 'label', kind: 'text', text: '메모' },
    { ...mark, id: 'picture', kind: 'image', asset: base },
    eraser,
    area,
  ]
  const layers = [
    { ...drawing, items },
    { ...drawing, id: 'copy', items },
  ]
  const saved = await request(invite.key, 'layers', { board: board.id, version: 0, layers }, 'PUT')
  assert.equal(saved.status, 200)
  const { people } = await (await host('team')).json()
  assert.equal(people.find((person) => person.id === invite.id).count, 2)
  const {
    layers: [original, copy],
  } = await load(invite.id)
  assert.deepEqual(original.items, copy.items)
  const [pen, label, picture, freehand, rectangle] = original.items
  assert.equal(pen.id, original.id)
  assert.deepEqual(pen.points, mark.points)
  assert.equal(label.text, '메모')
  assert.deepEqual(picture.asset, base)
  assert.deepEqual(freehand.points, eraser.points)
  assert.equal(rectangle.kind, 'eraser')
  assert.equal(rectangle.rectangular, true)
  assert.equal(rectangle.angle, area.angle)
  assert.ok(!('points' in rectangle))
  assert.ok(!('points' in original) && !('points' in label))
})

test('공동 편집에서 메인의 직선과 참여자가 드로잉에 추가한 화살표의 선 스타일과 간격을 유지한다', async (t) => {
  const { host, request, invite } = await setup(t)
  const line = { ...ruler, kind: 'line', name: '직선', id: 'line', lineStyle: 'dashed', dashGap: 1 }
  const { board } = await (await host('board', { ...doc, layers: [line] })).json()
  const shared = await (await request(invite.key, 'layers?board=' + board.id + '&owner=main')).json()
  assert.deepEqual(shared.layers, [line])

  const arrow = { ...line, kind: 'arrow', name: '화살표', id: 'arrow', lineStyle: 'dotted', dashGap: 100 }
  const layers = [{ ...drawing, items: [arrow] }]
  const saved = await request(invite.key, 'layers', { board: board.id, version: 0, layers }, 'PUT')
  assert.equal(saved.status, 200)
  const loaded = await (await host('layers?board=' + board.id + '&owner=' + invite.id)).json()
  assert.deepEqual(loaded.layers[0].items, [arrow])
})

test('한 축으로 늘린 레이어에서 회전된 획의 기울기를 유지하고 잘못된 값을 거절한다', () => {
  const [saved] = validateLayers([{ ...drawing, items: [{ ...mark, skewX: -0.25 }] }])
  assert.equal(saved.items[0].skewX, -0.25)
  for (const skewX of [NaN, Infinity, '1', 1e7])
    assert.throws(() => validateLayers([{ ...mark, skewX }]), { status: 400 })
})

test('선 스타일과 간격은 각각 생략할 수 있고 다른 도구에는 저장하지 않는다', () => {
  const rect = { ...mark, kind: 'rect' }
  const [legacy] = validateLayers([rect])
  assert.ok(!('lineStyle' in legacy) && !('dashGap' in legacy))
  for (const fields of [{ lineStyle: 'solid' }, { dashGap: 8 }])
    assert.deepEqual(validateLayers([{ ...rect, ...fields }]), [{ ...legacy, ...fields }])

  for (const item of [mark, { ...mark, kind: 'marker' }, eraser, ruler, drawing]) {
    const [saved] = validateLayers([{ ...item, lineStyle: 'dotted', dashGap: 4 }])
    assert.ok(!('lineStyle' in saved) && !('dashGap' in saved))
  }
})

test('잘못된 선 스타일과 1~100 범위의 정수가 아닌 간격을 거절한다', () => {
  for (const fields of [
    { lineStyle: 'dash' },
    { lineStyle: null },
    { lineStyle: ['solid'] },
    { dashGap: 0 },
    { dashGap: 101 },
    { dashGap: 1.5 },
    { dashGap: '10' },
    { dashGap: null },
  ]) {
    const item = { ...mark, kind: 'rect', fill: true, ...fields }
    assert.throws(() => validateLayers([item]), { status: 400 })
    assert.throws(() => validateLayers([{ ...drawing, items: [item] }]), { status: 400 })
  }
})

test('공동 편집에서 참여자의 측정마다 독립된 자 레이어와 두 끝점을 유지한다', async (t) => {
  const { host, request, invite } = await setup(t)
  const { board } = await (await host('board', doc)).json()
  const layers = [ruler, { ...ruler, id: 'ruler-2', x: 30, hidden: true }]
  const saved = await request(invite.key, 'layers', { board: board.id, version: 0, layers }, 'PUT')
  assert.equal(saved.status, 200)
  const { people } = await (await host('team')).json()
  assert.equal(people.find((person) => person.id === invite.id).count, 2)
  const loaded = await (await host('layers?board=' + board.id + '&owner=' + invite.id)).json()
  assert.deepEqual(loaded.layers, layers)
})

test('자는 서로 다른 두 좌표와 유효한 필압·크기를 갖는 최상위 레이어만 허용한다', () => {
  for (const invalid of [
    { ...drawing, items: [ruler] },
    { ...ruler, targetLayerId: drawing.id },
    { ...ruler, points: undefined },
    { ...ruler, points: mark.points },
    { ...ruler, points: [...ruler.points, ...mark.points] },
    { ...ruler, points: [ruler.points[0], [0, 4, 1]] },
    { ...ruler, points: [ruler.points[0], [3, 0]] },
    { ...ruler, points: [ruler.points[0], [3, 0, 1.1]] },
    { ...ruler, points: [ruler.points[0], [1e6 + 1, 0, 1]] },
    { ...ruler, size: 201 },
  ])
    assert.throws(() => validateLayers([invalid]), { status: 400 })
})

test('공유 캔버스의 잘못된 도형·외부 이미지·이미지 크기를 거절한다', async (t) => {
  const { host, request, invite } = await setup(t)
  const { board } = await (await host('board', doc)).json()
  for (const layers of [
    [mark, mark],
    [drawing, mark],
    [{ ...drawing, opacity: -1 }],
    [{ ...drawing, items: undefined }],
    [{ ...drawing, items: {} }],
    [{ ...drawing, items: [drawing] }],
    [{ ...drawing, items: [mark, mark] }],
    [{ ...drawing, items: [{ ...mark, points: [] }] }],
    [area],
    [{ ...drawing, rectangular: true }],
    [{ ...drawing, items: [{ ...area, kind: 'rect' }] }],
    [{ ...drawing, items: [{ ...area, rectangular: 'true' }] }],
    [{ ...drawing, items: [{ ...eraser, rectangular: null }] }],
    [{ ...drawing, items: [{ ...eraser, rectangular: true }] }],
    [{ ...drawing, items: [{ ...area, points: null }] }],
    [{ ...mark, points: [] }],
    [{ ...mark, kind: '__proto__' }],
    [{ ...mark, opacity: -1 }],
    [{ ...mark, kind: 'image', asset: { ...base, src: 'https://example.org/image' } }],
    [{ ...mark, kind: 'image', asset: { ...base, width: 10000 } }],
    [{ ...mark, kind: 'image', asset: { ...base, width: 2 } }],
  ])
    assert.equal(
      (await request(invite.key, 'layers', { board: board.id, version: 0, layers }, 'PUT')).status,
      400,
    )
})

test('최상위 레이어 1,000개와 드로잉 전체 자식 10,000개를 별도로 제한한다', () => {
  const shapes = Array.from({ length: 5000 }, (_, i) => ({ ...mark, kind: 'rect', id: String(i) }))
  const original = { ...drawing, items: shapes }
  const copy = { ...original, id: 'copy' }
  const layers = [...shapes.slice(0, 998), original, copy]
  assert.equal(validateLayers(layers).length, 1000)
  assert.throws(() => validateLayers([...layers, shapes[998]]), { status: 400 })
  const overflow = { ...copy, items: [...shapes, mark] }
  assert.throws(() => validateLayers([original, overflow]), { status: 400 })
})

test('자와 드로잉을 포함한 모든 레이어의 점 12만 개와 이미지 1,200만 픽셀을 합산한다', () => {
  // 픽셀 합계만 검사하도록 PNG 검증은 대체하고 헤더의 크기를 맞춘다.
  const bytes = Buffer.from(base.src.slice(22), 'base64')
  bytes.writeUInt32BE(2000, 16)
  bytes.writeUInt32BE(2000, 20)
  const asset = { width: 2000, height: 2000, src: 'data:image/png;base64,' + bytes.toString('base64') }
  const image = { ...mark, id: 'image', kind: 'image', asset }
  const pen = { ...mark, points: Array(40000).fill(mark.points[0]) }
  const items = [pen, image]
  const layers = [
    { ...pen, points: pen.points.slice(ruler.points.length) },
    ruler,
    image,
    { ...drawing, id: 'first', items },
    { ...drawing, id: 'second', items },
  ]
  const validate = (list) => validateLayers(list, () => true)
  assert.doesNotThrow(() => validate(layers))
  for (const extra of [mark, { ...image, asset: base }])
    assert.throws(() => validate([...layers, { ...drawing, id: 'extra', items: [extra] }]), { status: 400 })
})

test('직접 조작만 명시한 HTTPS 주소를 허용하고 사용자 정보와 관리 포트를 거절한다', () => {
  const spec = (url) => previewSpec({ url, device: 'web' }, [4173, 4174], true)
  assert.equal(spec('https://example.org/ui').url, 'https://example.org/ui')
  for (const url of [
    'https://user@example.org',
    'http://example.org',
    'https://example.org:4173',
    'file:///tmp/',
  ])
    assert.throws(() => spec(url))
})

test('보기 전용 Mac 창은 메인 키로도 조작할 수 없다', async (t) => {
  const { createControl } = await import('../server/control.mjs')
  const driver = { input: t.mock.fn(), frame: async () => Buffer.from('jpeg') }
  const openMac = t.mock.fn(async () => driver)
  const control = createControl({ openMac })
  t.after(() => control.stop())
  const info = await control.start({ kind: 'mac', windowId: 11, viewOnly: true }, [])
  assert.equal(info.viewOnly, true)
  assert.deepEqual(openMac.mock.calls[0].arguments, [{ windowId: 11, viewOnly: true }])
  assert.equal((await control.frame()).bytes.toString(), 'jpeg')
  await assert.rejects(control.input({ id: info.id, event: { type: 'tap', x: 0, y: 0 } }), { status: 403 })
  assert.equal(driver.input.mock.callCount(), 0)
})
