import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { paste } from '../server/paste.mjs'

const script = fileURLToPath(new URL('../server/mac-paste.js', import.meta.url))
const source = readFileSync(script, 'utf8')
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const auto = { autoPaste: true }

// osascript를 실행하지 않고 같은 스크립트를 가짜 AppKit과 접근성 API로 평가한다.
function fakeMac(t, options = {}) {
  const events = []
  const copies = []
  const front = { bundleIdentifier: options.bundle ?? 'com.t3tools.t3code', processIdentifier: 123 }
  const field = { AXRole: 'AXTextArea', AXEnabled: true, AXFocused: true, AXDescription: 'Message 대화', ...options.field }
  const app = { AXFocusedUIElement: options.noField ? null : field }
  const board = {
    clearContents: 10,
    changeCount: options.changed ? 11 : 10,
    setDataForType(bytes, type) {
      copies.push({ bytes, type })
      return !options.copyFailed
    },
  }
  const $ = Object.assign(key => ({ toString: () => key, dataUsingEncoding: () => key }), {
    NSPasteboard: { generalPasteboard: board },
    NSPasteboardTypePNG: 'public.png',
    CGImageSourceCreateWithData: data => data,
    CGImageSourceGetStatus: () => options.invalid ? -1 : 0,
    CGImageSourceGetCount: () => 1,
    CGImageSourceGetType: () => 'public.png',
    NSWorkspace: { sharedWorkspace: { frontmostApplication: front } },
    AXIsProcessTrusted: () => options.trusted ?? true,
    CGPreflightPostEventAccess: () => options.canPost ?? true,
    AXUIElementCreateApplication: pid => pid === front.processIdentifier ? app : null,
    AXUIElementSetMessagingTimeout() {},
    AXUIElementCopyAttributeValue(element, key, ref) {
      ref[0] = element[key]
      return ref[0] == null ? -1 : 0
    },
    CFEqual: (a, b) => a === b,
    kCGEventFlagMaskCommand: '1048576',
    CGEventCreateKeyboardEvent(_, key, down) {
      if (options.switchApp) $.NSWorkspace.sharedWorkspace.frontmostApplication = { processIdentifier: 456 }
      if (options.switchField) app.AXFocusedUIElement = { ...field }
      return { key, down }
    },
    CGEventSetFlags: (event, flags) => { event.flags = flags },
    CGEventPostToPid: (pid, event) => events.push({ pid, ...event }),
  })
  const ObjC = { import() {}, bindFunction() {}, unwrap: x => x, castRefToObject: x => x }
  const command = t.mock.method(childProcess, 'execFile', (file, args, config, callback) => {
    assert.equal(file, '/usr/bin/osascript')
    assert.deepEqual(args.slice(0, 3), ['-l', 'JavaScript', script])
    assert.ok(!config.shell && config.timeout > 0 && config.timeout <= 10000)
    const stdin = new EventEmitter()
    stdin.end = bytes => {
      let stdout = ''
      $.NSFileHandle = {
        fileHandleWithStandardInput: { readDataToEndOfFile: bytes },
        fileHandleWithStandardOutput: { writeData: s => { stdout += s } },
      }
      const action = runInNewContext(source + '\nrun(args)', { $, ObjC, Ref: () => [], args: args.slice(3) })
      callback(null, stdout + (action ?? ''))
    }
    return { stdin }
  })
  return { events, copies, command }
}

test('기본 설정과 true 이외의 값은 PNG만 복사한다', async t => {
  const { events, copies, command } = fakeMac(t)
  for (const options of [undefined, { autoPaste: 'true' }, { autoPaste: false }]) {
    const { status, message } = await paste(png, options)
    assert.equal(status, 'copied')
    assert.match(message, /⌘V/)
  }
  assert.deepEqual(copies, Array(3).fill({ bytes: png, type: 'public.png' }))
  assert.deepEqual(events, [])
  assert.deepEqual(command.mock.calls[0].arguments[1], ['-l', 'JavaScript', script, 'copy'])
})

test('채팅 입력창이 포커스된 경우 T3 PID에 ⌘V만 보내고 명령을 보냈다고 알린다', async t => {
  const { events, copies } = fakeMac(t)
  const { status, message } = await paste(png, auto)
  assert.equal(status, 'pasted')
  assert.match(message, /명령을 보냈습니다/)
  assert.deepEqual(copies, [{ bytes: png, type: 'public.png' }])
  assert.deepEqual(events, [
    { pid: 123, key: 9, flags: 1048576, down: true },
    { pid: 123, key: 9, flags: 1048576, down: false },
  ])
})

for (const [name, options, expected] of [
  ['앞에 있는 다른 앱', { bundle: 'com.example.other' }, /포커스/],
  ['손쉬운 사용 권한 없음', { trusted: false }, /권한/],
  ['이벤트 전송 권한 없음', { canPost: false }, /권한/],
  ['접근성 정보 누락', { noField: true }, /포커스/],
  ['포커스되지 않은 입력란', { field: { AXFocused: false } }, /포커스/],
  ['비활성화된 입력란', { field: { AXEnabled: false } }, /포커스/],
  ['암호 입력란', { field: { AXRole: 'AXTextField', AXSubrole: 'AXSecureTextField' } }, /포커스/],
  ['버튼', { field: { AXRole: 'AXButton' } }, /포커스/],
  ['다른 입력란', { field: { AXDescription: 'Search' } }, /포커스/],
  ['입력 직전 앱 전환', { switchApp: true }, /포커스/],
  ['입력 직전 포커스 이동', { switchField: true }, /포커스/],
  ['입력 직전 클립보드 변경', { changed: true }, /클립보드가 바뀌어/],
]) {
  test(`${name} 상태에서는 복사 후 키 입력을 생략한다`, async t => {
    const { events, copies } = fakeMac(t, options)
    const { status, message } = await paste(png, auto)
    assert.equal(status, 'copied')
    assert.match(message, expected)
    assert.equal(copies.length, 1)
    assert.deepEqual(events, [])
  })
}

test('잘못된 PNG는 클립보드를 건드리지 않는다', async t => {
  const { events, copies, command } = fakeMac(t, { invalid: true })
  for (const input of [null, '$(echo test)', Buffer.alloc(12), png.subarray(0, 40)]) {
    await assert.rejects(paste(input, auto), /PNG/)
  }
  assert.equal(command.mock.callCount(), 0)
  await assert.rejects(paste(png, auto), /PNG/)
  assert.deepEqual(copies, [])
  assert.deepEqual(events, [])
})

test('클립보드 쓰기가 실패하면 한국어 오류를 던지고 키를 보내지 않는다', async t => {
  const { events } = fakeMac(t, { copyFailed: true })
  await assert.rejects(paste(png, auto), /복사하지 못했습니다/)
  assert.deepEqual(events, [])
})

test('요청을 직렬화하고 시간 초과 전 복사 여부를 구분한다', async t => {
  const callbacks = []
  t.mock.method(childProcess, 'execFile', (file, args, config, done) => {
    callbacks.push(done)
    const stdin = new EventEmitter()
    stdin.end = () => stdin.emit('error', new Error('EPIPE'))
    return { stdin }
  })
  const first = paste(png, auto)
  const second = paste(png, auto)
  await Promise.resolve()
  assert.equal(callbacks.length, 1)
  callbacks[0](new Error('timeout'), '')
  await assert.rejects(first, /복사하지 못했습니다/)
  assert.equal(callbacks.length, 2)
  callbacks[1](new Error('timeout'), 'copied\n')
  const { status, message } = await second
  assert.equal(status, 'copied')
  assert.match(message, /확인하지 못했습니다/)
})
