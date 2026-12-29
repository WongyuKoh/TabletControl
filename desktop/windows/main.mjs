import { app, BrowserWindow, dialog, ipcMain, screen, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createDisplayBridge, editorMinimum } from './displays.mjs'
import { launchWindowsInstaller } from './update.mjs'
import {
  isGuestResource,
  isSameWebOrigin,
  parseInvitation,
  redactInvitationWarning,
  verifyInvitation,
} from './invitation.mjs'

const name = 'TabletControl'
const port = 4175
const guestPort = 4176
const editor = new URL(`http://127.0.0.1:${port}/`)
const safePreferences = { nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false }
const shuttingDown = new AbortController()
const guests = new Set()
let editorWindow, hostStart, pendingUpdate
let ready = false
let quitAllowed = false

function lockNavigation(win, origin, allowPopups = false) {
  const contents = win.webContents
  function navigate(details) {
    if (!isSameWebOrigin(details.url, origin)) details.preventDefault()
  }
  contents.on('will-frame-navigate', navigate)
  contents.on('will-redirect', navigate)
  contents.setWindowOpenHandler(({ url }) => {
    if (!allowPopups || shuttingDown.signal.aborted || !isSameWebOrigin(url, origin))
      return { action: 'deny' }
    return {
      action: 'allow',
      overrideBrowserWindowOptions: { webPreferences: safePreferences },
      createWindow: ({ webContents }) => {
        const child = new BrowserWindow({ webContents, title: name })
        lockNavigation(child, origin)
        return child.webContents
      },
    }
  })
  contents.on('will-prevent-unload', (event) => {
    if (shuttingDown.signal.aborted) event.preventDefault()
  })
  win.on('page-title-updated', (event) => event.preventDefault())
}

async function loadPage(win, url) {
  const contents = win.webContents
  let status
  const record = (_event, _url, code) => {
    status = code
  }
  contents.once('did-navigate', record)
  let timer
  try {
    await Promise.race([
      win.loadURL(url),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('페이지가 응답하지 않습니다.'))
          if (!contents.isDestroyed()) contents.stop()
        }, 15000)
      }),
    ])
    if (status !== 200) throw new Error('페이지를 열지 못했습니다.')
  } finally {
    clearTimeout(timer)
    if (!contents.isDestroyed()) contents.off('did-navigate', record)
  }
}

function createGuestSession(origin) {
  const partition = session.fromPartition(`invitation-${randomUUID()}`, { cache: false })
  partition.webRequest.onBeforeRequest(({ url }, respond) =>
    respond({ cancel: !isGuestResource(url, origin) }),
  )
  partition.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  partition.setPermissionCheckHandler(() => false)
  return partition
}

function disposeGuest(guest) {
  guest.disposal ??= Promise.resolve()
    .then(async () => {
      if (guest.win && !guest.win.isDestroyed()) guest.win.destroy()
      guest.partition.webRequest.onBeforeRequest((_details, respond) => respond({ cancel: true }))
      await Promise.allSettled([guest.partition.closeAllConnections(), guest.partition.clearData()])
    })
    .catch(() => {}) // 세션이 이미 내려가도 앱 종료를 막지 않는다.
    .finally(() => guests.delete(guest))
  return guest.disposal
}

async function joinInvitation(event, address) {
  const frame = event.senderFrame
  if (
    !ready ||
    shuttingDown.signal.aborted ||
    event.sender !== editorWindow.webContents ||
    !frame ||
    frame !== event.sender.mainFrame ||
    !isSameWebOrigin(frame.url, editor.origin)
  ) {
    throw new Error('TabletControl의 관리 화면에서만 참여할 수 있습니다.')
  }
  const invitation = parseInvitation(address)
  const guest = { partition: createGuestSession(invitation.origin) }
  guests.add(guest)
  const invalid = '유효한 참여자 초대 링크가 아닙니다. 공유 상태를 확인하거나 새 초대를 요청하세요.'
  try {
    const signal = AbortSignal.any([shuttingDown.signal, AbortSignal.timeout(6000)])
    const valid = await verifyInvitation(invitation, guest.partition.fetch.bind(guest.partition), signal)
    if (!valid || shuttingDown.signal.aborted) throw new Error(invalid)
    const win = (guest.win = new BrowserWindow({
      title: `${name} · 참여자`,
      width: 1100,
      height: 760,
      show: false,
      webPreferences: { ...safePreferences, session: guest.partition, devTools: false },
    }))
    lockNavigation(win, invitation.origin)
    win.webContents.on('will-prevent-unload', (event) => event.preventDefault())
    win.once('closed', () => {
      void disposeGuest(guest)
    })
    await loadPage(win, invitation.href)
    if (shuttingDown.signal.aborted || win.isDestroyed()) throw new Error()
    win.show()
    return true
  } catch (error) {
    await disposeGuest(guest)
    // Electron의 탐색 예외에 주소와 키가 포함될 수 있어 IPC로 그대로 돌려보내지 않는다.
    throw new Error(
      error?.message === invalid
        ? invalid
        : '참여자 화면을 열지 못했습니다. 초대 링크와 연결 상태를 확인하세요.',
    )
  }
}

