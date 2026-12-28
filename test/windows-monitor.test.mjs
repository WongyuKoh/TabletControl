import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import os from 'node:os'
import { win32 } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createDisplay } from '../server/display.mjs'
import { listDisplays, openDisplay } from '../server/win-monitor.mjs'

const script = fileURLToPath(new URL('../server/windows/TabletControl.ps1', import.meta.url))
const frame = { x: -1920, y: -120, width: 1920, height: 1080 }
const visibleFrame = { ...frame, height: 1040 }
const screen = { id: 0xff000003, name: '디스플레이 2', main: false, frame, visibleFrame }
const ready = { op: 'open', id: screen.id, frame: visibleFrame }
const open = (onClose) => openDisplay({ id: screen.id, onClose })

function checkCommand(file, args, options, op, extras = []) {
  assert.equal(win32.basename(file), 'powershell.exe')
  assert.equal(options.shell, false)
  assert.ok(options.windowsHide)
  assert.deepEqual(args, [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-STA',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    script,
    '-Mode',
    'monitor',
    '-Op',
    op,
    ...extras,
  ])
}

function mockMonitor(t, { displays = [screen], startup = ready, listError } = {}) {
  t.mock.method(os, 'platform', () => 'win32')
  const exec = t.mock.method(childProcess, 'execFile', (file, args, options, done) => {
    checkCommand(file, args, options, 'list')
    done(null, JSON.stringify(listError ? { op: 'list', error: listError } : { op: 'list', displays }))
  })
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() })
  const chunks = []
  const send = (value) => child.stdout.write(JSON.stringify(value) + '\r\n')
  child.stdin.on('data', (chunk) => chunks.push(chunk))
  child.exit = (code = 0) => {
    child.stdout.end()
    child.emit('close', code)
  }
  child.kill = () => child.exit(1)
  child.stdin.once('end', () => child.exit())
  const spawn = t.mock.method(childProcess, 'spawn', (file, args, options) => {
    checkCommand(file, args, options, 'open', ['-DisplayId', String(screen.id)])
    assert.deepEqual(options.stdio, ['pipe', 'pipe', 'ignore'])
    setImmediate().then(() => send(startup))
    return child
  })
  return { exec, spawn, child, send, received: () => Buffer.concat(chunks.splice(0)) }
}

test('Windows가 아니면 모니터 도우미를 실행하지 않는다', async (t) => {
  t.mock.method(os, 'platform', () => 'darwin')
  const calls = t.mock.method(childProcess, 'execFile', () => assert.fail('execFile'))
  const spawns = t.mock.method(childProcess, 'spawn', () => assert.fail('spawn'))
  await assert.rejects(listDisplays(), { code: 'platform', message: /Windows에서만/ })
  await assert.rejects(open(), { code: 'platform' })
  assert.equal(calls.mock.callCount() + spawns.mock.callCount(), 0)
})

test('목록은 음수 원점과 전체 화면 좌표를 공개하고 없는 화면에 연결하지 않는다', async (t) => {
  const displays = [{ ...screen, visibleFrame, ignored: 'private' }]
  const helper = mockMonitor(t, { displays })
  assert.deepEqual(await listDisplays(), [{ id: screen.id, name: screen.name, main: false, ...frame }])
  for (const id of [0, -1, NaN, '4', 4, 2 ** 32, undefined])
    await assert.rejects(openDisplay({ id }), { code: 'missing' })
  displays.length = 0
  await assert.rejects(open(), { code: 'missing' })
  assert.equal(helper.spawn.mock.callCount(), 0)
})

test('잘못된 화면 목록과 대화형 세션 오류를 구분한다', async (t) => {
  for (const displays of [
    [null],
    [screen, screen],
    [{ ...screen, name: 4 }],
    [{ ...screen, frame: { ...frame, height: 0 } }],
    [{ ...screen, main: 'false' }],
  ]) {
    await t.test('잘못된 목록', async (t) => {
      mockMonitor(t, { displays })
      await assert.rejects(listDisplays(), { code: 'helper' })
    })
  }
  await t.test('잠긴 화면', async (t) => {
    mockMonitor(t, { listError: 'desktop' })
    await assert.rejects(listDisplays(), { code: 'desktop', message: /잠금/ })
    const display = createDisplay({ listDisplays, openDisplay })
    await assert.rejects(display.open(screen.id), { status: 503, message: /잠금 화면/ })
  })
})

