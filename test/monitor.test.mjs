import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import { join, sep } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { listDisplays, openDisplay } from '../server/monitor.mjs'

const frame = { x: -1280, y: 0, width: 1280, height: 900 }
const visibleFrame = { ...frame, y: 32, height: 824 }
const screen = { id: 4, name: 'Sculptor (1)', frame, visibleFrame, main: false }
const ready = { op: 'open', id: screen.id, frame: visibleFrame }
const open = (onClose) => openDisplay({ id: screen.id, onClose })

// 창을 열거나 시스템 설정을 조회하지 않고 도우미의 표준 입출력만 흉내 낸다.
function mockMonitor(t, { displays = [screen], startup = ready, spawn } = {}) {
  t.mock.method(os, 'platform', () => 'darwin')
  t.mock.method(os, 'release', () => '26.0.0')
  t.mock.method(fs, 'access', async () => {})
  t.mock.method(childProcess, 'execFile', (file, args, options, done) => {
    assert.match(file.split(sep).join('/'), /node_modules\/\.cache\/tablet-control\/monitor-[a-f0-9]+$/)
    assert.deepEqual(args, ['list'])
    assert.ok(!options.shell && options.timeout > 0)
    done(null, JSON.stringify({ op: 'list', displays }))
  })
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() })
  const chunks = []
  const reply = (value) => child.stdout.write(JSON.stringify(value) + '\n')
  child.stdin.on('data', (chunk) => chunks.push(chunk))
  child.stdin.once('end', () => {
    child.stdout.end()
    child.emit('close', 0)
  })
  const calls = t.mock.method(childProcess, 'spawn', (file, args, options) => {
    assert.deepEqual(args, ['open', '4'])
    assert.deepEqual(options.stdio, ['pipe', 'pipe', 'ignore'])
    if (spawn) return spawn()
    setImmediate().then(() => reply(startup))
    return child
  })
  return { child, calls, reply, received: () => Buffer.concat(chunks.splice(0)) }
}

test('macOS 이외의 환경에서는 도우미를 실행하지 않는다', async (t) => {
  t.mock.method(os, 'platform', () => 'linux')
  await assert.rejects(listDisplays(), /macOS/)
})

test('목록에는 전체 화면 좌표만 공개하고 같은 이름은 ID로 구별한다', async (t) => {
  const displays = [screen, { ...screen, id: 5, name: 'Sculptor' }, { ...screen, id: 6, name: 'Sculptor' }]
  const { calls } = mockMonitor(t, { displays })
  assert.deepEqual(await listDisplays(), [
    { id: 4, name: 'Sculptor (1)', ...frame, main: false },
    { id: 5, name: 'Sculptor · 5', ...frame, main: false },
    { id: 6, name: 'Sculptor · 6', ...frame, main: false },
  ])
  for (const id of [undefined, '4', -1, 0, 3.5, 0x100000000, 9])
    await assert.rejects(openDisplay({ id }), /다시 선택/)
  displays.length = 0
  await assert.rejects(open(), /다시 선택/)
  assert.equal(calls.mock.callCount(), 0)
})

test('실제 화면 ID와 창 경계가 선택한 화면의 사용 가능 영역과 일치해야 열린다', async (t) => {
  for (const [name, startup] of [
    ['다른 화면', { ...ready, id: 1 }],
    ['메뉴 바와 Dock을 가림', { ...ready, frame }],
    ['위치가 달라짐', { ...ready, frame: { ...visibleFrame, x: 0 } }],
    ['창 위치 누락', { op: 'open', id: 4 }],
    ['화면 분리', { op: 'open', error: 'missing' }],
  ]) {
    await t.test(name, async (t) => {
      const { child } = mockMonitor(t, { startup })
      await assert.rejects(open(), /다시 선택/)
      assert.equal(child.stdin.writableEnded, true)
    })
  }
})

test('프레임을 이진 데이터로 보내고 표시와 지우기를 응답 순서대로 처리한다', async (t) => {
  const { received, reply, child } = mockMonitor(t)
  const closed = t.mock.fn()
  const display = await open(closed)
  for (const input of [undefined, 'image', new Uint8Array(8), Buffer.alloc(0)])
    await assert.rejects(display.show(input), /JPEG/)
  const first = display.show(Buffer.from([255, 10, 0, 2]))
  const clear = display.clear()
  const second = display.show(Buffer.from([21, 0]))
  await setImmediate()
  assert.deepEqual(received(), Buffer.from([0, 0, 0, 4, 255, 10, 0, 2]))
  child.stdout.write('{"op":"sh')
  child.stdout.write('ow"}\n')
  await first
  assert.deepEqual(received(), Buffer.alloc(4))
  reply({ op: 'clear' })
  await clear
  assert.deepEqual(received(), Buffer.from([0, 0, 0, 2, 21, 0]))
  reply({ op: 'show' })
  await second
  await Promise.all([display.close(), display.close()])
  assert.equal(closed.mock.callCount(), 1)
  await assert.rejects(display.clear(), /닫혔/)
})

