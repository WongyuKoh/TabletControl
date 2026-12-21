import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'

// Only the bundled server has this private pipe to the Mac app. Images stay on the local HTTP connection.
export function appWindow(input = process.stdin, output = process.stdout) {
  let displays = []
  let current
  let pending
  const failed = () => new Error('TabletControl 창의 위치를 확인하지 못했습니다. 다시 시도하세요.')

  function finish(error) {
    if (!pending) return
    clearTimeout(pending.timer)
    if (error) pending.reject(error)
    else pending.resolve()
    pending = undefined
  }

  const lines = createInterface({ input })
  lines.on('close', () => finish(failed()))
  lines.on('line', (line) => {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (!Array.isArray(message?.displays)) return
    displays = message.displays.map((screen, _, screens) => {
      const duplicate = screens.some((other) => other.name === screen.name && other.id !== screen.id)
      const name = duplicate ? screen.name + ' · ' + screen.id : screen.name
      return { ...screen, name, current: screen.id === message.id }
    })
    current = displays.find((screen) => screen.current)
    if (!pending || message.request !== pending.request) return
    if (message.error === 'fullscreen') finish(new Error('전체 화면을 종료한 뒤 앱 창을 옮겨 주세요.'))
    else if (message.error === 'missing')
      finish(new Error('선택한 모니터를 찾을 수 없습니다. 목록을 새로 고쳐 주세요.'))
    else if (message.error || current?.id !== pending.id) finish(failed())
    else finish()
  })

  return {
    listDisplays: () => displays,
    get screen() {
      return current && { id: current.id, name: current.name }
    },
    async move(id) {
      if (pending) throw new Error('다른 모니터로 앱 창을 옮기는 중입니다.')
      if (current?.id === id) return
      const request = randomUUID()
      const { promise, resolve, reject } = Promise.withResolvers()
      const timer = setTimeout(() => finish(failed()), 5000)
      pending = { request, id, resolve, reject, timer }
      output.write('TabletControl Move ' + JSON.stringify({ request, id }) + '\n', (error) => {
        if (error && pending?.request === request) finish(failed())
      })
      return promise
    },
  }
}
