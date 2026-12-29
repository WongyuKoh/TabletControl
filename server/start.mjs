import { once } from 'node:events'
import { realpathSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { appWindow } from './app-window.mjs'
import { createAppUpdate } from './app-update.mjs'
import { createPairings } from './pairings.mjs'
import { paste, pasteText, listPasteTargets } from './paste.mjs'
import { defaultStorage } from './platform.mjs'
import { preview } from './preview.mjs'
import { createHandler } from './relay.mjs'
import { loadUpdates } from './updates.mjs'
import { openWeb } from './web-control.mjs'
import { createWebSessions } from './web-sessions.mjs'

const projectRoot = fileURLToPath(new URL('../', import.meta.url))

async function listen(server, port, bind) {
  server.listen(port, bind)
  await once(server, 'listening')
}

function close(server) {
  return new Promise((resolve) => {
    server.close(() => resolve())
    // 작업 영역의 롱 폴 요청이 서버 종료를 지연시키지 않게 한다.
    server.closeAllConnections()
  })
}

export async function startHost({
  desktop = process.env.TABLET_DESKTOP === '1',
  port = process.env.PORT || 4173,
  guestPort = process.env.TABLET_PORT || 4174,
  bind = process.env.TABLET_BIND || '0.0.0.0',
  origin = process.env.TABLET_ORIGIN || '',
  platform = process.platform,
  storage = defaultStorage(platform),
  root = projectRoot,
  dist = join(root, 'dist'),
  windowBridge,
  quitForUpdate,
  stageUpdate,
  checkForUpdates = process.env.TABLET_DESKTOP_UPDATE === '1',
  arch = process.arch,
  log = console.log,
  lan = bind !== '127.0.0.1',
} = {}) {
  const mac = platform === 'darwin'
  if (!mac && platform !== 'win32') throw Error(`지원하지 않는 서버 플랫폼입니다: ${platform}`)
  port = Number(port)
  guestPort = Number(guestPort)
  if (![port, guestPort].every((n) => Number.isInteger(n) && n > 0 && n < 65536) || port === guestPort)
    throw Error('서로 다른 유효한 포트가 필요합니다.')
  const trusted = origin && URL.parse(origin)
  if (origin && (trusted?.protocol !== 'https:' || trusted.origin !== origin))
    throw Error('TABLET_ORIGIN에는 경로 없이 https://호스트 이름만 입력하세요.')

  const { chooseApp, listWindows, openMac, openApp } = mac
    ? await import('./mac-control.mjs')
    : await import('./win-control.mjs')
  const swiftInput = desktop && mac && !windowBridge ? new PassThrough() : undefined
  const bridge = desktop ? (windowBridge ?? (swiftInput && appWindow(swiftInput))) : undefined
  const displays = bridge
    ? { appWindow: bridge }
    : mac
      ? await import('./monitor.mjs')
      : await import('./win-monitor.mjs')
  // 별도로 실행한 웹 서버와 데스크톱 앱이 같은 Chrome 프로필을 열지 않도록 분리한다.
  const sessions = createWebSessions(
    process.env.TABLET_WEB_SESSION_DIR || join(storage, 'WebSessions', String(port)),
    { platform },
  )
  const pairings = createPairings(
    process.env.TABLET_PAIRING_DIR || join(storage, 'Pairings', port + '-' + guestPort),
  )
  const appUpdate =
    desktop && checkForUpdates
      ? createAppUpdate({
          root,
          platform,
          arch,
          quit:
            quitForUpdate ??
            (mac && !windowBridge ? () => process.stdout.write('TabletControl QuitForUpdate\n') : undefined),
          stageUpdate,
          log,
        })
      : undefined
  const handler = createHandler({
    dist,
    pairings,
    updates: loadUpdates(root, desktop),
    appUpdate,
    paste: (bytes, options) => paste(bytes, { ...options, platform }),
    pasteText: (text, options) => pasteText(text, { ...options, platform }),
    listPasteTargets: () => listPasteTargets({ platform }),
    preview: (spec, ports) => preview(spec, ports, platform),
    guestPort,
    origin,
    platform,
    controllers: {
      openWeb: (spec, ports) => openWeb(spec, ports, undefined, sessions, platform),
      clearWebSession: sessions.clear,
      openMac,
      listWindows,
      chooseApp,
      openApp,
    },
    displays,
    lan,
  })
  const host = createServer(handler)
  const guest = createServer(handler)
  let stopping
  function stop() {
    // Chrome이 쿠키와 사이트 데이터를 기록하고 프로필 잠금을 해제할 때까지 기다린다.
    if (!stopping) {
      appUpdate?.stop()
      if (swiftInput) {
        process.stdin.unpipe(swiftInput)
        swiftInput.end()
      }
      stopping = Promise.all([close(host), close(guest), handler.shutdown(), sessions.shutdown()]).then(
        () => undefined,
      )
    }
    return stopping
  }
  try {
    if (swiftInput) process.stdin.pipe(swiftInput)
    await listen(guest, guestPort, bind)
    await listen(host, port, '127.0.0.1')
    if (appUpdate) void appUpdate.check()
    const name = mac ? 'Mac' : 'Windows'
    log(
      `TabletControl ${name}  http://localhost:${port}\n태블릿 전용 포트 ${guestPort}` +
        (pairings.size ? ' · 등록한 태블릿의 연결을 기다립니다.' : ` · ${name}에서 기기 연결을 켜세요.`),
    )
    return { port, guestPort, handler, stop, appUpdate }
  } catch (error) {
    await stop()
    throw error
  }
}

function invokedDirectly(entry) {
  if (!entry) return false
  if (pathToFileURL(entry).href === import.meta.url) return true
  // 바로가기나 대소문자가 다른 경로로 실행해도 Node가 해석한 실제 경로를 비교한다.
  try {
    return pathToFileURL(realpathSync(entry)).href === import.meta.url
  } catch {
    return false
  }
}

if (invokedDirectly(process.argv[1])) {
  const started = startHost()
  let stopping = false
  async function stopCLI() {
    if (stopping) return
    stopping = true
    setTimeout(() => process.exit(0), 5000).unref()
    const host = await started.catch(() => {})
    await host?.stop()
    process.exit(0)
  }
  function fail(error) {
    console.error(
      error.code === 'EADDRINUSE' ? '포트가 사용 중입니다. PORT와 TABLET_PORT를 확인하세요.' : error.message,
    )
    process.exit(1)
  }
  process.on('SIGINT', () => stopCLI().catch(fail))
  process.on('SIGTERM', () => stopCLI().catch(fail))
  started.catch(fail)
}
