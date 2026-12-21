import { randomUUID } from 'node:crypto'
import { RequestError } from './control.mjs'

const changed = () => new RequestError(409, '표시할 모니터가 바뀌었습니다. 화면 설정을 확인하세요.')
const unavailable = (err) =>
  new RequestError(
    503,
    /^(?:[가-힣]|Mac |macOS )/.test(err?.message) && !err.message.includes('\n')
      ? err.message.slice(0, 200)
      : '모니터를 열지 못했습니다. 디스플레이 연결과 Xcode 명령줄 도구를 확인하세요.',
  )

// A single latest image is shared by local readers. Wake them on clear/stop as well as on a new image.
function appFrames() {
  let image,
    revision = 0
  const waiting = new Set()
  function publish(next) {
    image = next
    revision++
    for (const wake of waiting) wake()
  }
  return {
    publish,
    async read(tag, res) {
      if (tag === `"${revision}"` && !res.destroyed) {
        await new Promise((resolve) => {
          function done() {
            clearTimeout(timer)
            waiting.delete(done)
            res.off('close', done)
            resolve()
          }
          const timer = setTimeout(done, 1000)
          waiting.add(done)
          res.once('close', done)
        })
      }
      return { etag: `"${revision}"`, image }
    },
  }
}

// The monitor is an output only. Its images never replace the interactive frame or touch the clipboard.
export function createDisplay({ listDisplays, openDisplay, appWindow, idleMs = 8000 } = {}) {
  let current, opening
  function info() {
    if (!current || !appWindow) return current?.info
    const screen = appWindow.screen ?? { id: 0, name: 'TabletControl' }
    return { ...screen, ...current.info }
  }
  function startApp() {
    if (!appWindow || current) return
    current = { serial: 0, info: { session: randomUUID() }, frames: appFrames() }
  }
  async function readApp(session, tag, res) {
    const target = current
    if (!target?.frames || target.info.session !== session) throw changed()
    const frame = await target.frames.read(tag, res)
    if (target !== current) throw changed()
    return frame
  }
  async function list() {
    try {
      return appWindow ? appWindow.listDisplays() : await listDisplays()
    } catch (e) {
      throw unavailable(e)
    }
  }
  async function dispose(target) {
    if (!target) return
    clearTimeout(target.timer)
    target.next = undefined
    target.frames?.publish()
    try {
      await target.window?.close()
    } catch {
      /* Already closed by the user. */
    }
  }
  function stop(session) {
    if (session !== undefined && session !== current?.info.session) throw changed()
    const old = current
    current = opening = undefined
    return dispose(old)
  }
  async function open(id, connected = true) {
    if (!Number.isSafeInteger(id) || id < 1) throw new RequestError(400, '표시할 모니터를 선택하세요.')
    if (opening) throw new RequestError(409, '다른 모니터를 여는 중입니다.')
    if (info()?.id === id) return info()
    const next = { serial: 0, closed: false }
    opening = next
    try {
      const screen = (await list()).find((d) => d.id === id)
      if (opening !== next) throw changed()
      if (!screen) throw new RequestError(409, '연결된 모니터에서 다시 선택하세요.')
      if (appWindow) {
        // Moving the same window preserves the sender, latest frame, pause state and session.
        await appWindow.move(id)
        if (opening !== next) throw changed()
        if (connected) startApp()
        return info()
      }
      next.info = { id, name: screen.name, session: randomUUID() }
      next.window = await openDisplay({
        id,
        onClose() {
          next.closed = true
          clearTimeout(next.timer)
          if (current === next) current = undefined
        },
      })
      if (next.closed || opening !== next) throw changed()
      const old = current
      current = next
      void dispose(old)
      return next.info
    } catch (e) {
      await dispose(next)
      if (e instanceof RequestError) throw e
      throw unavailable(e)
    } finally {
      if (opening === next) opening = undefined
    }
  }

  // At most one write and the newest pending frame are retained, even on a slow display.
  async function draw(target, bytes) {
    target.next = { bytes }
    if (target.writing) return
    target.writing = true
    try {
      while (current === target && target.next) {
        const frame = target.next
        target.next = undefined
        if (frame.bytes) await target.window.show(frame.bytes)
        else await target.window.clear()
      }
    } catch {
      if (current === target) void stop()
    } finally {
      target.writing = false
    }
  }
  function clear(target, reserve) {
    clearTimeout(target.timer)
    target.source = reserve
    target.serial++
    if (target.hasImage) {
      if (target.frames) target.frames.publish()
      else void draw(target)
    }
    target.hasImage = false
    if (reserve) keep(target)
  }
  function keep(target) {
    clearTimeout(target.timer)
    target.timer = setTimeout(() => {
      if (current === target) clear(target)
    }, idleMs)
    target.timer.unref()
  }
  function ticket(headers) {
    const target = current
    const source = headers['x-display-source']
    const sequence = Number(headers['x-display-sequence'])
    if (
      !target ||
      headers['x-display-session'] !== target.info.session ||
      !/^[a-f0-9]{32}$/.test(source ?? '') ||
      !Number.isSafeInteger(sequence) ||
      sequence < 1
    )
      return
    if (target.source && target.source !== source) return
    if (target.lastSource === source && sequence <= target.lastSequence) return
    // Reject an old request that completes after a pause, monitor switch or new frame.
    const serial = target.serial
    return function send(mode, image) {
      if (
        target !== current ||
        serial !== target.serial ||
        (target.source && target.source !== source) ||
        (target.lastSource === source && sequence <= target.lastSequence)
      )
        return false
      if (mode === 'keep' && !target.hasImage) return false
      target.lastSource = source
      target.lastSequence = sequence
      if (!image && mode !== 'keep') {
        // Only an explicit release or an expired lease lets another tablet tab take over.
        clear(target, mode === 'release' ? undefined : source)
        return true
      }
      target.source = source
      keep(target)
      if (image) {
        target.hasImage = true
        if (target.frames) target.frames.publish(image)
        else void draw(target, image.bytes)
      }
      return true
    }
  }
  return {
    list,
    open,
    startApp,
    readApp,
    stop,
    ticket,
    get info() {
      return info()
    },
  }
}