function startServer(windowBridge) {
  hostStart ??= (async () => {
    const root = app.isPackaged ? join(process.resourcesPath, 'app-runtime') : process.cwd()
    const { startHost } = await import(pathToFileURL(join(root, 'server/start.mjs')).href)
    const host = await startHost({
      desktop: true,
      windowBridge,
      port,
      guestPort,
      checkForUpdates: app.isPackaged,
      quitForUpdate: () => app.quit(),
      stageUpdate: (context) => {
        pendingUpdate = context
      },
    })
    if (host.port !== port || host.guestPort !== guestPort) {
      await host.stop()
      throw new Error('데스크톱 서버 포트가 일치하지 않습니다.')
    }
    return host
  })().catch((error) => {
    hostStart = undefined
    throw error
  })
  return hostStart
}

async function openEditor(win, bridge) {
  while (!shuttingDown.signal.aborted) {
    win.setTitle(`${name} · 서버 시작 중…`)
    try {
      await startServer(bridge)
      if (shuttingDown.signal.aborted) return
      await loadPage(win, editor.href)
      if (shuttingDown.signal.aborted) return
      ready = true
      win.setTitle(name)
      return
    } catch (error) {
      if (shuttingDown.signal.aborted) return
      win.setTitle(`${name} · 시작 실패`)
      const { response } = await dialog.showMessageBox(win, {
        type: 'error',
        title: name,
        message: 'TabletControl 편집기를 열지 못했습니다.',
        detail:
          error?.code === 'EADDRINUSE'
            ? `다른 앱이 ${port} 또는 ${guestPort} 포트를 사용 중입니다. 해당 앱을 닫고 다시 시도하세요.`
            : '앱 서버가 시작되지 않았거나 응답하지 않습니다.',
        buttons: ['다시 시도', '앱 종료'],
        defaultId: 0,
        cancelId: 1,
        signal: shuttingDown.signal,
      })
      if (response !== 0 || shuttingDown.signal.aborted) {
        if (!shuttingDown.signal.aborted) app.quit()
        return
      }
    }
  }
}

async function flushEditor() {
  let timer
  try {
    const contents = editorWindow?.webContents
    if (!ready || !contents || contents.isDestroyed() || !isSameWebOrigin(contents.getURL(), editor.origin))
      return
    await Promise.race([
      contents.executeJavaScript('window.tabletControlFlush?.()'),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 2000)
      }),
    ])
  } catch {
    /* 렌더러가 응답하지 않아도 서버는 종료한다. */
  } finally {
    clearTimeout(timer)
  }
}

async function shutdown() {
  try {
    await flushEditor()
    const host = await hostStart
    await host?.stop()
  } catch {
    console.error('TabletControl 앱 서버를 정상 종료하지 못했습니다.')
  } finally {
    await Promise.allSettled([...guests].map(disposeGuest))
    if (pendingUpdate) {
      const installer = pendingUpdate.archivePath
      pendingUpdate = undefined
      try {
        await launchWindowsInstaller(installer)
      } catch {
        console.error('TabletControl 업데이트 설치 프로그램을 시작하지 못했습니다.')
      }
    }
    quitAllowed = true
    app.quit()
  }
}

function createEditor() {
  if (shuttingDown.signal.aborted) return
  if (process.platform === 'win32') app.setAppUserModelId('local.tabletcontrol.desktop')
  // OS에 등록된 사용자 정의 URI도 기본 브라우저나 다른 앱으로 전달하지 않는다.
  session.defaultSession.setPermissionRequestHandler((_contents, permission, respond) =>
    respond(permission !== 'openExternal'),
  )
  editorWindow = new BrowserWindow({
    title: name,
    width: 1280,
    height: 820,
    minWidth: editorMinimum.width,
    minHeight: editorMinimum.height,
    webPreferences: { ...safePreferences, preload: fileURLToPath(new URL('./preload.mjs', import.meta.url)) },
  })
  lockNavigation(editorWindow, editor.origin, true)
  editorWindow.on('close', (event) => {
    if (quitAllowed) return
    event.preventDefault()
    if (!shuttingDown.signal.aborted) app.quit()
  })
  // Windows 로그오프/종료에서는 before-quit 이벤트가 자동으로 발생하지 않는다.
  editorWindow.on('session-end', () => app.quit())
  ipcMain.handle('tabletcontrol:join-invitation', joinInvitation)
  const bridge = createDisplayBridge(screen, () => editorWindow)
  return openEditor(editorWindow, bridge)
}

app.setName(name)
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  const emitWarning = process.emitWarning
  process.emitWarning = (warning, ...args) =>
    emitWarning.call(process, redactInvitationWarning(warning, args[0]), ...args)
  app.on('second-instance', () => {
    if (!editorWindow || editorWindow.isDestroyed() || shuttingDown.signal.aborted) return
    if (editorWindow.isMinimized()) editorWindow.restore()
    editorWindow.show()
    editorWindow.focus()
  })
  app.on('before-quit', (event) => {
    if (quitAllowed) return
    event.preventDefault()
    if (shuttingDown.signal.aborted) return
    shuttingDown.abort()
    void shutdown()
  })
  app
    .whenReady()
    .then(createEditor)
    .catch(() => {
      if (!shuttingDown.signal.aborted) dialog.showErrorBox(name, 'TabletControl 창을 열지 못했습니다.')
    })
}
