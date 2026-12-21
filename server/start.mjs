import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { createHandler } from './relay.mjs'
import { paste, pasteText, listPasteTargets } from './paste.mjs'
import { preview } from './preview.mjs'
import { openWeb } from './web-control.mjs'
import { openMac, listWindows, chooseApp, openApp } from './mac-control.mjs'
import { openDisplay, listDisplays } from './monitor.mjs'
import { appWindow } from './app-window.mjs'

const port = Number(process.env.PORT || 4173),
  guestPort = Number(process.env.TABLET_PORT || 4174)
if (![port, guestPort].every((n) => Number.isInteger(n) && n > 0 && n < 65536) || port === guestPort)
  throw Error('서로 다른 유효한 포트가 필요합니다.')
const origin = process.env.TABLET_ORIGIN || ''
if (origin && (new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin))
  throw Error('TABLET_ORIGIN에는 경로 없이 https://호스트 이름만 입력하세요.')
const dist = fileURLToPath(new URL('../dist/', import.meta.url))
const bind = process.env.TABLET_BIND || '0.0.0.0'
const handler = createHandler({
  dist,
  paste,
  pasteText,
  listPasteTargets,
  preview,
  guestPort,
  origin,
  controllers: { openWeb, openMac, listWindows, chooseApp, openApp },
  displays: process.env.TABLET_DESKTOP === '1' ? { appWindow: appWindow() } : { listDisplays, openDisplay },
  lan: bind !== '127.0.0.1',
})
const host = createServer(handler)
const guest = createServer(handler)
for (const server of [host, guest])
  server.on('error', (error) => {
    console.error(
      error.code === 'EADDRINUSE' ? '포트가 사용 중입니다. PORT와 TABLET_PORT를 확인하세요.' : error.message,
    )
    process.exit(1)
  })
guest.listen(guestPort, bind, () => {
  host.listen(port, '127.0.0.1', () =>
    console.log(
      'TabletControl Mac  http://localhost:' +
        port +
        '\n태블릿 전용 포트 ' +
        guestPort +
        ' · Mac에서 기기 연결을 켜세요.',
    ),
  )
})
