import childProcess from 'node:child_process'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./mac-paste.js', import.meta.url))
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')
const pngEnd = Buffer.from('0000000049454e44ae426082', 'hex')
const copied = '이미지를 Mac 클립보드에 복사했습니다.'
const manual = 'T3 Code 채팅 입력창에서 ⌘V로 붙여넣으세요.'

function result(output, autoPaste) {
  const [receipt, action] = output.trim().split('\n')
  if (receipt === 'invalid') throw new Error('올바른 PNG 이미지인지 확인해 주세요.')
  if (receipt !== 'copied') {
    throw new Error('Mac 클립보드에 이미지를 복사하지 못했습니다. PNG 파일과 Mac의 로그인 상태를 확인해 주세요.')
  }
  if (!autoPaste) return { status: 'copied', message: `${copied} ${manual}` }
  switch (action) {
    case 'posted':
      return { status: 'pasted', message: 'T3 Code에 붙여넣기 명령을 보냈습니다. 첨부된 이미지를 확인한 뒤 직접 전송하세요.' }
    case 'permission':
      return { status: 'copied', message: `${copied} 자동 붙여넣기에는 Mac 손쉬운 사용 권한이 필요합니다. ${manual}` }
    case 'focus':
      return { status: 'copied', message: `${copied} 채팅 입력창의 포커스를 확인하지 못했습니다. ${manual}` }
    case 'changed':
      return { status: 'copied', message: '이미지를 복사한 뒤 클립보드가 바뀌어 붙여넣지 않았습니다. 이미지를 다시 첨부해 주세요.' }
    default:
      return { status: 'copied', message: `${copied} 자동 붙여넣기 결과를 확인하지 못했습니다. T3 Code에 이미지가 없으면 ⌘V로 붙여넣으세요.` }
  }
}

async function run(pngBuffer, autoPaste) {
  // 이미지는 표준 입력으로만 전달한다. 임시 파일, 셸, 명령행 크기 제한을 피한다.
  const output = await new Promise((resolve, reject) => {
    const child = childProcess.execFile(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', script, autoPaste ? 'paste' : 'copy'],
      { timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 4096 },
      (error, stdout) => {
        // 복사 직후의 응답은 이후 접근성 조회가 지연되거나 실패해도 유효하다.
        if (error?.code === 'ENOENT') return reject(new Error('이미지 복사에는 macOS의 osascript가 필요합니다.'))
        resolve(stdout ?? '')
      },
    )
    // 프로세스가 입력 도중 종료되면 EPIPE가 발생할 수 있다. 완료 콜백에서 응답을 판정한다.
    child.stdin.on('error', () => {})
    child.stdin.end(pngBuffer)
  })
  return result(output, autoPaste)
}

let pending = Promise.resolve()

export async function paste(pngBuffer, { autoPaste = false } = {}) {
  if (!Buffer.isBuffer(pngBuffer) || !pngBuffer.subarray(0, pngSignature.length).equals(pngSignature) ||
      !pngBuffer.subarray(-pngEnd.length).equals(pngEnd)) {
    throw new Error('PNG 이미지를 선택해 주세요.')
  }
  // 이전 요청이 복사와 붙여넣기를 마치기 전에 다음 요청이 클립보드를 덮어쓰지 않도록 한다.
  const job = pending.then(() => run(pngBuffer, autoPaste === true))
  pending = job.catch(() => {})
  return job
}
