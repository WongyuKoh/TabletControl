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
  'Delete',
  'Home',
  'End',
  'PageUp',
  'PageDown',
])
const shortcuts = new Set(['copy', 'paste', 'cut', 'selectAll', 'undo', 'redo'])
const navigation = new Set(['back', 'forward', 'reload'])
const coordinate = (n) => Number.isFinite(n) && n >= 0 && n <= 1
const delta = (n) => Number.isFinite(n) && Math.abs(n) <= 2400
const badInput = () => new RequestError(400, '지원하지 않는 입력입니다.')
const stopped = () => new RequestError(409, '조작할 화면이 바뀌었습니다. 새 화면을 확인하세요.')

// Only pass the fields used by the selected adapter. No shortcut modifiers or arbitrary key codes.
export function parseEvent(event, kind) {
  if (!event || typeof event !== 'object') throw badInput()
  const { type, x, y, dx, dy, toX, toY, duration, key, text, device } = event
  if (type === 'key' && keys.has(key)) return { type, key }
  if (type === 'shortcut' && shortcuts.has(key)) return { type, key }
  if (kind === 'web' && type === 'device' && devices.has(device)) return { type, device }
  if (
    type === 'text' &&
    typeof text === 'string' &&
    text.length > 0 &&
    text.length <= 512 &&
    !/[\u0000-\u001f\u007f-\u009f]/u.test(text)
  )
    return { type, text }
  if (((kind === 'web' || kind === 'mac') && navigation.has(type)) || (kind === 'web' && type === 'leave')) {
    if (!Object.hasOwn(event, 'type') || Object.keys(event).length !== 1) throw badInput()
    return { type }
  }
  if (kind === 'web' && type === 'closeTab' && Number.isSafeInteger(event.tab) && event.tab > 0)
    return { type, tab: event.tab }
  if (!coordinate(x) || !coordinate(y)) throw badInput()
  if (['tap', 'double', 'secondary'].includes(type) || (kind === 'web' && type === 'hover'))
    return { type, x, y }
  if (type === 'scroll' && delta(dx) && delta(dy)) return { type, x, y, dx, dy }
  if (kind === 'web' && type === 'selectText') {
    const { phase, gesture, startX, startY } = event
    if (!Number.isSafeInteger(gesture) || gesture < 1) throw badInput()
    if (phase === 'start' && coordinate(startX) && coordinate(startY))
      return { type, phase, gesture, startX, startY, x, y }
    if (phase === 'move' || phase === 'end') return { type, phase, gesture, x, y }
    throw badInput()
  }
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
    /^(?:[가-힣]|Mac |macOS |Windows\b)/.test(e.message) &&
    !/[\r\n]/.test(e.message)
  )
    message = e.message.slice(0, 200)
  return new RequestError(409, message)
}

