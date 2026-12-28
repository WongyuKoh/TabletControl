import { hash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open as openFile, rm, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { RequestError } from './control.mjs'

const inUse = () => new RequestError(409, '이 주소의 웹 조작을 종료한 뒤 다시 시도하세요.')
const permissions = () => new RequestError(500, '웹 로그인 저장 폴더 권한을 확인하세요.')
const sharingViolation = new Set(['EACCES', 'EPERM', 'EBUSY'])

export function localSite(url) {
  const site = typeof url === 'string' && URL.parse(url)
  if (
    site &&
    !site.username &&
    !site.password &&
    ['http:', 'https:'].includes(site.protocol) &&
    ['localhost', '127.0.0.1', '[::1]'].includes(site.hostname)
  )
    return site.origin
}

async function privateDirectory(path, windows) {
  try {
    await mkdir(path, { recursive: true, mode: 0o700 })
    const info = await lstat(path)
    if (!info.isDirectory()) throw permissions()
    if (windows) {
      // Windows의 mode와 fs.access는 ACL의 파일 생성 권한을 확인하지 못한다.
      const probe = join(path, '.write-' + randomUUID())
      const handle = await openFile(probe, 'wx')
      try {
        await handle.close()
      } finally {
        await unlink(probe)
      }
    } else if (info.uid !== process.getuid() || info.mode & 0o077) throw permissions()
  } catch (error) {
    if (windows) throw permissions()
    throw error
  }
}

async function checkProfileLock(path, windows) {
  // lstat는 POSIX의 끊어진 잠금 심볼릭 링크도 찾아낸다. Windows Chrome은 lockfile을 쓴다.
  for (const name of windows ? ['lockfile', 'SingletonLock'] : ['SingletonLock']) {
    try {
      await lstat(join(path, name))
    } catch (error) {
      if (error.code === 'ENOENT') continue
      if (windows && sharingViolation.has(error.code)) throw inUse()
      throw error
    }
    throw inUse()
  }
}

// Chrome 쿠키는 포트를 구분하지 않는다. 개발 서버마다 독립된 전용 프로필을 쓴다.
export function createWebSessions(root, { platform = process.platform } = {}) {
  const windows = platform === 'win32'
  const active = new Map()
  const temporary = new Map()
  let stopping = false

  async function directory(origin) {
    await privateDirectory(root, windows)
    const path = join(root, hash('sha256', origin))
    await privateDirectory(path, windows)
    return path
  }

  async function launch(origin, options) {
    const context = await chromium.launchPersistentContext(await directory(origin), {
      ...options,
      handleSIGTERM: false,
      handleSIGINT: false,
    })
    try {
      const cookies = temporary.get(origin)
      if (cookies?.length) await context.addCookies(cookies)
      return context
    } catch (error) {
      await context.close().catch(() => {})
      throw error
    }
  }

  async function open(origin, options) {
    if (!origin || localSite(origin) !== origin) throw new RequestError(400, '로컬 웹 주소를 확인하세요.')
    const closing = active.get(origin)?.closing
    if (closing) await closing
    if (stopping || active.has(origin)) throw inUse()
    const session = { ready: launch(origin, options) }
    active.set(origin, session)
    try {
      return { context: await session.ready, close: () => close(origin, session) }
    } catch (error) {
      active.delete(origin)
      throw error
    }
  }

  async function finish(origin, session) {
    try {
      const context = await session.ready
      // 만료일 없는 쿠키는 이 앱 실행 중에만 연결 사이에서 이어 쓴다.
      const cookies = await context.cookies().catch(() => [])
      const transient = cookies.filter((cookie) => cookie.expires === -1)
      if (transient.length) temporary.set(origin, transient)
      else temporary.delete(origin)
      await context.close()
    } finally {
      active.delete(origin)
    }
  }

  function close(origin, session) {
    session.closing ??= finish(origin, session)
    return session.closing
  }

  async function remove(origin) {
    try {
      const path = await directory(origin)
      // 같은 컴퓨터에서 별도로 실행한 서버의 Chrome 프로필도 보호한다.
      await checkProfileLock(path, windows)
      await rm(path, { recursive: true, force: true }).catch((error) => {
        if (windows && sharingViolation.has(error.code)) throw inUse()
        throw error
      })
      temporary.delete(origin)
    } finally {
      active.delete(origin)
    }
  }

  async function clear(url) {
    const origin = localSite(url)
    if (!origin) throw new RequestError(400, '로컬 웹 주소를 확인하세요.')
    const closing = active.get(origin)?.closing
    if (closing) await closing
    if (stopping || active.has(origin)) throw inUse()
    const session = { closing: remove(origin) }
    active.set(origin, session)
    await session.closing
  }

  async function shutdown() {
    stopping = true
    await Promise.allSettled([...active].map(([origin, session]) => close(origin, session)))
    temporary.clear()
  }
  return { open, clear, shutdown }
}
