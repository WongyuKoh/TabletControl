import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { createControl } from '../server/control.mjs'
import { openApp } from '../server/mac-control.mjs'

test('Mac 도우미에 탐색 종류만 전달하고 앱에서 쓸 수 없는 동작을 안내한다', async (t) => {
  t.mock.method(os, 'platform', () => 'darwin')
  t.mock.method(os, 'release', () => '23.2.0')
  t.mock.method(fs, 'access', async () => {})
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() })
  const received = []
  const reply = (response) => child.stdout.write(JSON.stringify(response) + '\n')
  let error
  child.stdin.on('data', (data) => {
    received.push(JSON.parse(data))
    reply({ op: 'input', error })
  })
  child.stdin.once('end', () => {
    child.stdout.end()
    child.emit('close', 0)
  })
  const appId = randomUUID()
  t.mock.method(childProcess, 'spawn', (file, args) => {
    assert.deepEqual(args, ['open', 'app', appId])
    setImmediate(() => reply({ op: 'open' }))
    return child
  })
  const app = await openApp({ appId })
  const control = createControl({ openApp: async () => app })
  t.after(() => control.stop())
  const { id } = await control.start({ kind: 'mac', appId })
  for (const type of ['back', 'forward', 'reload']) {
    await assert.rejects(app.input({ type, pid: 42 }), /허용되지/)
    await assert.rejects(app.input({ type, key: 'Command+Q' }), /허용되지/)
    await control.input({ id, event: { type } })
  }
  assert.deepEqual(
    received,
    ['back', 'forward', 'reload'].map((type) => ({ op: 'input', event: { type } })),
  )
  error = 'navigation'
  await assert.rejects(control.input({ id, event: { type: 'reload' } }), {
    status: 409,
    message: /선택한 Mac 앱.*사용할 수 없/,
  })
})
