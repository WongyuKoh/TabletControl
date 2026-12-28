import childProcess from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('./MacControl.swift', import.meta.url))
const cache = fileURLToPath(new URL('../node_modules/.cache/tablet-control/', import.meta.url))
const bundledRuntime = fileURLToPath(new URL('../../Helpers/node', import.meta.url))
const bundledHelper = fileURLToPath(new URL('../../Helpers/TabletControlWindowControl', import.meta.url))
const errors = {
  screen:
    'Mac 시스템 설정 → 개인정보 보호 및 보안 → 화면 및 시스템 오디오 녹음에서 서버 실행 앱을 허용한 뒤 다시 시작하세요.',
  access:
    'Mac 시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에서 서버 실행 앱을 허용한 뒤 다시 시작하세요.',
  missing: '선택한 Mac 창을 찾을 수 없습니다. 창 목록을 새로 고친 뒤 다시 선택하세요.',
  cancelled: 'Mac 앱 선택을 취소했습니다.',
  invalidApp: '선택한 Mac 앱을 확인할 수 없습니다. Mac에서 실행할 .app 파일을 다시 선택하세요.',
  store: 'Mac에 선택한 앱을 저장하지 못했습니다. 사용자 폴더의 쓰기 권한을 확인하세요.',
  launch: '선택한 Mac 앱을 실행하지 못했습니다. Mac에서 앱을 확인한 뒤 다시 선택하세요.',
  multiple: '앱에 창이 여러 개 있습니다. 창 목록에서 조작할 창을 직접 선택하세요.',
  noWindow: '앱에서 조작할 창을 찾지 못했습니다. Mac에서 창을 열고 창 목록에서 직접 선택하세요.',
  focus: 'Mac에서 선택한 창을 맨 앞으로 가져오고 가린 창이나 메뉴를 닫은 뒤 다시 조작하세요.',
  changed: 'Mac 창의 위치나 크기가 바뀌었습니다. 화면을 갱신한 뒤 다시 조작하세요.',
  navigation: '선택한 Mac 앱의 현재 화면에서는 이 탐색 기능을 사용할 수 없습니다.',
  input: '허용되지 않은 Mac 창 입력입니다.',
  capture: 'Mac 창을 캡처하지 못했습니다. 창 상태와 화면 녹음 권한을 확인하세요.',
  closed: 'Mac 창 연결이 종료되었습니다.',
  timeout: 'Mac 창 응답 시간이 초과되었습니다. 창을 다시 연결하세요.',
  helper: 'Mac 창 제어 프로그램을 실행하지 못했습니다. 창을 다시 연결하세요.',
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
  if (os.platform() !== 'darwin') throw new Error('Mac 창 제어는 macOS에서만 지원됩니다.')
  const [major, minor] = os.release().split('.').map(Number)
  if (major < 23 || (major === 23 && minor < 2))
    throw new Error('Mac 창 제어에 macOS 14.2 이상이 필요합니다.')
  if (process.execPath === bundledRuntime) {
    try {
      await fs.access(bundledHelper, constants.X_OK)
      return bundledHelper
    } catch (error) {
      if (error.code !== 'ENOENT') throw failure('helper')
    }
  }
  const target = (process.arch === 'arm64' ? 'arm64' : 'x86_64') + '-apple-macosx14.2'
  const hash = createHash('sha256')
    .update(target)
    .update(await fs.readFile(source))
    .digest('hex')
  const binary = join(cache, 'mac-control-' + hash)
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
      throw new Error('Mac 창 제어에 macOS 14.2 이상과 Xcode 명령줄 도구(Swift)가 필요합니다.')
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

// 앱 경로는 Mac 도우미의 허용 목록 안에만 둔다. 서버가 재시작해도 같은 ID를 쓴다.
const validAppId = (id) =>
  typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)

