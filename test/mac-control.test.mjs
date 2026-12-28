import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import { join, sep } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { listWindows, openMac } from '../server/mac-control.mjs'

const selection = { id: 18, app: '예제 앱', title: '개발 창' }
const open = () => openMac({ windowId: selection.id })
const tap = { type: 'tap', x: 0, y: 1 }
const jpeg = Buffer.from([255, 216, 255, 217])

// 실제 목록·창 조회가 일어나지 않도록 컴파일러와 도우미 실행 경계를 모두 대체한다.
function mockMac(t, { error, openError, spawn, viewOnly = false } = {}) {
  t.mock.method(os, 'platform', () => 'darwin')
  t.mock.method(os, 'release', () => '26.0.0')
  t.mock.method(fs, 'access', async () => {})
  t.mock.method(childProcess, 'execFile', (file, args, options, done) => {
    assert.match(file.split(sep).join('/'), /node_modules\/\.cache\/tablet-control\/mac-control-[a-f0-9]+$/)
    assert.deepEqual(args, ['list'])
    assert.ok(!options.shell && options.timeout > 0)
    done(null, JSON.stringify({ error, windows: [{ ...selection, pid: 74 }] }))
  })
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() })
  const received = []
  const reply = (value) => child.stdout.write(JSON.stringify(value) + '\n')
  child.stdin.on('data', (data) => received.push(JSON.parse(data)))
  child.stdin.once('end', () => {
    child.stdout.end()
    child.emit('close', 0)
  })
  const calls = t.mock.method(childProcess, 'spawn', (file, args) => {
    assert.deepEqual(args, viewOnly ? ['open', '18', '74', '--view-only'] : ['open', '18', '74'])
    if (spawn) return spawn()
    setImmediate(() => reply({ op: 'open', error: openError }))
    return child
  })
  return { child, received, reply, calls }
}

test('Mac 이외의 환경에서는 도우미를 실행하지 않는다', async (t) => {
  t.mock.method(os, 'platform', () => 'linux')
  await assert.rejects(listWindows(), /macOS/)
})

test('단일 창 캡처 설정을 지원하지 않는 macOS에서는 컴파일 전에 안내한다', async (t) => {
  t.mock.method(os, 'platform', () => 'darwin')
  t.mock.method(os, 'release', () => '23.1.0')
  await assert.rejects(listWindows(), /14\.2/)
})

test('목록의 PID는 숨기고 목록에 없는 번호나 잘못된 입력은 전달하지 않는다', async (t) => {
  const { calls, received } = mockMac(t)
  assert.deepEqual(await listWindows(), [selection])
  for (const id of ['18', -1, 0, 19, undefined]) {
    await assert.rejects(openMac({ windowId: id }), /다시 선택/)
  }
  assert.equal(calls.mock.callCount(), 0)
  const mac = await open()
  for (const value of [
    null,
    {},
    { type: 'frame' },
    { ...tap, x: -0.01 },
    { ...tap, y: 1.001 },
    { ...tap, x: null },
    { ...tap, y: NaN },
    { ...tap, x: '0' },
    { ...tap, pid: 1 },
    { ...tap, type: 'scroll', dx: Infinity, dy: 0 },
    { ...tap, type: 'scroll', dx: 0 },
    { ...tap, type: 'drag', toX: 1, toY: 0, duration: -1 },
    { ...tap, type: 'drag', toX: 0, toY: 1.1, duration: 10 },
    { type: 'key', key: 'Command' },
    { type: 'key', key: 'Enter', metaKey: true },
    { type: 'key', key: 'copy' },
    { type: 'shortcut', key: 'Delete' },
    { type: 'shortcut', key: 'Command+Q' },
    { type: 'shortcut', key: ['copy'] },
    { type: 'shortcut', key: 'paste', text: '입력' },
    { type: 'shortcut', key: 'undo', shiftKey: true },
    ...['', '\n', '\t', '\u001b', '\u007f', '\uf700', '\ud800', 'a'.repeat(1025)].map((text) => ({
      type: 'text',
      text,
    })),
  ])
    await assert.rejects(mac.input(value), /허용되지/)
  assert.equal(received.length, 0)
  await mac.close()
})

