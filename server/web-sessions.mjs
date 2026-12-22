import { hash } from 'node:crypto'
import { lstat, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { RequestError } from './control.mjs'

const inUse = () => new RequestError(409, '이 주소의 웹 조작을 종료한 뒤 다시 시도하세요.')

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

async function privateDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const info = await lstat(path)
  if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o077)
    throw new RequestError(500, '웹 로그인 저장 폴더 권한을 확인하세요.')
}

// Chrome 쿠키는 포트를 구분하지 않는다. 개발 서버마다 독립된 전용 프로필을 쓴다.
export function createWebSessions(root) {
  const active = new Map()
  const temporary = new Map()
  let stopping = false

  async function directory(origin) {
    await privateDirectory(root)
    const path = join(root, hash('sha256', origin))
    await privateDirectory(path)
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
      // 같은 Mac에서 별도로 실행한 서버의 Chrome 프로필도 보호한다.
      const lock = await lstat(join(path, 'SingletonLock')).catch((error) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (lock) throw inUse()
      await rm(path, { recursive: true, force: true })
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