export async function chooseApp() {
  const output = await execute(await helper(), ['choose'], 120_000)
  let reply
  try {
    reply = JSON.parse(output)
  } catch {
    throw failure('helper')
  }
  if (reply?.error) throw failure(reply.error)
  const { op, id, name } = reply ?? {}
  if (
    op !== 'choose' ||
    !validAppId(id) ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 255 ||
    /[\/\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(name)
  )
    throw failure('invalidApp')
  return { id, name: name.trim() }
}

// 선택 시점과 실행 시점 사이에 다른 프로세스가 같은 번호를 쓰더라도 공유하지 않는다.
let owners = new Map()
export async function listWindows() {
  const output = await execute(await helper(), ['list'], 10_000)
  let reply
  try {
    reply = JSON.parse(output)
  } catch {
    throw failure('helper')
  }
  if (reply.error) throw failure(reply.error)
  if (!Array.isArray(reply.windows)) throw failure('helper')
  owners = new Map(reply.windows.map(({ id, pid }) => [id, pid]))
  return reply.windows.map(({ id, title, app }) => ({ id, title, app }))
}

const fields = new Map([
  ['tap', ['x', 'y']],
  ['double', ['x', 'y']],
  ['secondary', ['x', 'y']],
  ['scroll', ['x', 'y', 'dx', 'dy']],
  ['drag', ['x', 'y', 'toX', 'toY', 'duration']],
  ['text', ['text']],
  ['key', ['key']],
  ['shortcut', ['key']],
  ['back', []],
  ['forward', []],
  ['reload', []],
])
const keys = new Set([
  'Enter',
  'Backspace',
  'Delete',
  'Tab',
  'Escape',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
])
const shortcuts = new Set(['copy', 'paste', 'cut', 'selectAll', 'undo', 'redo'])

function valid(type, name, value) {
  if (name === 'key') return (type === 'shortcut' ? shortcuts : keys).has(value)
  if (name === 'text') {
    // 제어 문자와 AppKit 기능 키는 별도의 키 목록을 우회할 수 없다.
    return (
      typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 1024 &&
      value.isWellFormed() &&
      !/[\p{Cc}\u2028\u2029\uf700-\uf8ff]/u.test(value)
    )
  }
  if (!Number.isFinite(value)) return false
  if (name === 'dx' || name === 'dy') return Math.abs(value) <= 10_000
  return value >= 0 && value <= (name === 'duration' ? 5000 : 1)
}

function checked(event) {
  const type = event?.type
  const names = fields.get(type)
  if (!names || !Object.hasOwn(event, 'type') || Object.keys(event).length !== names.length + 1)
    throw failure('input')
  const result = { type }
  for (const name of names) {
    const value = event[name]
    if (!Object.hasOwn(event, name) || !valid(type, name, value)) throw failure('input')
    result[name] = value
  }
  return result
}

export async function openMac({ windowId, viewOnly = false } = {}) {
  const pid = owners.get(windowId)
  if (!Number.isInteger(pid) || pid <= 0) throw failure('missing')
  if (typeof viewOnly !== 'boolean') throw failure('input')
  return connect(['open', String(windowId), String(pid)], { viewOnly })
}

export async function openApp({ appId } = {}) {
  if (!validAppId(appId)) throw failure('invalidApp')
  return connect(['open', 'app', appId], { openTimeout: 30_000 })
}

async function connect(args, { openTimeout = 10_000, viewOnly = false } = {}) {
  if (viewOnly) args.push('--view-only')
  const child = childProcess.spawn(await helper(), args, {
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  // 화면과 입력은 서로 기다리지 않는다. 같은 종류의 요청은 하나씩만 처리한다.
  const pending = new Map()
  let stopped = false
  const exited = new Promise((resolve) => child.once('close', resolve))

  function stop(error) {
    if (stopped) return
    stopped = true
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer)
      reject(error)
    }
    pending.clear()
    child.stdin.end()
    const kill = setTimeout(() => child.kill('SIGKILL'), 500)
    exited.then(() => clearTimeout(kill))
  }

  const failed = () => stop(failure('helper'))
  child.on('error', failed)
  child.stdin.on('error', failed)
  child.stdout.on('error', failed)
  child.once('close', failed)
  createInterface({ input: child.stdout })
    .on('error', failed)
    .on('line', (line) => {
      try {
        const { op, error, jpeg } = JSON.parse(line)
        const request = pending.get(op)
        if (!request) return failed()
        if (error) request.reject(failure(error))
        else request.resolve(op === 'frame' ? Buffer.from(jpeg, 'base64') : undefined)
        clearTimeout(request.timer)
        pending.delete(op)
      } catch {
        failed()
      }
    })

  function request(op, event) {
    if (stopped) throw failure('closed')
    if (pending.has(op)) {
      if (op === 'frame') return pending.get(op).promise
      throw failure('input')
    }
    const { promise, resolve, reject } = Promise.withResolvers()
    const timer = setTimeout(() => stop(failure('timeout')), op === 'open' ? openTimeout : 10_000)
    pending.set(op, { promise, resolve, reject, timer })
    if (op !== 'open') child.stdin.write(JSON.stringify({ op, event }) + '\n')
    return promise
  }

  try {
    await request('open')
  } catch (error) {
    stop(error)
    throw error
  }
  return {
    async frame() {
      return request('frame')
    },
    async input(event) {
      if (viewOnly) throw failure('input')
      return request('input', checked(event))
    },
    async close() {
      stop(failure('closed'))
      await exited
    },
  }
}