test('보기 전용 연결은 목록에서 선택한 창의 프레임만 요청하고 입력은 전달하지 않는다', async (t) => {
  const { calls, received, reply } = mockMac(t, { viewOnly: true })
  const [window] = await listWindows()
  await assert.rejects(openMac({ windowId: 19, viewOnly: true }), /다시 선택/)
  await assert.rejects(openMac({ windowId: window.id, viewOnly: 'true' }), /허용되지/)
  assert.equal(calls.mock.callCount(), 0)
  const mac = await openMac({ windowId: window.id, viewOnly: true })
  t.after(() => mac.close())
  const frame = mac.frame()
  reply({ op: 'frame', jpeg: jpeg.toString('base64') })
  assert.deepEqual(await frame, jpeg)
  for (const event of [
    tap,
    { type: 'key', key: 'Enter' },
    { type: 'text', text: '입력' },
    { type: 'shortcut', key: 'paste' },
  ])
    await assert.rejects(mac.input(event), /허용되지/)
  assert.deepEqual(received, [{ op: 'frame' }])
})

test('한 프로세스에서 프레임 중복을 합치고 화면과 입력 응답을 독립적으로 처리한다', async (t) => {
  const { calls, child, received, reply } = mockMac(t)
  await listWindows()
  const mac = await open()
  const first = mac.frame()
  const second = mac.frame()
  const input = mac.input(tap)
  assert.deepEqual(received, [{ op: 'frame' }, { op: 'input', event: tap }])
  reply({ op: 'input', error: 'focus' })
  await assert.rejects(input, /맨 앞으로/)
  for (const event of [
    { ...tap, type: 'double' },
    { ...tap, type: 'secondary' },
    { ...tap, type: 'scroll', dx: -2.3, dy: 100 },
    { ...tap, type: 'drag', toX: 1, toY: 0, duration: 100 },
    { type: 'text', text: '문자열 "한글" 👍' },
    { type: 'key', key: 'ArrowLeft' },
    ...['Delete', 'Home', 'End', 'PageUp', 'PageDown'].map((key) => ({ type: 'key', key })),
    ...['copy', 'paste', 'cut', 'selectAll', 'undo', 'redo'].map((key) => ({ type: 'shortcut', key })),
  ]) {
    const done = mac.input(event)
    assert.deepEqual(received.at(-1), { op: 'input', event })
    reply({ op: 'input' })
    assert.equal(await done, undefined)
  }
  child.stdout.write('{"op":"fra')
  child.stdout.write('me","jpeg":"' + jpeg.toString('base64') + '"}\n')
  assert.deepEqual(await first, jpeg)
  assert.deepEqual(await second, jpeg)
  const pending = mac.frame()
  const closed = mac.close()
  await assert.rejects(pending, /종료/)
  await closed
  await mac.close()
  await assert.rejects(mac.input(tap), /종료/)
  assert.equal(calls.mock.callCount(), 1)
})

test('권한 오류에는 설정 위치를 표시하고 도우미 종료 시 대기 중인 요청을 거절한다', async (t) => {
  await t.test('화면 기록 권한', async (t) => {
    mockMac(t, { error: 'screen' })
    await assert.rejects(listWindows(), /개인정보 보호 및 보안.*녹음/)
  })
  await t.test('손쉬운 사용 권한', async (t) => {
    mockMac(t, { openError: 'access' })
    await listWindows()
    await assert.rejects(open(), /손쉬운 사용/)
  })
  await t.test('비정상 종료', async (t) => {
    const { child } = mockMac(t)
    await listWindows()
    const mac = await open()
    const pending = [mac.frame(), mac.input(tap)]
    child.emit('close', 1)
    for (const promise of pending) await assert.rejects(promise, /다시 연결/)
    await mac.close()
  })
})

