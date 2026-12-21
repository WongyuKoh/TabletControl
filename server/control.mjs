import { randomUUID } from 'node:crypto'

export class RequestError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

const devices = new Set(['phone', 'tablet', 'web', 'desktop'])
const keys = new Set([
  'Enter',
  'Backspace',
  'Tab',
  'Escape',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
])
const coordinate = (n) => Number.isFinite(n) && n >= 0 && n <= 1
const delta = (n) => Number.isFinite(n) && Math.abs(n) <= 2400
const badInput = () => new RequestError(400, '지원하지 않는 입력입니다.')
const stopped = () => new RequestError(409, '조작할 화면이 바뀌었습니다. 새 화면을 확인하세요.')

// Only pass the fields used by the selected adapter. No shortcut modifiers or arbitrary key codes.
export function parseEvent(event, kind) {
  if (!event || typeof event !== 'object') throw badInput()
  const { type, x, y, dx, dy, toX, toY, duration, key, text } = event
  if (type === 'key' && keys.has(key)) return { type, key }
  if (
    type === 'text' &&
    typeof text === 'string' &&
    text.length > 0 &&
    text.length <= 512 &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(text)
  )
    return { type, text }
  if (kind === 'web' && ['back', 'forward', 'reload'].includes(type)) return { type }
  if (!coordinate(x) || !coordinate(y)) throw badInput()
  if (['tap', 'double', 'secondary'].includes(type)) return { type, x, y }
  if (type === 'scroll' && delta(dx) && delta(dy)) return { type, x, y, dx, dy }
  if (
    type === 'drag' &&
    coordinate(toX) &&
    coordinate(toY) &&
    Number.isInteger(duration) &&
    duration >= 60 &&
    duration <= 1200
  )
    return { type, x, y, toX, toY, duration }
  throw badInput()
}

function publicError(e, message, kind) {
  if (e instanceof RequestError) return e
  // Never return Playwright diagnostics, command lines or local paths to a paired browser.
  if (
    kind === 'mac' &&
    typeof e?.message === 'string' &&
    /^(?:[가-힣]|Mac |macOS )/.test(e.message) &&
    !e.message.includes('\n')
  )
    message = e.message.slice(0, 200)
  return new RequestError(409, message)
}

export function createControl({ openMac, openApp, openWeb, listWindows, leaseMs = 180000 }) {
  let current, pending, timer
  async function dispose(adapter) {
    try {
      await adapter?.close()
    } catch {
      /* Already closed or no longer running. */
    }
  }
  function stop() {
    const old = current
    current = undefined
    pending = undefined
    clearTimeout(timer)
    if (old) void dispose(old.adapter)
  }
  function renew(id) {
    if (!current || id !== current.info.id) throw stopped()
    current.confirmed = true
    clearTimeout(timer)
    timer = setTimeout(stop, leaseMs)
    timer.unref()
  }
  async function windows() {
    try {
      return await listWindows()
    } catch (e) {
      throw publicError(e, 'Mac 창을 확인할 수 없습니다. 화면 기록 권한을 확인하세요.', 'mac')
    }
  }
  async function start(spec, ports, requireConfirmation = false) {
    if (pending || current) throw new RequestError(409, '기존 조작을 종료하고 다시 시작하세요.')
    const { kind, url, device, windowId, appId, viewOnly } = spec ?? {}
    if (viewOnly !== undefined && (typeof viewOnly !== 'boolean' || kind !== 'mac' || appId)) throw badInput()
    if (kind === 'web') {
      if (!devices.has(device) || typeof url !== 'string') throw badInput()
    } else if (kind !== 'mac') throw badInput()
    else if (appId !== undefined) {
      if (windowId !== undefined || typeof appId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(appId))
        throw badInput()
    } else if (!Number.isSafeInteger(windowId) || windowId <= 0) throw badInput()
    const id = randomUUID()
    pending = id
    let adapter
    try {
      adapter =
        kind === 'web'
          ? await openWeb({ url, device }, ports)
          : appId
            ? await openApp({ appId })
            : await openMac({ windowId, ...(viewOnly && { viewOnly }) })
      if (pending !== id) throw stopped()
      const info = { kind, id, ...(viewOnly && { viewOnly }), device: kind === 'web' ? device : 'original' }
      current = { info, adapter, queue: Promise.resolve(), waiting: 0, revision: 0 }
      // A tab closed during launch cannot expose the new window or allow input.
      if (requireConfirmation) {
        timer = setTimeout(stop, 10000)
        timer.unref()
      } else renew(id)
      return info
    } catch (e) {
      await dispose(adapter)
      throw publicError(
        e,
        kind === 'mac'
          ? '창을 열지 못했습니다. 화면 기록과 손쉬운 사용 권한을 확인하세요.'
          : '웹을 열지 못했습니다. localhost 또는 HTTPS 주소와 Chrome 설치 여부를 확인하세요.',
        kind,
      )
    } finally {
      if (pending === id) pending = undefined
    }
  }
  async function frame() {
    const target = current
    if (!target?.confirmed) throw stopped()
    // Share a single capture across concurrent viewers. An unchanged frame keeps its ETag.
    if (!target.reading) {
      target.reading = (async () => {
        const bytes = await target.adapter.frame()
        if (target !== current) throw stopped()
        if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 15 * 1024 * 1024) throw Error()
        if (!target.bytes?.equals(bytes)) {
          target.bytes = bytes
          target.revision++
        }
        return {
          bytes: target.bytes,
          etag: '"' + target.info.id + '-' + target.revision + '"',
          type: 'image/jpeg',
          info: target.info,
        }
      })().finally(() => {
        target.reading = undefined
      })
    }
    try {
      const result = await target.reading
      if (current !== target) throw stopped()
      return result
    } catch (e) {
      throw publicError(e, '화면을 읽지 못했습니다. Mac에서 창이 열려 있는지 확인하세요.', target.info.kind)
    }
  }
  async function input(data) {
    const target = current
    if (!target?.confirmed || data?.id !== target.info.id) throw stopped()
    if (target.info.viewOnly) throw new RequestError(403, '보기 전용 창은 조작할 수 없습니다.')
    const event = parseEvent(data.event, target.info.kind)
    if (target.waiting >= 6) throw new RequestError(429, '이전 동작이 끝나면 다시 조작하세요.')
    target.waiting++
    const task = target.queue.then(async () => {
      if (target !== current) throw stopped()
      await target.adapter.input(event)
    })
    target.queue = task.catch(() => {})
    try {
      await task
    } catch (e) {
      throw publicError(e, '입력을 전달하지 못했습니다. 조작할 화면을 확인하세요.', target.info.kind)
    } finally {
      target.waiting--
    }
  }
  return {
    start,
    stop,
    windows,
    renew,
    input,
    frame,
    get info() {
      return current?.confirmed ? current.info : undefined
    },
    get pending() {
      return !!pending || (!!current && !current.confirmed)
    },
  }
}