test('사용자 닫기와 비정상 종료 시 대기한 명령을 거절하고 종료를 한 번만 알린다', async (t) => {
  for (const code of [0, 1]) {
    await t.test('종료 코드 ' + code, async (t) => {
      const { child } = mockMonitor(t)
      const closed = t.mock.fn()
      const display = await open(closed)
      const first = display.show(Buffer.of(1))
      const second = display.clear()
      await setImmediate()
      child.emit('close', code)
      await Promise.all([assert.rejects(first, /닫혔/), assert.rejects(second, /닫혔/)])
      await display.close()
      assert.equal(closed.mock.callCount(), 1)
    })
  }
})

test('표시 중 통신이 끊기거나 응답 순서가 어긋나면 다음 명령을 전송하지 않는다', async (t) => {
  for (const fault of ['통신 오류', '응답 순서 오류']) {
    await t.test(fault, async (t) => {
      const { child, reply, received } = mockMonitor(t)
      const closed = t.mock.fn()
      const display = await open(closed)
      const first = display.show(Buffer.of(1))
      const second = display.clear()
      await setImmediate()
      if (fault === '통신 오류') child.stdin.emit('error', new Error('EPIPE'))
      else reply({ op: 'clear' })
      await Promise.all([assert.rejects(first, /연결/), assert.rejects(second, /닫혔/)])
      await display.close()
      assert.equal(closed.mock.callCount(), 1)
      assert.deepEqual(received(), Buffer.of(0, 0, 0, 1, 1))
    })
  }
})

// 대체 진입점에서는 NSApplication과 표시 창을 생성하지 않는다.
const offline = `
import AppKit
import ImageIO

@main
struct Offline {
    static func main() throws {
        if CommandLine.arguments.last == "samples" {
            let bitmap = CGContext(data: nil, width: 3, height: 2, bitsPerComponent: 8, bytesPerRow: 0,
                                   space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
            for type in ["public.jpeg", "public.png"] {
                let data = NSMutableData()
                let dest = CGImageDestinationCreateWithData(data, type as CFString, 1, nil)!
                CGImageDestinationAddImage(dest, bitmap.makeImage()!, nil)
                precondition(CGImageDestinationFinalize(dest))
                print((data as Data).base64EncodedString())
            }
            return
        }

        let upper = Bounds(CGRect(x: 5, y: 900, width: 500, height: 400), top: 900)
        precondition(upper.x == 5 && upper.y == -400)
        let visible = Bounds(CGRect(x: -1280, y: 44, width: 1280, height: 824), top: 900)
        try Reply(op: "open", id: 4, frame: visible).write()
        DispatchQueue.global().async {
            do {
                try serve { image in
                    if let image { precondition(image.width == 3 && image.height == 2) }
                }
                exit(0)
            } catch { exit(1) }
        }
        dispatchMain()
    }
}
`

test(
  'Swift 모의 창에서 좌표 변환, JPEG·PNG, 손상된 프레임 복구, EOF 종료를 확인한다',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const dir = await fs.mkdtemp(join(os.tmpdir(), 'tablet-monitor-'))
    t.after(() => fs.rm(dir, { recursive: true, force: true }))
    const harness = join(dir, 'Offline.swift')
    const binary = join(dir, 'offline')
    const source = fileURLToPath(new URL('../server/Monitor.swift', import.meta.url))
    await fs.writeFile(harness, offline)
    const exec = promisify(childProcess.execFile)
    await exec(
      '/usr/bin/swiftc',
      ['-parse-as-library', '-D', 'OFFLINE_TEST', source, harness, '-o', binary],
      {
        timeout: 120_000,
      },
    )
    const { stdout } = await exec(binary, ['samples'])
    const [jpeg, png] = stdout
      .trim()
      .split('\n')
      .map((line) => Buffer.from(line, 'base64'))
    const child = childProcess.spawn(binary, [], { stdio: ['pipe', 'pipe', 'inherit'] })
    mockMonitor(t, { spawn: () => child })
    const display = await open()
    t.after(() => display.close())
    await display.show(jpeg)
    await assert.rejects(display.show(Buffer.from('broken')), /JPEG/)
    await display.show(png)
    await display.clear()
    await display.close()
    assert.equal(child.exitCode, 0)
  },
)
