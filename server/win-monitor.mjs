import { fileURLToPath } from 'node:url'
import { helperError, requireWindows, runHelper, startHelper } from './windows/helper.mjs'

const script = fileURLToPath(new URL('./windows/TabletControl.ps1', import.meta.url))
const maxImage = 20 * 1024 * 1024
const errors = {
  desktop: '잠금 화면을 해제하거나 Windows에 로그인한 뒤 서버를 다시 확인하세요.',
  missing: '선택한 모니터를 찾을 수 없습니다. 목록을 새로 고친 뒤 다시 선택하세요.',
  changed: '선택한 모니터에 표시 창을 맞출 수 없습니다. 모니터를 다시 선택하세요.',
  image: '모니터에 표시할 JPEG 또는 PNG 이미지를 읽을 수 없습니다.',
  closed: '모니터 표시 창이 닫혔습니다.',
  timeout: '모니터 표시 창 응답 시간이 초과되었습니다.',
  helper: '모니터 표시 도우미와 연결할 수 없습니다. Windows PowerShell 5.1을 확인하세요.',
}
const failure = (code) => helperError(errors, code)
const helper = { script, mode: 'monitor', failure }
const supported = () => requireWindows('모니터 표시 도우미는 Windows에서만 지원됩니다.')
const validId = (id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff
const fields = ['x', 'y', 'width', 'height']
const validFrame = (frame) =>
  fields.every((key) => Number.isSafeInteger(frame?.[key])) && frame.width > 0 && frame.height > 0

async function readDisplays() {
  const { displays } = await runHelper(helper, 'list')
  if (!Array.isArray(displays)) throw failure('helper')
  const ids = new Set()
  for (const display of displays) {
    const { id, name, frame, visibleFrame, main } = display ?? {}
    if (
      !validId(id) ||
      ids.has(id) ||
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 255 ||
      !validFrame(frame) ||
      !validFrame(visibleFrame) ||
      typeof main !== 'boolean'
    )
      throw failure('helper')
    ids.add(id)
  }
  return displays
}

export async function listDisplays() {
  supported()
  return (await readDisplays()).map(({ id, name, frame: { x, y, width, height }, main }) => ({
    id,
    name,
    x,
    y,
    width,
    height,
    main,
  }))
}

export async function openDisplay({ id, onClose } = {}) {
  supported()
  if (!validId(id)) throw failure('missing')
  const screen = (await readDisplays()).find((candidate) => candidate.id === id)
  if (!screen) throw failure('missing')
  let opened = false
  const child = startHelper(helper, ['-DisplayId', String(id)], {
    onExit() {
      if (opened && typeof onClose === 'function') onClose()
    },
  })
  try {
    await child.request('open', {
      decode(reply) {
        if (reply.id !== id || fields.some((key) => reply.frame?.[key] !== screen.visibleFrame[key]))
          throw failure('changed')
        opened = true
      },
    })
    if (child.stopped) throw failure('closed')
  } catch (error) {
    await child.close()
    throw error
  }

  let tail = Promise.resolve()
  function enqueue(op, bytes) {
    const task = tail.then(() =>
      child.request(op, {
        write(stream) {
          const header = Buffer.alloc(4)
          header.writeUInt32BE(bytes?.length ?? 0)
          stream.write(header)
          if (bytes) stream.write(bytes)
        },
      }),
    )
    tail = task.catch(() => {})
    return task
  }
  return {
    async show(bytes) {
      if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > maxImage) throw failure('image')
      await enqueue('show', bytes)
    },
    async clear() {
      await enqueue('clear')
    },
    close: child.close,
  }
}