export function createControl({
  openMac,
  openApp,
  openWeb,
  listWindows,
  leaseMs = 180000,
  platform = process.platform,
}) {
  const windowsHost = platform === 'win32'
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
    return dispose(old?.adapter)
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
      throw publicError(
        e,
        windowsHost
          ? 'Windows 창을 확인할 수 없습니다. 데스크톱이 잠금 상태인지 확인하세요.'
          : 'Mac 창을 확인할 수 없습니다. 화면 기록 권한을 확인하세요.',
        'mac',
      )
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
          ? windowsHost
            ? 'Windows 창을 열지 못했습니다. 선택한 창이 열려 있는지 확인하세요.'
            : '창을 열지 못했습니다. 화면 기록과 손쉬운 사용 권한을 확인하세요.'
          : '웹을 열지 못했습니다. localhost 또는 HTTPS 주소와 Chrome 설치 여부를 확인하세요.',
        kind,
      )
    } finally {
      if (pending === id) pending = undefined
    }
  }
  async function frame(live = false, etag) {
    const target = current
    if (!target?.confirmed) throw stopped()
    const tag = () => '"' + target.info.id + '-' + target.revision + '"'
    const stream = live && !!target.adapter.liveFrame
    // Wait outside the capture lock. A slow viewer must not block a device change or a full-size capture.
    let preview
    if (stream && !target.switching && !target.reading) {
      const info = target.info
      try {
        preview = await target.adapter.liveFrame(etag === tag() ? target.bytes : undefined)
      } catch (e) {
        throw publicError(e, '웹 화면을 읽지 못했습니다.', info.kind)
      }
      if (current !== target) throw stopped()
      if (info !== target.info || target.switching) preview = undefined
    }
    // 기기 전환이나 페이지 이동을 요청한 뒤 시작한 캡처는 새 화면을 기다린다.
    while (target.switching) {
      await target.switching
      if (target !== current) throw stopped()
    }
    try {
      // Only full captures take the lock. A freeze request must never join a motion preview.
      if (!preview && !target.reading) {
        target.reading = Promise.resolve(target.adapter.frame()).finally(() => {
          target.reading = undefined
        })
      }
      const bytes = preview ?? (await target.reading)
      if (current !== target) throw stopped()
      const limit = target.info.kind === 'web' ? 24 : 15
      if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > limit * 1024 * 1024) throw Error()
      // 파일 선택 요청은 사이트 화면의 픽셀이 바뀌지 않아도 전달해야 한다.
      const web = target.adapter.webState
      if (!target.bytes?.equals(bytes) || target.web !== web) target.revision++
      target.web = web
      target.bytes = bytes
      return {
        bytes,
        etag: tag(),
        type: bytes[0] === 0x89 ? 'image/png' : 'image/jpeg',
        info: target.info,
        web,
        stream,
      }
    } catch (e) {
      const host = windowsHost ? 'Windows' : 'Mac'
      throw publicError(
        e,
        `화면을 읽지 못했습니다. ${host}에서 창이 열려 있는지 확인하세요.`,
        target.info.kind,
      )
    }
  }
  async function input(data, files) {
    const target = current
    if (!target?.confirmed || data?.id !== target.info.id) throw stopped()
    if (target.info.viewOnly) throw new RequestError(403, '보기 전용 창은 조작할 수 없습니다.')
    if (files && (!target.adapter.chooseFiles || target.info.kind !== 'web')) throw badInput()
    const event = files ? { type: 'files' } : parseEvent(data.event, target.info.kind)
    if (target.waiting >= 6) throw new RequestError(429, '이전 동작이 끝나면 다시 조작하세요.')
    target.waiting++
    const resize = event.type === 'device'
    const switching = resize || (target.info.kind === 'web' && navigation.has(event.type))
    const task = target.queue.then(async () => {
      // Chrome은 원본 캡처 도중 페이지가 바뀌면 응답을 잃을 수 있다. 일반 입력은 캡처와 병행한다.
      if (switching && target.reading) await target.reading.catch(() => {})
      if (target !== current) throw stopped()
      if (files) return target.adapter.chooseFiles(data.chooser, files)
      // 입력을 기다리는 사이 탭이 바뀌면 이전 화면의 좌표나 키를 새 탭에 전달하지 않는다.
      if (
        target.info.kind === 'web' &&
        data.tab !== undefined &&
        data.tab !== (target.adapter.webState?.tab ?? 0)
      )
        throw new RequestError(409, '조작할 탭이 바뀌었습니다. 새 화면을 확인하세요.')
      if (resize && event.device === target.info.device) return
      if (target.info.kind === 'web' && Number.isSafeInteger(data.client))
        await target.adapter.input(event, data.client)
      else await target.adapter.input(event)
      if (switching) {
        if (target !== current) throw stopped()
        // 대기 중이던 이전 화면의 미리보기를 버리고 픽셀이 같아도 새 ETag를 보낸다.
        target.info = { ...target.info, device: resize ? event.device : target.info.device }
        target.bytes = undefined
      }
    })
    const done = task.catch(() => {})
    target.queue = done
    if (switching) target.switching = done
    try {
      await task
    } catch (e) {
      throw publicError(e, '입력을 전달하지 못했습니다. 조작할 화면을 확인하세요.', target.info.kind)
    } finally {
      if (target.switching === done) target.switching = undefined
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
