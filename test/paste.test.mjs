import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import * as clipboard from '../server/paste.mjs'

// Exercise the mocked AppKit implementation even on Windows runners.
const listPasteTargets = () => clipboard.listPasteTargets({ platform: 'darwin' })
const paste = (png, options) => clipboard.paste(png, { ...options, platform: 'darwin' })
const pasteText = (text, options) => clipboard.pasteText(text, { ...options, platform: 'darwin' })

const script = fileURLToPath(new URL('../server/mac-paste.js', import.meta.url))
const source = readFileSync(script, 'utf8')
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const auto = { autoPaste: true }
const draft = '  한글 첫 줄 👋\r\n\t다음 줄\n"$(echo test)"\n  '
const textCopy = { bytes: Buffer.from(draft, 'utf8'), type: 'public.utf8-plain-text' }
const editor = { id: 'com.example.Editor-beta', name: '그림 편집기' }
const pasteKeys = [
  { pid: 123, key: 9, flags: 1048576, down: true },
  { pid: 123, key: 9, flags: 1048576, down: false },
]

// osascript를 실행하지 않고 같은 스크립트를 가짜 AppKit과 접근성 API로 평가한다.
function fakeMac(t, options = {}) {
  const events = []
  const copies = []
  const front = {
    bundleIdentifier: options.bundle ?? 'com.t3tools.t3code',
    processIdentifier: options.pid ?? 123,
    activationPolicy: options.policy ?? 0,
  }
  const apps = options.apps ?? []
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
    NSPasteboardTypeString: 'public.utf8-plain-text',
    CGImageSourceCreateWithData: data => data,
    CGImageSourceGetStatus: () => options.invalid ? -1 : 0,
    CGImageSourceGetCount: () => 1,
    CGImageSourceGetType: () => 'public.png',
    NSWorkspace: {
      sharedWorkspace: {
        frontmostApplication: front,
        runningApplications: { count: apps.length, objectAtIndex: i => apps[i] },
      },
    },
    AXIsProcessTrusted: t.mock.fn(() => options.trusted ?? true),
    CGPreflightPostEventAccess: () => options.canPost ?? true,
    AXUIElementCreateApplication: pid => pid === front.processIdentifier ? app : null,
    AXUIElementSetMessagingTimeout() {},
    AXUIElementGetPid(element, ref) {
      ref[0] = options.owner ?? front.processIdentifier
      return 0
    },
    AXUIElementCopyAttributeValue(element, key, ref) {
      if (String(key) === options.axFailure) return -25204 // kAXErrorCannotComplete
      ref[0] = element[key]
      return ref[0] == null ? -25205 : 0
    },
    CFEqual: (a, b) => a === b,
    kCGEventFlagMaskCommand: '1048576',
    CGEventCreateKeyboardEvent(_, key, down) {
      if (options.switchApp) $.NSWorkspace.sharedWorkspace.frontmostApplication = { ...front, processIdentifier: 456 }
      if (options.switchBundle) front.bundleIdentifier = 'com.example.new'
      if (options.switchField) app.AXFocusedUIElement = { ...field }
      Object.assign(field, options.updateField)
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
      try {
        const action = runInNewContext(source + '\nrun(args)', { $, ObjC, Ref: () => [], args: args.slice(3) })
        callback(null, stdout + (action ?? ''))
      } catch (error) {
        callback(error, stdout)
      }
    }
    return { stdin }
  })
  return { events, copies, command, trusted: $.AXIsProcessTrusted }
}

test('실행 중인 GUI 앱의 유효한 번들 ID와 이름만 중복 없이 반환한다', async t => {
  const app = { activationPolicy: 0, bundleIdentifier: editor.id, localizedName: editor.name, processIdentifier: 123 }
  const { events, copies, command, trusted } = fakeMac(t, {
    apps: [
      app,
      { ...app, localizedName: '중복' },
      { ...app, bundleIdentifier: 'com.example.agent', activationPolicy: 1 },
      { ...app, bundleIdentifier: 'com.example.daemon', activationPolicy: 2 },
      { ...app, bundleIdentifier: 'com.example.closed', isTerminated: true },
      { ...app, bundleIdentifier: null },
      { ...app, bundleIdentifier: 'com.example.Bad; $(echo test)' },
      { ...app, bundleIdentifier: 'com.example.empty', localizedName: '  ' },
      { ...app, bundleIdentifier: 'com.example.invalid', localizedName: '앱\n이름' },
      { ...app, activationPolicy: '0', bundleIdentifier: 'com.example.notes', localizedName: ' 메모 ' },
    ],
  })
  assert.deepEqual(await listPasteTargets(), [editor, { id: 'com.example.notes', name: '메모' }])
  assert.deepEqual(command.mock.calls[0].arguments[1], ['-l', 'JavaScript', script, 'list'])
  assert.equal(trusted.mock.callCount(), 0)
  assert.deepEqual(events, [])
  assert.deepEqual(copies, [])
})

