type Shortcut = 'copy' | 'paste' | 'cut' | 'selectAll' | 'undo' | 'redo'

export type RemoteKey =
  { type: 'shortcut'; key: Shortcut } | { type: 'text'; text: string } | { type: 'key'; key: string }

const shortcuts = new Map<string, Shortcut>([
  ['a', 'selectAll'],
  ['c', 'copy'],
  ['x', 'cut'],
  ['v', 'paste'],
  ['z', 'undo'],
  ['y', 'redo'],
])
const keys = new Set([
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
])

// 한글 자판의 ㅊ, ㅍ 등은 단축키를 비교할 때만 대응하는 영문 키로 바꾼다.
export function shortcutKey(e: KeyboardEvent): string {
  if (/^\p{Script=Hangul}$/u.test(e.key) && /^Key[A-Z]$/.test(e.code)) return e.code[3].toLowerCase()
  return e.key.toLowerCase()
}

export function remoteKey(e: KeyboardEvent): RemoteKey | undefined {
  const target = e.target as HTMLElement | null
  if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return
  if (e.altKey || e.getModifierState?.('AltGraph') || (e.ctrlKey && e.metaKey)) return

  if (e.ctrlKey || e.metaKey) {
    const letter = shortcutKey(e)
    if (e.shiftKey && letter !== 'z') return
    const key = e.shiftKey ? 'redo' : shortcuts.get(letter)
    return key ? { type: 'shortcut', key } : undefined
  }
  if (!e.shiftKey && keys.has(e.key)) return { type: 'key', key: e.key }
  // 줄바꿈과 제어 문자를 제외한 유니코드 한 글자만 전송한다.
  if (/^[^\p{C}\p{Zl}\p{Zp}]$/u.test(e.key)) return { type: 'text', text: e.key }
}
