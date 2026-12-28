import childProcess from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { maxWindowsPngSize, writeWindowsClipboard } from './windows/clipboard.mjs'

const script = fileURLToPath(new URL('./mac-paste.js', import.meta.url))
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')
const pngEnd = Buffer.from('0000000049454e44ae426082', 'hex')
const maxTextLength = 8000
const defaultTarget = { id: 'com.t3tools.t3code', name: 'T3 Code' }

function validTarget(target) {
  const { id, name } = target ?? {}
  if (typeof id !== 'string' || id.length > 255 || !/^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)*$/i.test(id)) return null
  if (typeof name !== 'string' || !name.trim() || name.length > 255 ||
      /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(name)) return null
  return { id, name: name.trim() }
}

function result(output, target, kind, platform) {
  const item = kind === 'text' ? '텍스트' : '이미지'
  const [receipt, action] = output.trim().split('\n')
  if (kind === 'png' && receipt === 'invalid') throw new Error('올바른 PNG 이미지인지 확인해 주세요.')
  if (platform === 'win32') {
    if (receipt !== 'copied')
      throw new Error(`Windows 클립보드에 ${item}를 복사하지 못했습니다. Windows의 로그인 상태를 확인해 주세요.`)
    return {
      status: 'copied',
      message: `Windows 클립보드에 ${item}를 복사했습니다. 원하는 입력창에서 Ctrl+V로 붙여넣으세요.`,
    }
  }
  const copied = `${item}를 Mac 클립보드에 복사했습니다.`
  if (receipt !== 'copied') {
    const check = kind === 'png' ? 'PNG 파일과 Mac의 로그인 상태' : 'Mac의 로그인 상태'
    throw new Error(`Mac 클립보드에 ${item}를 복사하지 못했습니다. ${check}를 확인해 주세요.`)
  }
  if (!target) return { status: 'copied', message: `${copied} 원하는 입력창에서 ⌘V로 붙여넣으세요.` }
  const field = target.id === defaultTarget.id ? '채팅 입력창' : '입력창'
  const manual = `${target.name} ${field}에서 ⌘V로 붙여넣으세요.`
  switch (action) {
    case 'posted':
      return { status: 'pasted', message: `${target.name}에 붙여넣기 명령을 보냈습니다. ${item}가 붙여넣어졌는지 확인하세요.` }
    case 'permission':
      return { status: 'copied', message: `${copied} 자동 붙여넣기에는 Mac 손쉬운 사용 권한이 필요합니다. ${manual}` }
    case 'focus':
      return { status: 'copied', message: `${copied} 입력창의 포커스를 확인하지 못했습니다. ${manual}` }
    case 'changed':
      return { status: 'copied', message: `${item}를 복사한 뒤 클립보드가 바뀌어 붙여넣지 않았습니다. ${item}를 다시 복사한 뒤 ${manual}` }
    default:
      return { status: 'copied', message: `${copied} 자동 붙여넣기 결과를 확인하지 못했습니다. ${item}가 없으면 ${manual}` }
  }
}

function run(args, data) {
  // 이미지와 텍스트는 표준 입력으로만 전달한다. 임시 파일, 셸, 명령행 크기 제한을 피한다.
  return new Promise((resolve, reject) => {
    const child = childProcess.execFile(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', script, ...args],
      { timeout: 5000, killSignal: 'SIGKILL', maxBuffer: data ? 4096 : 256 * 1024 },
      (error, stdout) => {
        // 복사 직후의 응답은 이후 접근성 조회가 지연되거나 실패해도 유효하다.
        if (error && !data) return reject(error)
        if (error?.code === 'ENOENT') return reject(new Error('클립보드 복사에는 macOS의 osascript가 필요합니다.'))
        resolve(stdout ?? '')
      },
    )
    // 프로세스가 입력 도중 종료되면 EPIPE가 발생할 수 있다. 완료 콜백에서 응답을 판정한다.
    child.stdin.on('error', () => {})
    child.stdin.end(data)
  })
}

export async function listPasteTargets({ platform = process.platform } = {}) {
  if (platform === 'win32') return []
  let apps
  try {
    apps = JSON.parse(await run(['list']))
    if (!Array.isArray(apps)) throw new Error()
  } catch {
    throw new Error('Mac에서 실행 중인 앱 목록을 확인하지 못했습니다.')
  }
  const targets = new Map()
  for (const app of apps) {
    const target = validTarget(app)
    if (target && !targets.has(target.id)) targets.set(target.id, target)
  }
  return [...targets.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko'))
}

let pending = Promise.resolve()

// 이미지와 텍스트가 서로의 클립보드 내용을 덮어쓰지 않도록 붙여넣기 요청까지 한 큐에서 처리한다.
function enqueue(data, kind, target, platform) {
  const job = pending.then(async () => {
    // Windows에서는 클립보드 복사만 한다. 다른 앱에 키 입력을 보내지 않는다.
    if (platform === 'win32')
      return result(await writeWindowsClipboard(kind, data).catch(() => ''), null, kind, platform)
    const args = [target ? 'paste' : 'copy']
    if (kind === 'text') args[0] += '-text'
    else if (target) args.push(target.id)
    return result(await run(args, data), target, kind, platform)
  })
  pending = job.catch(() => {})
  return job
}

export async function paste(
  pngBuffer,
  { autoPaste = false, target = defaultTarget, platform = process.platform } = {},
) {
  if (!Buffer.isBuffer(pngBuffer) || !pngBuffer.subarray(0, pngSignature.length).equals(pngSignature) ||
      !pngBuffer.subarray(-pngEnd.length).equals(pngEnd)) {
    throw new Error('PNG 이미지를 선택해 주세요.')
  }
  if (platform === 'win32' && pngBuffer.length > maxWindowsPngSize)
    throw new Error('PNG는 20MB까지 복사할 수 있습니다.')
  const app = platform !== 'win32' && autoPaste === true ? validTarget(target) : null
  return enqueue(pngBuffer, 'png', app, platform)
}

export async function pasteText(text, { autoPaste = false, platform = process.platform } = {}) {
  // 코드 포인트 하나는 UTF-16 코드 단위 최대 두 개다. 큰 입력은 배열을 만들기 전에 거른다.
  if (
    typeof text !== 'string' ||
    text.length > maxTextLength * 2 ||
    [...text].length > maxTextLength ||
    !text.trim()
  ) {
    throw new Error(`복사할 텍스트를 1자 이상 ${maxTextLength}자 이하로 입력해 주세요.`)
  }
  if (!text.isWellFormed() || text.includes('\0')) throw new Error('텍스트에 올바르지 않은 문자가 있습니다.')
  return enqueue(Buffer.from(text, 'utf8'), 'text', autoPaste === true ? defaultTarget : null, platform)
}
