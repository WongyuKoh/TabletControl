import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chooseApp, openApp } from '../server/mac-control.mjs'

const appId = randomUUID()

function mockHelper(t) {
  t.mock.method(os, 'platform', () => 'darwin')
  t.mock.method(os, 'release', () => '23.2.0')
  t.mock.method(fs, 'access', async () => {})
}

test('Mac 파일 선택 결과에서는 ID와 이름만 공개하고 취소·잘못된 응답을 구분한다', async (t) => {
  mockHelper(t)
  let reply = { op: 'choose', id: appId, name: 'Simulator', path: '/private/example.app' }
  t.mock.method(childProcess, 'execFile', (file, args, options, done) => {
    assert.deepEqual(args, ['choose'])
    assert.ok(!options.shell && options.timeout > 0)
    done(null, JSON.stringify(reply))
  })
  assert.deepEqual(await chooseApp(), { id: appId, name: 'Simulator' })
  reply = { op: 'choose', error: 'cancelled' }
  await assert.rejects(chooseApp(), /취소/)
  for (const fields of [{ id: '../Simulator.app' }, { name: '/private/example.app' }, { name: 'a\nb' }]) {
    reply = { op: 'choose', id: appId, name: 'Simulator', ...fields }
    await assert.rejects(chooseApp(), /다시 선택/)
  }
})

test('앱 ID 자리에 경로·번들 ID·명령을 넣어도 도우미에 전달하지 않는다', async (t) => {
  const spawn = t.mock.method(childProcess, 'spawn', () => assert.fail('invalid app ID'))
  for (const value of [
    null,
    4,
    [appId],
    {},
    '../a.app',
    '/Applications/Safari.app',
    'com.apple.Safari',
    'open -a Safari',
    appId + '\n',
    appId + '/..',
    undefined,
  ]) {
    await assert.rejects(openApp({ appId: value }), /다시 선택/)
  }
  assert.equal(spawn.mock.callCount(), 0)
})

test('등록한 앱은 기존 창과 같은 조작을 지원하며 다른 앱이나 여러 창이 감지되면 연결하지 않는다', async (t) => {
  mockHelper(t)
  let error
  const jpeg = Buffer.from([255, 216, 255, 217])
  const received = []
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    assert.deepEqual(args, ['open', 'app', appId])
    assert.ok(!options.shell)
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() })
    const reply = (response) => child.stdout.write(JSON.stringify(response) + '\n')
    child.stdin.on('data', (data) => {
      const request = JSON.parse(data)
      received.push(request)
      setImmediate(() => reply({ op: request.op, jpeg: jpeg.toString('base64') }))
    })
    child.stdin.on('end', () => {
      child.stdout.end()
      child.emit('close', 0)
    })
    setImmediate(() => reply({ op: 'open', error }))
    return child
  })
  const app = await openApp({ appId, path: '/ignored.app' })
  assert.deepEqual(await app.frame(), jpeg)
  const event = { type: 'tap', x: 1, y: 0 }
  await app.input(event)
  await assert.rejects(app.input({ ...event, pid: 42 }), /허용되지/)
  assert.deepEqual(received, [{ op: 'frame' }, { op: 'input', event }])
  await app.close()
  await assert.rejects(app.frame(), /종료/)
  error = 'multiple'
  await assert.rejects(openApp({ appId }), /여러 개.*직접 선택/)
  error = 'noWindow'
  await assert.rejects(openApp({ appId }), /직접 선택/)
  error = 'invalidApp'
  await assert.rejects(openApp({ appId }), /다시 선택/)
})

