import childProcess from 'node:child_process'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./mac-paste.js', import.meta.url))
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')
const pngEnd = Buffer.from('0000000049454e44ae426082', 'hex')
const copied = '이미지를 Mac 클립보드에 복사했습니다.'
const defaultTarget = { id: 'com.t3tools.t3code', name: 'T3 Code' }

function validTarget(target) {
  const { id, name } = target ?? {}
  if (typeof id !== 'string' || id.length > 255 || !/^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)*$/i.test(id)) return null
  if (typeof name !== 'string' || !name.trim() || name.length > 255 ||
      /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(name)) return null
  return { id, name: name.trim() }
}

function result(output, target) {
  const [receipt, action] = output.trim().split('\n')
  if (receipt === 'invalid') throw new Error('올바른 PNG 이미지인지 확인해 주세요.')
  if (receipt !== 'copied') {
    throw new Error('Mac 클립보드에 이미지를 복사하지 못했습니다. PNG 파일과 Mac의 로그인 상태를 확인해 주세요.')
  }
  if (!target) return { status: 'copied', message: `${copied} 원하는 입력창에서 ⌘V로 붙여넣으세요.` }
  const field = target.id === defaultTarget.id ? '채팅 입력창' : '입력창'
  const manual = `${target.name} ${field}에서 ⌘V로 붙여넣으세요.`
  switch (action) {
    case 'posted':
      return { status: 'pasted', message: `${target.name}에 붙여넣기 명령을 보냈습니다. 이미지가 붙여넣어졌는지 확인하세요.` }
    case 'permission':
      return { status: 'copied', message: `${copied} 자동 붙여넣기에는 Mac 손쉬운 사용 권한이 필요합니다. ${manual}` }
    case 'focus':
      return { status: 'copied', message: `${copied} 입력창의 포커스를 확인하지 못했습니다. ${manual}` }
    case 'changed':
      return { status: 'copied', message: `이미지를 복사한 뒤 클립보드가 바뀌어 붙여넣지 않았습니다. 이미지를 다시 복사한 뒤 ${manual}` }
    default:
      return { status: 'copied', message: `${copied} 자동 붙여넣기 결과를 확인하지 못했습니다. 이미지가 없으면 ${manual}` }
  }
}

function run(args, pngBuffer) {
  // 이미지는 표준 입력으로만 전달한다. 임시 파일, 셸, 명령행 크기 제한을 피한다.
  return new Promise((resolve, reject) => {
    const child = childProcess.execFile(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', script, ...args],
      { timeout: 5000, killSignal: 'SIGKILL', maxBuffer: pngBuffer ? 4096 : 256 * 1024 },
      (error, stdout) => {
        // 복사 직후의 응답은 이후 접근성 조회가 지연되거나 실패해도 유효하다.
        if (error && !pngBuffer) return reject(error)
        if (error?.code === 'ENOENT') return reject(new Error('이미지 복사에는 macOS의 osascript가 필요합니다.'))
        resolve(stdout ?? '')
      },
    )
    // 프로세스가 입력 도중 종료되면 EPIPE가 발생할 수 있다. 완료 콜백에서 응답을 판정한다.
    child.stdin.on('error', () => {})
    child.stdin.end(pngBuffer)
  })
}

export async function listPasteTargets() {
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

export async function paste(pngBuffer, { autoPaste = false, target = defaultTarget } = {}) {
  if (!Buffer.isBuffer(pngBuffer) || !pngBuffer.subarray(0, pngSignature.length).equals(pngSignature) ||
      !pngBuffer.subarray(-pngEnd.length).equals(pngEnd)) {
    throw new Error('PNG 이미지를 선택해 주세요.')
  }
  // 이전 요청이 복사와 붙여넣기를 마치기 전에 다음 요청이 클립보드를 덮어쓰지 않도록 한다.
  const selected = autoPaste === true ? validTarget(target) : null
  const job = pending.then(async () => {
    const output = await run(selected ? ['paste', selected.id] : ['copy'], pngBuffer)
    return result(output, selected)
  })
  pending = job.catch(() => {})
  return job
}
