import childProcess from 'node:child_process'
import { win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./clipboard.ps1', import.meta.url))
const MiB = 1024 * 1024
export const maxWindowsPngSize = 20 * MiB
const sequence = /^\d{1,10}$/

function run(action, data, since) {
  const powershell = win32.join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  )
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-STA',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    script,
    action,
    ...(since === undefined ? [] : [since]),
  ]
  return new Promise((resolve, reject) => {
    const child = childProcess.execFile(
      powershell,
      args,
      {
        windowsHide: true,
        shell: false,
        timeout: 12000,
        encoding: 'utf8',
        maxBuffer: action === 'read' ? 28 * MiB : 4096,
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    )
    // 이미지와 텍스트는 내용·크기와 무관하게 표준 입력으로만 보낸다.
    child.stdin.on('error', () => {})
    child.stdin.end(data)
  })
}

export function writeWindowsClipboard(kind, data) {
  return run(kind === 'text' ? 'copy-text' : 'copy-png', data)
}

export async function readWindowsClipboard(since) {
  const mark = since === 'mark' || (typeof since === 'string' && sequence.test(since)) ? since : 'read'
  const { change, text, png } = JSON.parse(await run('read', undefined, mark))
  if (typeof change !== 'string' || !sequence.test(change))
    throw Error('Windows 클립보드 응답을 읽지 못했습니다.')
  return { change, ...(typeof text === 'string' && { text }), ...(typeof png === 'string' && { png }) }
}