test('앱 목록이 비어 있어도 기본 앱을 추가하지 않는다', async t => {
  fakeMac(t)
  assert.deepEqual(await listPasteTargets(), [])
})

test('앱 목록 조회 실패나 잘못된 출력에 원본 오류와 앱 정보를 노출하지 않는다', async t => {
  const responses = [[new Error('private path'), '[]'], [null, 'invalid'], [null, '{}']]
  t.mock.method(childProcess, 'execFile', (file, args, config, callback) => {
    const stdin = new EventEmitter()
    stdin.end = () => callback(...responses.shift())
    return { stdin }
  })
  for (let i = 0; i < 3; i++) {
    await assert.rejects(listPasteTargets(), { message: 'Mac에서 실행 중인 앱 목록을 확인하지 못했습니다.' })
  }
})

test('기본 설정과 true 이외의 값은 PNG만 복사한다', async t => {
  const { events, copies, command, trusted } = fakeMac(t)
  for (const options of [undefined, { autoPaste: 'true' }, { autoPaste: false, target: editor }]) {
    const { status, message } = await paste(png, options)
    assert.equal(status, 'copied')
    assert.match(message, /⌘V/)
    assert.doesNotMatch(message, /T3 Code|그림 편집기/)
  }
  assert.equal(trusted.mock.callCount(), 0)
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
  assert.deepEqual(events, pasteKeys)
})

test('텍스트는 기본적으로 UTF-8 표준 입력으로만 전달하고 공백과 줄바꿈까지 그대로 복사한다', async t => {
  const { events, copies, command, trusted } = fakeMac(t, { invalid: true })
  for (const options of [undefined, { autoPaste: 'true' }, { autoPaste: false }]) {
    const { status, message } = await pasteText(draft, options)
    assert.equal(status, 'copied')
    assert.match(message, /텍스트.*⌘V/)
  }
  for (const call of command.mock.calls) {
    assert.deepEqual(call.arguments[1], ['-l', 'JavaScript', script, 'copy-text'])
  }
  assert.equal(trusted.mock.callCount(), 0)
  assert.deepEqual(copies, Array(3).fill(textCopy))
  assert.deepEqual(events, [])
})

test('여러 줄 텍스트는 T3 Code 채팅 입력창에 ⌘V만 보내고 전송하지 않는다', async t => {
  const { events, copies, command } = fakeMac(t, { field: { AXDescription: '메시지 대화' } })
  const { status, message } = await pasteText(draft, auto)
  assert.equal(status, 'pasted')
  assert.match(message, /T3 Code.*명령을 보냈습니다.*텍스트/)
  assert.deepEqual(command.mock.calls[0].arguments[1], ['-l', 'JavaScript', script, 'paste-text'])
  assert.deepEqual(copies, [textCopy])
  assert.deepEqual(events, pasteKeys)
})

test('이미지 붙여넣기 대상 앱을 지정해도 텍스트는 다른 앱에 넣지 않는다', async t => {
  const { events, copies } = fakeMac(t, { bundle: editor.id })
  const { status, message } = await pasteText(draft, { ...auto, target: editor })
  assert.equal(status, 'copied')
  assert.match(message, /T3 Code 채팅 입력창.*⌘V/)
  assert.deepEqual(copies, [textCopy])
  assert.deepEqual(events, [])
})

test('텍스트는 유니코드 8000자까지 허용하고 비어 있거나 잘못된 입력은 복사하지 않는다', async t => {
  const { events, copies, command } = fakeMac(t)
  const limit = '한🙂'.repeat(4000)
  for (const input of [null, 123, png, '', ' \n\t', 'a\0b', '\ud800', limit + '한', '가'.repeat(8001)]) {
    await assert.rejects(pasteText(input, auto), /텍스트/)
  }
  assert.equal(command.mock.callCount(), 0)
  assert.equal((await pasteText(limit)).status, 'copied')
  assert.deepEqual(copies, [{ bytes: Buffer.from(limit), type: textCopy.type }])
  assert.deepEqual(events, [])
})

