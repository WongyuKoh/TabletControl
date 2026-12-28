import { fileURLToPath } from 'node:url'
import { parseEvent } from './control.mjs'
import { helperError, requireWindows, runHelper, startHelper } from './windows/helper.mjs'

const script = fileURLToPath(new URL('./windows/TabletControl.ps1', import.meta.url))
const maxFrame = 15 * 1024 * 1024
const errors = {
  desktop: '잠금 화면을 해제하거나 Windows에 로그인한 뒤 서버를 다시 확인하세요.',
  missing: '선택한 Windows 창을 찾을 수 없습니다. 창 목록을 새로 고친 뒤 다시 선택하세요.',
  minimized: '최소화된 창은 캡처할 수 없습니다. Windows에서 창을 복원하세요.',
  cancelled: '앱 선택을 취소했습니다.',
  invalidApp:
    '등록한 앱을 확인할 수 없습니다. Windows에서 로컬 .exe 또는 인자 없는 .lnk 파일을 다시 선택하세요.',
  store: '선택한 앱을 저장하지 못했습니다. Windows 사용자 폴더의 쓰기 권한을 확인하세요.',
  launch: '선택한 앱을 실행하지 못했습니다. Windows에서 앱이 열리는지 확인하세요.',
  multiple: '앱에 창이 여러 개 있습니다. 창 목록에서 조작할 창을 직접 선택하세요.',
  noWindow: '앱에서 조작할 창을 찾지 못했습니다. 앱을 연 뒤 창 목록에서 직접 선택하세요.',
  access: '실행 또는 입력 권한이 없습니다. Windows에서 일반 권한으로 실행한 앱을 선택하세요.',
  focus: '선택한 창을 Windows에서 맨 앞으로 가져오고 가린 창이나 메뉴를 닫은 뒤 다시 조작하세요.',
  changed: '창의 위치나 크기가 바뀌었거나 첫 화면을 읽지 못했습니다. 화면을 갱신한 뒤 다시 조작하세요.',
  input: '허용되지 않은 Windows 창 입력입니다.',
  readOnly: '보기 전용 Windows 창은 조작할 수 없습니다.',
  capture: '선택한 Windows 창을 캡처하지 못했습니다. 창 상태와 앱의 캡처 지원 여부를 확인하세요.',
  closed: '선택한 Windows 창의 연결이 종료되었습니다.',
  timeout: '창 응답 시간이 초과되었습니다. 창을 다시 연결하세요.',
  helper: '창 제어 도우미와 연결할 수 없습니다. Windows PowerShell 5.1을 확인하세요.',
}
const failure = (code) => helperError(errors, code)
const helper = { script, mode: 'control', failure }
const supported = () => requireWindows('창 제어 도우미는 Windows에서만 지원됩니다.')
const validId = (id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff
const validAppId = (id) =>
  typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(id)

export async function chooseApp() {
  supported()
  const { id, name } = await runHelper(helper, 'choose', 120_000)
  if (
    !validAppId(id) ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 255 ||
    /[\\/\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(name)
  )
    throw failure('invalidApp')
  return { id, name: name.trim() }
}

// 창 핸들과 PID가 재사용될 수 있으므로 프로세스 생성 시각도 확인한다.
let owners = new Map()
let listing
export async function listWindows() {
  supported()
  return (listing ??= readWindows()
    .catch((error) => {
      owners.clear()
      throw error
    })
    .finally(() => {
      listing = undefined
    }))
}

async function readWindows() {
  const { windows } = await runHelper(helper, 'list')
  if (!Array.isArray(windows) || windows.length > 1024) throw failure('helper')
  const next = new Map()
  const result = windows.map((window) => {
    const { id, pid, started, title, app } = window ?? {}
    if (
      !validId(id) ||
      next.has(id) ||
      !validId(pid) ||
      typeof started !== 'string' ||
      !/^[1-9][0-9]{0,19}$/u.test(started) ||
      typeof title !== 'string' ||
      !title.trim() ||
      title.length > 1024 ||
      typeof app !== 'string' ||
      !app.trim() ||
      app.length > 255
    )
      throw failure('helper')
    next.set(id, { pid, started })
    return { id, title, app }
  })
  owners = next
  return result
}

function checked(event) {
  try {
    const value = parseEvent(event, 'mac')
    const fields = Object.keys(value)
    if (
      fields.length === Object.keys(event).length &&
      fields.every((key) => Object.hasOwn(event, key)) &&
      (value.type !== 'text' || (value.text.isWellFormed() && !/[\u2028\u2029]/u.test(value.text)))
    )
      return value
  } catch {
    // 다른 서버 어댑터의 오류 대신 Windows 입력 오류를 반환한다.
  }
  throw failure('input')
}

function frame({ jpeg }) {
  if (
    typeof jpeg !== 'string' ||
    jpeg.length > 4 * Math.ceil(maxFrame / 3) ||
    jpeg.length % 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/u.test(jpeg)
  )
    throw failure('helper')
  const bytes = Buffer.from(jpeg, 'base64')
  if (
    bytes.length < 4 ||
    bytes.length > maxFrame ||
    bytes.readUInt16BE(0) !== 0xffd8 ||
    bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
  )
    throw failure('helper')
  return bytes
}

export async function openMac({ windowId, viewOnly = false } = {}) {
  supported()
  const owner = owners.get(windowId)
  if (!owner) throw failure('missing')
  if (typeof viewOnly !== 'boolean') throw failure('input')
  const params = [
    '-WindowId',
    String(windowId),
    '-OwnerPid',
    String(owner.pid),
    '-OwnerStarted',
    owner.started,
  ]
  if (viewOnly) params.push('-ViewOnly')
  return connect(params, { viewOnly })
}

export async function openApp({ appId } = {}) {
  supported()
  if (!validAppId(appId)) throw failure('invalidApp')
  return connect(['-AppId', appId], { timeout: 30_000 })
}

async function connect(params, { viewOnly = false, timeout } = {}) {
  const child = startHelper(helper, params, { maxLine: 4 * Math.ceil(maxFrame / 3) + 1024 })
  try {
    await child.request('open', { timeout })
    if (child.stopped) throw failure('closed')
  } catch (error) {
    await child.close()
    throw error
  }
  function send(op, event, options) {
    return child.request(op, {
      write: (stream) => stream.write(JSON.stringify({ op, event }) + '\n'),
      ...options,
    })
  }
  return {
    async frame() {
      return send('frame', undefined, { decode: frame, coalesce: true })
    },
    async input(event) {
      if (viewOnly) throw failure('readOnly')
      await send('input', checked(event))
    },
    close: child.close,
  }
}
