import assert from 'node:assert/strict'
import test from 'node:test'
import { nextStep, record, selectLayer, travel } from '../src/history.ts'

function initial() {
  return {
    current: {
      doc: { name: '작업', base: {}, layers: ['a', 'b', 'c'].map((id) => ({ id, name: id, opacity: 1 })) },
      device: 'web',
      selection: 'a',
    },
    back: [],
    forward: [],
  }
}
function edit(h, layers, options) {
  return record(h, { ...h.current, doc: { ...h.current.doc, layers } }, options)
}
function paint(h, opacity, options) {
  const { doc, selection } = h.current
  return edit(
    h,
    doc.layers.map((l) => (l.id === selection ? { ...l, opacity } : l)),
    options,
  )
}
function move(h, redo = false) {
  const step = nextStep(h, redo)
  assert.ok(step)
  return travel(h, redo, step)
}
const values = (h) => h.current.doc.layers.map((l) => [l.id, l.opacity])

test('한 레이어에서 70번 넘게 편집해도 다른 레이어의 마지막 변경을 되돌릴 수 있다', () => {
  let h = selectLayer(paint(initial(), 0.5), 'b')
  for (let n = 0; n < 100; n++) h = paint(h, n / 100)
  h = move(selectLayer(h, 'a'))
  assert.deepEqual(values(h), [
    ['a', 1],
    ['b', 0.99],
    ['c', 1],
  ])
  assert.equal(nextStep(h, false), undefined)
  h = selectLayer(h, 'b')
  for (let i = 0; i < 70; i++) h = move(h)
  assert.equal(nextStep(h, false), undefined)
  assert.equal(h.current.doc.layers[1].opacity, 0.29)
  h = move(selectLayer(h, 'a'), true)
  assert.equal(h.current.doc.layers[0].opacity, 0.5)
})

test('순서와 불투명도 편집을 따로 되돌려도 다른 레이어의 위치와 값이 보존된다', () => {
  let h = paint(initial(), 0.4)
  h = paint(h, 0.2, { merge: true })
  const [a, b, c] = h.current.doc.layers
  h = edit(selectLayer(h, 'c'), [a, c, b])
  h = move(selectLayer(h, 'a'))
  assert.deepEqual(values(h), [
    ['a', 1],
    ['c', 1],
    ['b', 1],
  ])
  h = paint(selectLayer(h, 'b'), 0.7)
  h = move(selectLayer(h, 'c'))
  assert.deepEqual(values(h), [
    ['a', 1],
    ['b', 0.7],
    ['c', 1],
  ])
  h = move(selectLayer(h, 'a'), true)
  h = move(selectLayer(h, 'c'), true)
  assert.deepEqual(values(h), [
    ['a', 0.2],
    ['c', 1],
    ['b', 0.7],
  ])
})

test('원격으로 묶여 온 두 레이어 편집과 새 레이어를 분리하고 변경 없는 레이어는 건너뛴다', () => {
  let h = initial()
  h = edit(
    h,
    [
      { id: 'a', opacity: 0.4 },
      { id: 'b', opacity: 0.2 },
      { id: 'c', opacity: 1 },
      { id: 'd', opacity: 0.9 },
    ],
    { remoteEqual: (a, b) => a.opacity === b.opacity },
  )
  h = move(h)
  assert.deepEqual(values(h), [
    ['a', 1],
    ['b', 0.2],
    ['c', 1],
    ['d', 0.9],
  ])
  assert.equal(nextStep(selectLayer(h, 'c'), false), undefined)
  h = move(selectLayer(h, 'd'))
  assert.deepEqual(values(h), [
    ['a', 1],
    ['b', 0.2],
    ['c', 1],
  ])
})

test('다른 레이어를 명시적으로 선택하면 직전 삭제 복원보다 선택한 기록이 우선된다', () => {
  let h = paint(initial(), 0.35)
  h = edit(h, h.current.doc.layers.slice(0, 2))
  const restored = move(h)
  assert.equal(restored.current.doc.layers.length, 3)
  assert.equal(move(restored, true).current.doc.layers.length, 2)
  h = move(selectLayer(h, 'a'))
  assert.deepEqual(values(h), [
    ['a', 1],
    ['b', 1],
  ])
  assert.equal(nextStep(h, false), undefined)
})

test('여러 레이어를 함께 만든 뒤 일부를 수정하면 그 수정부터 취소해야 한다', () => {
  let h = initial()
  h = edit(h, [...h.current.doc.layers, { id: 'cover' }, { id: 'patch' }])
  h = paint(selectLayer(h, 'cover'), 0.5)
  assert.equal(nextStep(selectLayer(h, 'patch'), false), undefined)
  h = move(h)
  h = move(selectLayer(h, 'patch'))
  assert.equal(h.current.doc.layers.length, 3)
  h = move(h, true)
  assert.equal(h.current.doc.layers.length, 5)
  h = move(selectLayer(h, 'cover'), true)
  assert.equal(h.current.doc.layers[3].opacity, 0.5)
})

test('새 캡처에 같은 ID가 있어도 이전 화면의 레이어 이력을 섞지 않는다', () => {
  let h = paint(initial(), 0.2)
  const previous = h.current.doc.base
  h = record(h, { ...initial().current, selection: undefined })
  const captured = h.current.doc.base
  const before = move(h)
  assert.equal(before.current.doc.base, previous)
  assert.equal(move(before, true).current.doc.base, captured)
  h = selectLayer(h, 'a')
  assert.equal(nextStep(h, false), undefined)
  h = move(paint(h, 0.8))
  assert.equal(h.current.doc.layers[0].opacity, 1)
  assert.equal(nextStep(h, false), undefined)
})