// 시스템 선택기·실행·권한·창 API는 호출하지 않고 임시 번들 등록과 창 판정만 실행한다.
const offline = String.raw`
import Foundation

@main
struct Offline {
    static func main() throws {
        let args = CommandLine.arguments
        let registry = AppRegistry(directory: URL(fileURLWithPath: args[1]))
        do {
            if args[2] == "save" {
                print(try registry.save(URL(fileURLWithPath: args[3])))
                return
            }
            let app = try registry.load(args[3])
            let url = URL(fileURLWithPath: app.path)
            precondition(app.matches(url, app.bundleID))
            precondition(!app.matches(url, "another.bundle"))
            precondition(!app.matches(URL(fileURLWithPath: "/elsewhere/Simulator.app"), app.bundleID))

            var picker = AppWindowPicker(pid: 21, bundleID: app.bundleID)
            let other: (UInt32, Int32, String) = (11, 22, app.bundleID)
            let first: (UInt32, Int32, String) = (12, 21, app.bundleID)
            let next: (UInt32, Int32, String) = (13, 21, app.bundleID)
            let attempts = try [
                picker.select([other]), picker.select([other, first]), picker.select([]),
                picker.select([first]), picker.select([next]), picker.select([other, next])
            ]
            precondition(attempts == [nil, nil, nil, nil, nil, 13])
            do { _ = try picker.select([first, next]); fatalError() } catch Failure.multiple {}
            do { _ = try picker.select([(12, 21, "another.bundle")]); fatalError() } catch Failure.invalidApp {}
            print(app.bundleID)
        } catch let failure as Failure {
            print(failure.rawValue)
        }
    }
}
`

test(
  'Swift 허용 목록은 재시작 후에도 선택한 로컬 앱과 창만 허용하고 번들 교체와 임의 파일을 차단한다',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const dir = await fs.mkdtemp(join(os.tmpdir(), 'tablet-app-'))
    t.after(() => fs.rm(dir, { recursive: true, force: true }))
    const registry = join(dir, 'Application Support', 'TabletControl', 'Apps')
    const harness = join(dir, 'Offline.swift')
    const binary = join(dir, 'offline')
    const exec = promisify(childProcess.execFile)
    const source = fileURLToPath(new URL('../server/MacControl.swift', import.meta.url))
    await fs.writeFile(harness, offline)
    await exec(
      '/usr/bin/swiftc',
      ['-parse-as-library', '-D', 'OFFLINE_TEST', source, harness, '-o', binary],
      { timeout: 120_000 },
    )
    const run = async (op, arg) => (await exec(binary, [registry, op, arg], { timeout: 5000 })).stdout.trim()

    const bundle = join(dir, 'Xcode Test.app', 'Contents', 'Developer', 'Applications', 'Simulator.app')
    const contents = join(bundle, 'Contents')
    const executable = join(contents, 'MacOS', 'Simulator')
    await fs.mkdir(join(contents, 'MacOS'), { recursive: true })
    await fs.writeFile(
      join(contents, 'Info.plist'),
      `<?xml version="1.0"?>
      <plist version="1.0"><dict>
        <key>CFBundleIdentifier</key><string>com.example.Simulator</string>
        <key>CFBundlePackageType</key><string>APPL</string>
        <key>CFBundleExecutable</key><string>Simulator</string>
      </dict></plist>`,
    )
    await fs.writeFile(executable, '', { mode: 0o755 })
    const id = await run('save', bundle)
    assert.match(id, /^[0-9a-f-]{36}$/)
    assert.equal((await fs.stat(registry)).mode & 0o777, 0o700)
    assert.equal((await fs.stat(join(registry, id))).mode & 0o777, 0o600)
    assert.equal(await run('load', id), 'com.example.Simulator')
    assert.equal(await run('load', randomUUID()), 'invalidApp')
    assert.equal(await run('load', '../' + id), 'invalidApp')

    const original = join(dir, 'Original.app')
    await fs.rename(bundle, original)
    await fs.cp(original, bundle, { recursive: true })
    assert.equal(await run('load', id), 'invalidApp')
    for (const name of ['fake.app', 'example.ipa', 'example.apk', 'example.command']) {
      const path = join(dir, name)
      await fs.writeFile(path, '', { mode: 0o755 })
      assert.equal(await run('save', path), 'invalidApp')
    }
    await fs.unlink(executable)
    await fs.symlink(join(dir, 'example.command'), executable)
    assert.equal(await run('save', bundle), 'invalidApp')
  },
)