// Swift의 실제 좌표·이벤트 생성과 양방향 통신을 검증한다. 이 실행 파일의 진입점은
// MockWindow만 생성하며 창 목록, 캡처, 권한 조회, 이벤트 전송 API를 호출하지 않는다.
const offline = String.raw`
import AppKit
import ApplicationServices
import ScreenCaptureKit

final class MockMenu: MenuElement {
    var pid: pid_t? = 74
    let title: String?
    let role: String?
    let children: [any MenuElement]
    var enabled = true
    var hasShortcut = true
    var succeeds = true
    var presses = 0

    init(_ title: String, role: String = kAXMenuItemRole, children: [MockMenu] = []) {
        self.title = title
        self.role = role
        self.children = children
    }

    static func bar(_ heading: String, _ items: [MockMenu]) -> MockMenu {
        let menu = MockMenu(heading, role: kAXMenuRole, children: items)
        let entry = MockMenu(heading, role: kAXMenuBarItemRole, children: [menu])
        return MockMenu("", role: kAXMenuBarRole, children: [entry])
    }

    func press() -> Bool {
        presses += 1
        return succeeds
    }
}

@MainActor
final class MockWindow: WindowControl {
    let target = Window(id: 18, pid: 74, frame: CGRect(x: -200, y: 10, width: 200, height: 300), layer: 0)
    var id: CGWindowID { target.id }
    var viewOnly = false
    var hasKeyboardFocus = true
    var loseFocusAfterCheck = false
    var menuBar: (any MenuElement)?
    var lastSize: CGSize?
    var events = [CGEvent]()
    var limit = 100
    func current() -> Window { target }
    func frame() async throws -> Data {
        lastSize = target.frame.size
        return Data([255, 216, 255, 217])
    }
    func verify(_ window: Window, at point: CGPoint?) throws {
        guard events.count < limit else { throw Failure.focus }
        guard point != nil || hasKeyboardFocus else { throw Failure.focus }
        if loseFocusAfterCheck { hasKeyboardFocus = false }
        if let point { precondition(target.frame.contains(point)) }
    }
    func deliver(_ event: CGEvent) {
        if event.type != .keyDown && event.type != .keyUp && event.type != .scrollWheel {
            precondition(event.getIntegerValueField(.mouseEventWindowUnderMousePointer) == 18)
            precondition(event.getIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent) == 18)
        }
        events.append(event)
    }

    func run(_ json: String, flags: CGEventFlags = []) async throws {
        events = []
        defer { precondition(events.allSatisfy { $0.flags == flags }) }
        try await input(JSONDecoder().decode(Input.self, from: Data(json.utf8)))
    }

    func checkNavigation() async throws {
        let back = #"{"type":"back"}"#
        let forward = #"{"type":"forward"}"#
        let reload = #"{"type":"reload"}"#
        let item = MockMenu("뒤로")
        menuBar = MockMenu.bar("이동", [item])
        do { try await run(back); fatalError() } catch Failure.changed {}
        _ = try await frame()
        viewOnly = true
        do { try await run(back); fatalError() } catch Failure.input {}
        viewOnly = false
        loseFocusAfterCheck = true
        do { try await run(back); fatalError() } catch Failure.focus {}
        loseFocusAfterCheck = false
        hasKeyboardFocus = true
        item.enabled = false
        do { try await run(back); fatalError() } catch Failure.navigation {}
        precondition(item.presses == 0 && events.isEmpty)
        item.enabled = true
        item.succeeds = false
        do { try await run(back); fatalError() } catch Failure.navigation {}
        precondition(item.presses == 1 && events.isEmpty)

        for (event, heading, title) in [
            (back, "이동", "뒤로"), (back, "History", "Back"),
            (forward, "방문 기록", "앞으로"), (forward, "Go", "Go Forward"),
            (reload, "보기", "페이지 다시 로드"), (reload, "보기", "새로고침"),
            (reload, "View", "Reload This Page"), (reload, "View", "Refresh")
        ] {
            let command = MockMenu(title)
            menuBar = MockMenu.bar(heading, [command])
            try await run(event)
            precondition(command.presses == 1 && events.isEmpty)
        }

        let page = MockMenu("Back")
        page.hasShortcut = false
        let otherApp = MockMenu("Reload Page")
        otherApp.pid = 75
        for (event, heading, items) in [
            (forward, "Message", [MockMenu("Forward")]), (back, "History", [page]),
            (back, "Go", [MockMenu("Back"), MockMenu("Go Back")]),
            (forward, "이동", [MockMenu("모두 앞으로 가져오기")]),
            (reload, "View", [otherApp]),
            (reload, "View", [MockMenu("Reload All Tabs"), MockMenu("Run")]),
            (reload, "보기", [MockMenu("페이지 다시 로드", children: [MockMenu("하위 메뉴")])])
        ] {
            menuBar = MockMenu.bar(heading, items)
            do { try await run(event); fatalError() } catch Failure.navigation {}
            precondition(items.allSatisfy { $0.presses == 0 } && events.isEmpty)
        }
        menuBar = nil
        do { try await run(reload); fatalError() } catch Failure.navigation {}
    }

    func check() async throws {
        let rect = target.frame
        let config = Session.configuration(CGSize(width: 600, height: 1200), pixelScale: 2)
        precondition(config.width == 960 && config.height == 1920)
        precondition(!config.showsCursor && !config.includeChildWindows && config.ignoreShadowsSingleWindow)
        let bitmap = CGContext(data: nil, width: 8, height: 4, bitsPerComponent: 8, bytesPerRow: 0,
                               space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        let encoded = try await Session.jpeg(bitmap.makeImage()!)
        let decoded = NSBitmapImageRep(data: encoded)
        precondition(encoded.starts(with: [255, 216]) && decoded?.pixelsWide == 8 && decoded?.pixelsHigh == 4)

        let other = Window(id: 20, pid: 74, frame: rect, layer: 0)
        let cover = Window(id: 19, pid: 75, frame: rect.insetBy(dx: 10, dy: 10), layer: 0)
        let menu = Window(id: 21, pid: 74, frame: cover.frame, layer: Int(CGWindowLevelForKey(.popUpMenuWindow)))
        let moved = Window(id: 18, pid: 74, frame: rect.offsetBy(dx: 1, dy: 0), layer: 0)
        let reused = Window(id: 18, pid: 75, frame: rect, layer: 0)
        try target.validate(stack: [target, cover], focused: rect, front: 74, hit: 18)
        for (stack, focus, front, hit) in [
            ([], rect, 74, 18), ([reused], rect, 74, 18), ([moved], rect, 74, 18),
            ([target, other], rect, 74, 18), ([cover, target], rect, 74, 18), ([menu, target], rect, 74, 18),
            ([target], cover.frame, 74, 18), ([target], rect, 75, 18), ([target], rect, 74, 19)
        ] {
            do {
                try target.validate(stack: stack, focused: focus, front: pid_t(front), hit: hit)
                fatalError("unverified target")
            } catch is Failure {}
        }

        let viewer = MockWindow()
        viewer.viewOnly = true
        _ = try await viewer.frame()
        do { try await viewer.run(#"{"type":"tap","x":0,"y":0}"#); fatalError() } catch Failure.input {}
        do { try await viewer.run(#"{"type":"key","key":"Enter"}"#); fatalError() } catch Failure.input {}
        do { try await viewer.run(#"{"type":"shortcut","key":"paste"}"#); fatalError() } catch Failure.input {}
        precondition(viewer.events.isEmpty)

        do { try await run(#"{"type":"tap","x":0,"y":0}"#); fatalError() } catch Failure.changed {}
        _ = try await frame()
        hasKeyboardFocus = false
        do { try await run(#"{"type":"shortcut","key":"copy"}"#); fatalError() } catch Failure.focus {}
        precondition(events.isEmpty)
        hasKeyboardFocus = true
        for json in [#"{"type":"shortcut","key":"Command+Q"}"#, #"{"type":"shortcut","key":"Enter"}"#,
                     #"{"type":"key","key":"paste"}"#] {
            do { try await run(json); fatalError() } catch Failure.input {}
            precondition(events.isEmpty)
        }
        try await run(#"{"type":"double","x":1,"y":1}"#)
        precondition(events.map(\.type) == [.leftMouseDown, .leftMouseUp, .leftMouseDown, .leftMouseUp])
        precondition(events.map { $0.getIntegerValueField(.mouseEventClickState) } == [1,1,2,2])
        precondition(events[0].location == CGPoint(x: -1, y: 309))
        try await run(#"{"type":"secondary","x":0,"y":0}"#)
        precondition(events.map(\.type) == [.rightMouseDown, .rightMouseUp])
        try await run(#"{"type":"scroll","x":0.5,"y":0.5,"dx":-12,"dy":64}"#)
        precondition(events[0].location == CGPoint(x: -100, y: 160))
        precondition(events[0].getIntegerValueField(.scrollWheelEventPointDeltaAxis1) == -64)
        precondition(events[0].getIntegerValueField(.scrollWheelEventPointDeltaAxis2) == 12)
        let keyboard: [(String, String, Int64, CGEventFlags)] = [
            ("shortcut", "copy", 8, .maskCommand),
            ("shortcut", "paste", 9, .maskCommand),
            ("shortcut", "cut", 7, .maskCommand),
            ("shortcut", "selectAll", 0, .maskCommand),
            ("shortcut", "undo", 6, .maskCommand),
            ("shortcut", "redo", 6, [.maskCommand, .maskShift]),
            ("key", "ArrowDown", 125, []),
            ("key", "Delete", 117, []),
            ("key", "Home", 115, []),
            ("key", "End", 119, []),
            ("key", "PageUp", 116, []),
            ("key", "PageDown", 121, []),
        ]
        for (type, name, code, flags) in keyboard {
            try await run(#"{"type":"\#(type)","key":"\#(name)"}"#, flags: flags)
            precondition(events.map(\.type) == [.keyDown, .keyUp])
            precondition(events.allSatisfy { $0.getIntegerValueField(.keyboardEventKeycode) == code })
        }
        try await run(#"{"type":"text","text":"1234567890123456789📱한글"}"#)
        precondition(events.count == 4)
        var count = 0
        var units = [UniChar](repeating: 0, count: 20)
        events[2].keyboardGetUnicodeString(maxStringLength: 20, actualStringLength: &count, unicodeString: &units)
        precondition(String(decoding: units.prefix(count), as: UTF16.self) == "📱한글")
        let swipe = #"{"type":"drag","x":0,"y":1,"toX":1,"toY":0,"duration":32}"#
        try await run(swipe)
        precondition(events.map(\.type) == [.leftMouseDown, .leftMouseDragged, .leftMouseDragged, .leftMouseUp])
        precondition(events.last?.location == CGPoint(x: -1, y: 10))
        limit = 2
        do { try await run(swipe); fatalError() } catch Failure.focus {}
        precondition(events.map(\.type) == [.leftMouseDown, .leftMouseDragged])
    }
}

@main @MainActor
struct Offline {
    static func main() async throws {
        try await MockWindow().check()
        try await MockWindow().checkNavigation()
        try Reply(op: "open").write()
        try await MacControl.serve(MockWindow())
    }
}
`

