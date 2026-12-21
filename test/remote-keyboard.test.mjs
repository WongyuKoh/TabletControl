import assert from 'node:assert/strict'
import test from 'node:test'
import { remoteKey, shortcutKey } from '../src/remoteKeyboard.ts'

test('Ctrl 또는 Command로 편집 단축키를 한글·영문 자판에서 동일하게 처리한다', () => {
  for (const [letter, hangul, key, shiftKey = false] of [
    ['A', 'ㅁ', 'selectAll'],
    ['C', 'ㅊ', 'copy'],
    ['X', 'ㅌ', 'cut'],
    ['V', 'ㅍ', 'paste'],
    ['Z', 'ㅋ', 'undo'],
    ['Z', 'ㅋ', 'redo', true],
    ['Y', 'ㅛ', 'redo'],
  ]) {
    for (const modifier of ['ctrlKey', 'metaKey']) {
      const event = { [modifier]: true, shiftKey }
      const expected = { type: 'shortcut', key }
      assert.deepEqual(remoteKey({ ...event, key: shiftKey ? letter : letter.toLowerCase() }), expected)
      assert.deepEqual(remoteKey({ ...event, key: hangul, code: 'Key' + letter }), expected)
    }
  }
})

test('단축키 비교에만 영문 키를 사용하고 대소문자와 실제 입력 문자를 보존한다', () => {
  const hangul = { key: 'ㅊ', code: 'KeyC' }
  assert.equal(shortcutKey(hangul), 'c')
  assert.equal(shortcutKey({ key: 'Z', code: 'KeyY' }), 'z')
  assert.deepEqual(remoteKey(hangul), { type: 'text', text: 'ㅊ' })
  for (const key of ['a', '한', ' ', '😀', 'A', '!']) {
    assert.deepEqual(remoteKey({ key, shiftKey: key === 'A' || key === '!' }), { type: 'text', text: key })
  }
})

test('허용한 탐색·편집 키는 보조 키 없이 누를 때만 전달한다', () => {
  for (const key of [
    'Enter',
    'Backspace',
    'Tab',
    'Escape',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Delete',
    'Home',
    'End',
    'PageUp',
    'PageDown',
  ]) {
    assert.deepEqual(remoteKey({ key }), { type: 'key', key })
    assert.equal(remoteKey({ key, shiftKey: true }), undefined)
  }
})

test('편집 요소, IME 조합 중인 입력, 이미 처리된 이벤트는 가로채지 않는다', () => {
  for (const props of [
    { target: { tagName: 'INPUT' } },
    { target: { tagName: 'TEXTAREA' } },
    { target: { tagName: 'SELECT' } },
    { target: { tagName: 'SPAN', isContentEditable: true } },
    { isComposing: true },
    { keyCode: 229 },
    { defaultPrevented: true },
  ]) {
    assert.equal(remoteKey({ ...props, key: 'c', ctrlKey: true }), undefined)
    assert.equal(remoteKey({ ...props, key: '한' }), undefined)
    assert.equal(remoteKey({ ...props, key: 'Enter' }), undefined)
  }
})

test('허용하지 않은 조합, 알 수 없는 키, 제어 문자는 보내지 않는다', () => {
  for (const event of [
    { key: 'v', ctrlKey: true, shiftKey: true },
    { key: 'c', ctrlKey: true, metaKey: true },
    { key: 'x', metaKey: true, altKey: true },
    { key: 's', ctrlKey: true },
    { key: 'ArrowLeft', metaKey: true },
    { key: 'a', altKey: true },
    { key: 'a', getModifierState: (name) => name === 'AltGraph' },
    { key: 'Unidentified', code: 'KeyC', ctrlKey: true },
    { key: 'Process', code: 'KeyV', metaKey: true },
  ]) {
    assert.equal(remoteKey(event), undefined)
  }
  for (const key of ['', 'Dead', 'Shift', 'F1', 'Control', 'Unidentified', '\n', '\u007f']) {
    assert.equal(remoteKey({ key }), undefined)
  }
})
