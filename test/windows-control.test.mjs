import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import { win32 } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createControl } from '../server/control.mjs'
import { chooseApp, listWindows, openApp, openMac } from '../server/win-control.mjs'

const script = fileURLToPath(new URL('../server/windows/TabletControl.ps1', import.meta.url))
const appId = 'b84b0744-1a04-4a46-a31c-e43ad450eb08'
const selection = { id: 0xf0000013, title: '작업 창', app: '메모장' }
const owner = { ...selection, pid: 32, started: '134153632870000000' }
const params = ['-WindowId', String(owner.id), '-OwnerPid', '32', '-OwnerStarted', owner.started]
const jpeg = Buffer.of(0xff, 0xd8, 0xff, 0xd9)
const tap = { type: 'tap', x: 1, y: 0 }

function checkCommand(file, args, options, op, extras = []) {
  assert.ok(win32.isAbsolute(file))
  assert.equal(win32.basename(file), 'powershell.exe')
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
    'control',
    '-Op',
    op,
    ...extras,
  ])
  assert.equal(options.windowsHide, true)
  assert.equal(options.shell, false)
}

function mockControl(t, { startup = { op: 'open' }, extras = params, stuck = false } = {}) {
  t.mock.method(os, 'platform', () => 'win32')
  let windows = [owner],
    choose = { op: 'choose', id: appId, name: ' 메모장 ', path: 'C:\\private\\notepad.exe' }
  let execError
  const exec = t.mock.method(childProcess, 'execFile', (file, args, options, done) => {
    const op = args.at(-1)
    checkCommand(file, args, options, op)
    assert.ok(options.timeout > 0 && options.maxBuffer > 0)
    if (execError) done(execError)
    else done(null, JSON.stringify(op === 'list' ? { op, windows } : choose))
  })
  let child, received, reply
  const spawn = t.mock.method(childProcess, 'spawn', (file, args, options) => {
    checkCommand(file, args, options, 'open', extras)
    assert.deepEqual(options.stdio, ['pipe', 'pipe', 'ignore'])
    child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() })
    child.exit = (code = 0) => {
      child.stdout.end()
      child.emit('close', code)
    }
    child.kill = t.mock.fn(() => child.exit(1))
    if (!stuck) child.stdin.once('end', () => child.exit())
    received = []
    child.stdin.on('data', (chunk) => received.push(JSON.parse(chunk)))
    reply = (payload) => child.stdout.write(JSON.stringify(payload) + '\r\n')
    setImmediate().then(() => reply(startup))
    return child
  })
  return {
    exec,
    spawn,
    setWindows: (value) => {
      windows = value
    },
    setChoose: (value) => {
      choose = value
    },
    setExecError: (value) => {
      execError = value
    },
    get child() {
      return child
    },
    get received() {
      return received
    },
    send: (payload) => reply(payload),
  }
}

const open = () => openMac({ windowId: selection.id })

test('Windows가 아니면 창 제어 도우미를 실행하지 않는다', async (t) => {
  t.mock.method(os, 'platform', () => 'darwin')
  const exec = t.mock.method(childProcess, 'execFile', () => assert.fail('execFile'))
  const spawn = t.mock.method(childProcess, 'spawn', () => assert.fail('spawn'))
  for (const call of [chooseApp, listWindows, open, () => openApp({ appId })])
    await assert.rejects(call(), { code: 'platform', message: /Windows에서만/ })
  assert.equal(exec.mock.callCount() + spawn.mock.callCount(), 0)
})

