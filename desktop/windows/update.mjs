import { spawn } from 'node:child_process'
import { win32 } from 'node:path'

// Electron가 서버와 Chrome 세션을 정리하고 종료하기 직전에 호출한다.
// NSIS 설치 파일은 /S(무인), --updated(실행 중인 앱 종료 대기), --force-run(설치 후 재실행)으로 실행한다.
export function launchWindowsInstaller(installer, spawnImpl = spawn) {
  if (typeof installer !== 'string' || !/\.exe$/i.test(installer))
    return Promise.reject(Error('업데이트 설치 파일을 확인하지 못했습니다.'))
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawnImpl(installer, ['/S', '--updated', '--force-run'], {
        cwd: win32.dirname(installer),
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      })
    } catch (error) {
      reject(error)
      return
    }
    if (!child || typeof child.once !== 'function') {
      child?.unref?.()
      resolve()
      return
    }
    let settled = false
    function cleanup() {
      child.removeListener?.('spawn', spawned)
      child.removeListener?.('error', failed)
    }
    function spawned() {
      if (settled) return
      settled = true
      cleanup()
      child.unref?.()
      resolve()
    }
    function failed(error) {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    child.once('spawn', spawned)
    child.once('error', failed)
  })
}
