import childProcess from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('./Monitor.swift', import.meta.url))
const cache = fileURLToPath(new URL('../node_modules/.cache/tablet-control/', import.meta.url))
const errors = {
  missing: '선택한 모니터를 찾을 수 없습니다. 목록을 새로 고친 뒤 다시 선택하세요.',
  changed: '선택한 모니터에 표시 창을 맞출 수 없습니다. 모니터를 다시 선택하세요.',
  image: '모니터에 표시할 JPEG 또는 PNG 이미지를 읽을 수 없습니다.',
  closed: '모니터 표시 창이 닫혔습니다.',
  timeout: '모니터 표시 창 응답 시간이 초과되었습니다.',
  helper: '모니터 표시 프로그램과 연결할 수 없습니다.',
}

function failure(code) {
  return new Error(Object.hasOwn(errors, code) ? errors[code] : errors.helper)
}

function execute(file, args, timeout) {
  return new Promise((resolve, reject) => {
    childProcess.execFile(file, args, { timeout, killSignal: 'SIGKILL' }, (error, output) =>
      error ? reject(failure('helper')) : resolve(output),
    )
  })
}

async function build() {
  if (os.platform() !== 'darwin') throw new Error('모니터 표시는 macOS에서만 지원됩니다.')
  const [major, minor] = os.release().split('.').map(Number)
  if (major < 23 || (major === 23 && minor < 2))
    throw new Error('모니터 표시에 macOS 14.2 이상이 필요합니다.')
  const target = (process.arch === 'arm64' ? 'arm64' : 'x86_64') + '-apple-macosx14.2'
  const hash = createHash('sha256')
    .update(target)
    .update(await fs.readFile(source))
    .digest('hex')
  const binary = join(cache, 'monitor-' + hash)
  const temp = binary + '.' + randomUUID()
  try {
    await fs.access(binary, constants.X_OK)
  } catch {
    try {
      await fs.mkdir(cache, { recursive: true, mode: 0o700 })
      await execute(
        '/usr/bin/swiftc',
        ['-parse-as-library', '-O', '-target', target, source, '-o', temp],
        120_000,
      )
      await fs.rename(temp, binary)
    } catch {
      throw new Error('모니터 표시에 macOS 14.2 이상과 Xcode 명령줄 도구(Swift)가 필요합니다.')
    } finally {
      await fs.rm(temp, { force: true })
    }
  }
  return binary
}

let building
function helper() {
  return (building ??= build().catch((error) => {
    building = undefined
    throw error
  }))
}

const validId = (id) => Number.isInteger(id) && id > 0 && id <= 0xffffffff
const fields = ['x', 'y', 'width', 'height']
const validFrame = (frame) =>
  fields.every((key) => Number.isFinite(frame?.[key])) && frame.width > 0 && frame.height > 0

async function readDisplays() {
  const output = await execute(await helper(), ['list'], 10_000)
  try {
    const { op, displays } = JSON.parse(output)
    if (op !== 'list' || !Array.isArray(displays)) throw failure('helper')
    const ids = new Set()
    for (const { id, name, main, frame, visibleFrame } of displays) {
      if (
        !validId(id) ||
        ids.has(id) ||
        typeof name !== 'string' ||
        typeof main !== 'boolean' ||
        !validFrame(frame) ||
        !validFrame(visibleFrame)
      )
        throw failure('helper')
      ids.add(id)
    }
    return displays
  } catch {
    throw failure('helper')
  }
}

export async function listDisplays() {
  const displays = await readDisplays()
  return displays.map(({ id, name, frame: { x, y, width, height }, main }) => {
    const duplicate = displays.some((other) => other.name === name && other.id !== id)
    return { id, name: duplicate ? name + ' · ' + id : name, x, y, width, height, main }
  })
}

export async function openDisplay({ id, onClose } = {}) {
  if (!validId(id)) throw failure('missing')
  // 화면 선택 후에 Dock 위치나 화면 배치가 바뀌었을 수 있다.
  const screen = (await readDisplays()).find((display) => display.id === id)
  if (!screen) throw failure('missing')
  const child = childProcess.spawn(await helper(), ['open', String(id)], {
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  let pending
  let stopped = false
  let opened = false
  const exited = new Promise((resolve) => child.once('close', resolve))

  function stop(error) {
    if (stopped) return
    stopped = true
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
      pending = undefined
    }
    child.stdin.end()
    const kill = setTimeout(() => child.kill('SIGKILL'), 500)
    exited.then(() => clearTimeout(kill))
  }

  const failed = () => stop(failure('helper'))
  child.on('error', failed)
  child.stdin.on('error', failed)
  child.stdout.on('error', failed)
  child.once('close', () => {
    stop(failure('closed'))
    if (opened) onClose?.()
  })
  createInterface({ input: child.stdout })
    .on('error', failed)
    .on('line', (line) => {
      try {
        const reply = JSON.parse(line)
        if (!pending || pending.op !== reply.op) return failed()
        if (reply.op === 'open') {
          if (reply.error) return stop(failure(reply.error))
          if (reply.id !== id || fields.some((key) => reply.frame?.[key] !== screen.visibleFrame[key]))
            return stop(failure('changed'))
          opened = true
        }
        clearTimeout(pending.timer)
        if (reply.error) pending.reject(failure(reply.error))
        else pending.resolve()
        pending = undefined
      } catch {
        failed()
      }
    })

  function request(op, bytes) {
    if (stopped) throw failure('closed')
    const { promise, resolve, reject } = Promise.withResolvers()
    const timer = setTimeout(() => stop(failure('timeout')), 10_000)
    pending = { op, resolve, reject, timer }
    if (op !== 'open') {
      const header = Buffer.alloc(4)
      header.writeUInt32BE(bytes?.length ?? 0)
      child.stdin.write(header)
      if (bytes) child.stdin.write(bytes)
    }
    return promise
  }

  await request('open')
  if (stopped) throw failure('closed')
  // 한 번에 한 장만 전송하고 이전 표시/지우기 응답을 받은 뒤에 다음 명령을 보낸다.
  let tail = Promise.resolve()
  function enqueue(op, bytes) {
    const task = tail.then(() => request(op, bytes))
    tail = task.catch(() => {})
    return task
  }

  return {
    async show(bytes) {
      if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 20 * 1024 * 1024) throw failure('image')
      return enqueue('show', bytes)
    },
    async clear() {
      return enqueue('clear')
    },
    async close() {
      stop(failure('closed'))
      await exited
    },
  }
}