test('목록은 안전한 핸들과 소유 프로세스를 검증하고 화면에 필요한 값만 공개한다', async (t) => {
  const helper = mockControl(t)
  assert.deepEqual(await Promise.all([listWindows(), listWindows()]), [[selection], [selection]])
  assert.equal(helper.exec.mock.callCount(), 1)
  for (const windowId of ['19', 0, -1, 19, Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(openMac({ windowId }), { code: 'missing' })
  await assert.rejects(openMac({ windowId: selection.id, viewOnly: 1 }), { code: 'input' })
  for (const entries of [
    {},
    [null],
    [owner, owner],
    [{ ...owner, id: 2 ** 53 }],
    [{ ...owner, pid: '32' }],
    [{ ...owner, started: 12 }],
    [{ ...owner, title: '  ' }],
    [{ ...owner, app: null }],
  ]) {
    helper.setWindows(entries)
    await assert.rejects(listWindows(), { code: 'helper' })
    await assert.rejects(open(), { code: 'missing' })
  }
  assert.equal(helper.spawn.mock.callCount(), 0)
})

test('앱 선택은 UUID 외 경로를 공개하지 않고 취소·시간 초과를 구분한다', async (t) => {
  const helper = mockControl(t)
  assert.deepEqual(await chooseApp(), { id: appId, name: '메모장' })
  helper.setChoose({ op: 'choose', error: 'cancelled' })
  await assert.rejects(chooseApp(), { code: 'cancelled', message: /취소/ })
  for (const entry of [
    { id: '../notepad.exe', name: '앱' },
    { id: appId, name: 'C:\\private\\a' },
    { id: appId, name: '잘못된\n이름' },
  ]) {
    helper.setChoose({ op: 'choose', ...entry })
    await assert.rejects(chooseApp(), { code: 'invalidApp' })
  }
  helper.setExecError(Object.assign(new Error('private diagnostics'), { killed: true, code: null }))
  await assert.rejects(chooseApp(), { code: 'timeout', message: /시간이 초과/ })
})

test('등록한 UUID만 실행하고 창이 없거나 여러 개면 다른 창으로 연결하지 않는다', async (t) => {
  for (const code of [undefined, 'multiple', 'noWindow', 'launch', 'access']) {
    await t.test(code ?? '유일한 창', async (t) => {
      const startup = code ? { op: 'open', error: code } : { op: 'open' }
      const helper = mockControl(t, { startup, extras: ['-AppId', appId] })
      for (const invalid of [undefined, null, [appId], '../../Windows/cmd.exe', '-Mode', appId + '\n'])
        await assert.rejects(openApp({ appId: invalid }), { code: 'invalidApp' })
      assert.equal(helper.spawn.mock.callCount(), 0)
      if (code) await assert.rejects(openApp({ appId }), { code })
      else await (await openApp({ appId, path: 'C:\\ignored.exe' })).close()
      assert.equal(helper.child.stdin.writableEnded, true)
    })
  }
})

test('기존 서버 어댑터 경로에서도 Windows 권한 오류를 보존한다', async (t) => {
  mockControl(t, { startup: { op: 'open', error: 'access' } })
  const control = createControl({ listWindows, openMac })
  await control.windows()
  await assert.rejects(control.start({ kind: 'mac', windowId: selection.id }), {
    status: 409,
    message: /실행 또는 입력 권한이 없습니다/,
  })
})

test('보기 전용 세션은 JPEG를 받지만 보조 프로세스에 입력을 보내지 않는다', async (t) => {
  const helper = mockControl(t, { extras: [...params, '-ViewOnly'] })
  await listWindows()
  const adapter = await openMac({ windowId: selection.id, viewOnly: true })
  await assert.rejects(adapter.input(tap), { code: 'readOnly', message: /보기 전용/ })
  const pending = adapter.frame()
  assert.deepEqual(helper.received, [{ op: 'frame' }])
  helper.send({ op: 'frame', jpeg: jpeg.toString('base64') })
  assert.deepEqual(await pending, jpeg)
  await adapter.close()
})

test('와일드카드 키·추가 필드·범위를 벗어난 좌표·잘못된 유니코드를 전달하지 않는다', async (t) => {
  const helper = mockControl(t)
  await listWindows()
  const adapter = await open()
  for (const event of [
    null,
    {},
    { ...tap, x: -1 },
    { ...tap, y: Infinity },
    { ...tap, hwnd: 1 },
    { type: 'hover', x: 0, y: 0 },
    { type: 'key', key: 'Alt+F4' },
    { type: 'shortcut', key: 'paste', ctrl: true },
    { type: 'scroll', x: 0, y: 0, dx: 2401, dy: 0 },
    { type: 'drag', x: 0, y: 0, toX: 1, toY: 1, duration: 1201 },
    { type: 'text', text: '\ud800' },
    { type: 'text', text: '한\u0000글' },
    { type: 'text', text: '한'.repeat(513) },
    { type: 'back', key: 'Escape' },
    Object.create(tap),
  ])
    await assert.rejects(adapter.input(event), { code: 'input' })
  assert.deepEqual(helper.received, [])

  for (const event of [
    tap,
    { ...tap, type: 'double' },
    { ...tap, type: 'secondary' },
    { type: 'scroll', x: 0, y: 0, dx: 2400, dy: -2400 },
    { type: 'drag', x: 0, y: 0, toX: 1, toY: 1, duration: 60 },
    { type: 'text', text: '한글 \ud83d\ude00' },
    { type: 'key', key: 'Escape' },
    { type: 'shortcut', key: 'selectAll' },
    { type: 'back' },
    { type: 'forward' },
    { type: 'reload' },
  ]) {
    const pending = adapter.input(event)
    assert.deepEqual(helper.received.at(-1), { op: 'input', event })
    helper.send({ op: 'input' })
    await pending
  }
  await adapter.close()
})

test('캡처를 합치고 프레임과 입력의 응답을 독립적으로 연결한다', async (t) => {
  const helper = mockControl(t)
  await listWindows()
  const adapter = await open()
  const frames = Promise.all([adapter.frame(), adapter.frame()])
  const input = adapter.input(tap)
  await assert.rejects(adapter.input(tap), { code: 'input' })
  assert.deepEqual(helper.received, [{ op: 'frame' }, { op: 'input', event: tap }])
  helper.send({ op: 'input' })
  await input
  helper.child.stdout.write('{"op":"frame","jpeg":"')
  helper.child.stdout.write(jpeg.toString('base64') + '"}\n')
  assert.deepEqual(await frames, [jpeg, jpeg])

  const minimized = adapter.frame()
  helper.send({ op: 'frame', error: 'minimized' })
  await assert.rejects(minimized, { code: 'minimized', message: /최소화/ })
  const obscured = adapter.input(tap)
  helper.send({ op: 'input', error: 'focus' })
  await assert.rejects(obscured, { code: 'focus', message: /맨 앞으로/ })
  const afterRestore = adapter.frame()
  helper.send({ op: 'frame', jpeg: jpeg.toString('base64') })
  assert.deepEqual(await afterRestore, jpeg)
  await adapter.close()
})

test('상태 종료와 잘못된 JPEG는 모든 대기 요청을 정리한다', async (t) => {
  for (const mode of ['어댑터 종료', '프로세스 종료', '잘못된 JPEG']) {
    await t.test(mode, async (t) => {
      const helper = mockControl(t)
      await listWindows()
      const adapter = await open()
      const code = mode === '잘못된 JPEG' ? 'helper' : 'closed'
      const pending = Promise.all([
        assert.rejects(adapter.frame(), { code }),
        assert.rejects(adapter.input(tap), { code }),
      ])
      if (mode === '어댑터 종료') await Promise.all([adapter.close(), adapter.close()])
      else if (mode === '프로세스 종료') helper.child.exit(1)
      else helper.send({ op: 'frame', jpeg: 'dGVzdA==' })
      await pending
      await adapter.close()
      await assert.rejects(adapter.frame(), { code: 'closed' })
    })
  }
})

test('응답 시간 초과 뒤 EOF로 종료되지 않는 도우미를 강제 종료한다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const helper = mockControl(t, { stuck: true })
  await listWindows()
  const adapter = await open()
  const pending = Promise.all([
    assert.rejects(adapter.frame(), { code: 'timeout' }),
    assert.rejects(adapter.input(tap), { code: 'timeout' }),
  ])
  t.mock.timers.tick(15_000)
  await pending
  assert.equal(helper.child.stdin.writableEnded, true)
  t.mock.timers.tick(2000)
  await adapter.close()
  assert.equal(helper.child.kill.mock.callCount(), 1)
})

test('도우미 스크립트가 참조하는 C# 소스와 자체 점검 진입점이 존재한다', async () => {
  const source = await readFile(script, 'utf8')
  assert.match(source, /Add-Type -LiteralPath/)
  assert.match(source, /\[TabletControl.Windows.Entry\]::SelfTest\(\)/)
  for (const file of ['Native.cs', 'Control.cs', 'Apps.cs', 'Monitor.cs']) {
    assert.ok(source.includes(`'${file}'`))
    assert.match(
      await readFile(new URL(`../server/windows/${file}`, import.meta.url), 'utf8'),
      /namespace TabletControl.Windows/,
    )
  }
})

test(
  'Windows PowerShell 5.1에서 GUI 없이 도우미 자체 점검을 실행한다',
  { skip: process.platform !== 'win32' },
  async () => {
    const exe = win32.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    )
    const { stdout } = await promisify(childProcess.execFile)(
      exe,
      ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', script, '-SelfTest'],
      { timeout: 60_000, windowsHide: true, encoding: 'utf8' },
    )
    assert.deepEqual(JSON.parse(stdout), { op: 'selfTest', ok: true, text: '한글' })
  },
)