test('선택한 일반 앱에 채팅 레이블이 없어도 포커스된 입력란의 PID에 ⌘V만 보낸다', async t => {
  const { events, command } = fakeMac(t, {
    bundle: editor.id, policy: '0', field: { AXRole: 'AXTextField', AXDescription: null },
  })
  const target = { ...editor }
  const request = paste(png, { ...auto, target })
  target.id = 'com.example.other'
  const { status, message } = await request
  assert.equal(status, 'pasted')
  assert.match(message, /그림 편집기/)
  assert.deepEqual(events, pasteKeys)
  assert.deepEqual(command.mock.calls[0].arguments[1], ['-l', 'JavaScript', script, 'paste', editor.id])
})

test('잘못된 대상을 지정하면 T3 Code로 대신 붙여넣지 않는다', async t => {
  const { events, command } = fakeMac(t)
  for (const target of [null, {}, { ...editor, id: '--help' }, { ...editor, id: 'x; echo' }, { ...editor, name: '' }]) {
    assert.equal((await paste(png, { ...auto, target })).status, 'copied')
  }
  assert.ok(command.mock.calls.every(call => call.arguments[1].at(-1) === 'copy'))
  assert.deepEqual(events, [])
})

for (const [name, options] of [
  ['다른 앱에 포커스', { bundle: 'com.t3tools.t3code' }],
  ['일반 GUI 앱이 아닌 대상', { policy: 1 }],
  ['유효하지 않은 PID', { pid: 0 }],
  ['입력란 소유 PID 불일치', { owner: 456 }],
  ['권한 없음', { trusted: false }],
  ['읽기 전용', { field: { AXIsEditable: false } }],
  ['불명확한 포커스 상태', { field: { AXFocused: 'false' } }],
  ['암호 입력란', { field: { AXSubrole: 'AXSecureTextField' } }],
  ['보호된 입력란', { field: { AXContainsProtectedContent: true } }],
  ['보호 속성 확인 실패', { axFailure: 'AXContainsProtectedContent' }],
  ['같은 PID에서 앱 변경', { switchBundle: true }],
  ['입력 직전 비활성화', { updateField: { AXEnabled: false } }],
  ['입력 직전 보호 상태로 변경', { updateField: { AXProtectedContent: true } }],
  ['클립보드 변경', { changed: true }],
]) {
  test(`일반 앱에서 ${name} 시 키 입력 없이 대상명과 수동 붙여넣기를 안내한다`, async t => {
    const { events, copies } = fakeMac(t, { bundle: editor.id, ...options })
    const { status, message } = await paste(png, { ...auto, target: editor })
    assert.equal(status, 'copied')
    assert.match(message, /그림 편집기.*⌘V/)
    assert.equal(copies.length, 1)
    assert.deepEqual(events, [])
  })
}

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
  ['입력 직전 채팅 레이블 변경', { updateField: { AXDescription: 'Search' } }, /포커스/],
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

  test(`텍스트도 ${name} 상태에서는 복사 후 키 입력을 생략한다`, async t => {
    const { events, copies } = fakeMac(t, options)
    const { status, message } = await pasteText(draft, auto)
    assert.equal(status, 'copied')
    assert.match(message, expected)
    assert.match(message, /텍스트.*T3 Code 채팅 입력창.*⌘V/)
    assert.deepEqual(copies, [textCopy])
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
  await assert.rejects(pasteText(draft, auto), /텍스트를 복사하지 못했습니다/)
  assert.deepEqual(events, [])
})

test('이미지와 텍스트 요청을 직렬화하고 시간 초과 전 복사 여부를 구분한다', async t => {
  const callbacks = []
  t.mock.method(childProcess, 'execFile', (file, args, config, done) => {
    callbacks.push(done)
    const stdin = new EventEmitter()
    stdin.end = () => stdin.emit('error', new Error('EPIPE'))
    return { stdin }
  })
  const first = paste(png, auto)
  const second = pasteText(draft, auto)
  const third = paste(png, auto)
  await Promise.resolve()
  assert.equal(callbacks.length, 1)
  callbacks[0](new Error('timeout'), '')
  await assert.rejects(first, /복사하지 못했습니다/)
  assert.equal(callbacks.length, 2)
  callbacks[1](new Error('timeout'), 'copied\n')
  const { status, message } = await second
  assert.equal(status, 'copied')
  assert.match(message, /텍스트.*확인하지 못했습니다/)
  assert.equal(callbacks.length, 3)
  callbacks[2](new Error('timeout'), 'copied\n')
  const image = await third
  assert.equal(image.status, 'copied')
  assert.match(image.message, /이미지.*확인하지 못했습니다/)
})