test(
  'Swift 모의 창에서 포커스·가림·좌표·탐색 메뉴와 입력·프레임 동시 처리를 확인한다',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const dir = await fs.mkdtemp(join(os.tmpdir(), 'tablet-control-'))
    t.after(() => fs.rm(dir, { recursive: true, force: true }))
    const harness = join(dir, 'Offline.swift')
    const binary = join(dir, 'offline')
    const source = fileURLToPath(new URL('../server/MacControl.swift', import.meta.url))
    await fs.writeFile(harness, offline)
    await promisify(childProcess.execFile)(
      '/usr/bin/swiftc',
      ['-parse-as-library', '-D', 'OFFLINE_TEST', source, harness, '-o', binary],
      { timeout: 120_000 },
    )
    const spawn = childProcess.spawn
    mockMac(t, { spawn: () => spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'] }) })
    await listWindows()
    const mac = await open()
    t.after(() => mac.close())
    await assert.rejects(mac.input(tap), /갱신/)
    const paste = { type: 'shortcut', key: 'paste' }
    await assert.rejects(mac.input(paste), /갱신/)
    assert.deepEqual(await mac.frame(), jpeg)
    await mac.input(paste)
    const order = []
    const swipe = mac
      .input({ ...tap, type: 'drag', toX: 1, toY: 0, duration: 200 })
      .then(() => order.push('drag'))
    const frame = mac.frame().then(() => order.push('frame'))
    await Promise.all([swipe, frame])
    assert.deepEqual(order, ['frame', 'drag'])
  },
)