test('열린 창의 화면 ID와 작업 영역이 목록과 달라지면 연결하지 않는다', async (t) => {
  for (const startup of [
    { ...ready, id: 3 },
    { ...ready, frame },
    { ...ready, frame: { ...visibleFrame, x: 0 } },
    { op: 'open' },
    { op: 'open', error: 'missing' },
    { op: 'open', error: 'desktop' },
  ]) {
    await t.test(JSON.stringify(startup), async (t) => {
      const helper = mockMonitor(t, { startup })
      const onClose = t.mock.fn()
      await assert.rejects(open(onClose), { code: startup.error ?? 'changed' })
      assert.equal(helper.child.stdin.writableEnded, true)
      assert.equal(onClose.mock.callCount(), 0)
    })
  }
})

test('big-endian 길이·이미지 바이트와 지우기 패킷을 한 번에 하나씩 전송한다', async (t) => {
  const helper = mockMonitor(t)
  const onClose = t.mock.fn()
  const display = await open(onClose)
  for (const input of [
    undefined,
    'image',
    new Uint8Array(4),
    Buffer.alloc(0),
    Buffer.alloc(20 * 1024 * 1024 + 1),
  ])
    await assert.rejects(display.show(input), { code: 'image' })
  const bytes = Buffer.alloc(260, 0x83)
  const first = display.show(bytes)
  const clear = display.clear()
  const last = display.show(Buffer.of(0xff, 0xd8))
  await setImmediate()
  assert.deepEqual(helper.received(), Buffer.concat([Buffer.of(0, 0, 1, 4), bytes]))
  helper.child.stdout.write('{"op":"sh')
  helper.child.stdout.write('ow"}\r\n')
  await first
  assert.deepEqual(helper.received(), Buffer.alloc(4))
  helper.send({ op: 'clear' })
  await clear
  assert.deepEqual(helper.received(), Buffer.of(0, 0, 0, 2, 0xff, 0xd8))
  helper.send({ op: 'show' })
  await last
  await Promise.all([display.close(), display.close()])
  assert.equal(onClose.mock.callCount(), 1)
  await assert.rejects(display.clear(), { code: 'closed' })
})

test('깨진 이미지는 이후 표시나 지우기를 막지 않는다', async (t) => {
  const helper = mockMonitor(t)
  const display = await open()
  const first = assert.rejects(display.show(Buffer.from('bad')), { code: 'image', message: /JPEG 또는 PNG/ })
  const next = display.clear()
  await setImmediate()
  assert.equal(helper.received().readUInt32BE(), 3)
  helper.send({ op: 'show', error: 'image' })
  await first
  assert.deepEqual(helper.received(), Buffer.alloc(4))
  helper.send({ op: 'clear' })
  await next
  await display.close()
})

test('수동 닫기·통신 오류·잘못된 응답에서 대기 작업을 버리고 종료를 한 번만 알린다', async (t) => {
  for (const mode of ['수동 닫기', '프로세스 실패', '통신 오류', '잘못된 응답']) {
    await t.test(mode, async (t) => {
      const helper = mockMonitor(t)
      const onClose = t.mock.fn()
      const display = await open(onClose)
      const firstCode = mode.endsWith('오류') || mode.endsWith('응답') ? 'helper' : 'closed'
      const pending = Promise.all([
        assert.rejects(display.show(Buffer.of(1)), { code: firstCode }),
        assert.rejects(display.clear(), { code: 'closed' }),
      ])
      await setImmediate()
      if (mode === '수동 닫기') helper.child.exit()
      else if (mode === '프로세스 실패') helper.child.exit(1)
      else if (mode === '통신 오류') helper.child.stdin.emit('error', new Error('private EPIPE'))
      else helper.send({ op: 'clear' })
      await pending
      await display.close()
      assert.equal(onClose.mock.callCount(), 1)
      assert.deepEqual(helper.received(), Buffer.of(0, 0, 0, 1, 1))
    })
  }
})
