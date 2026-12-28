import { execFile } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'
import { parseEvent, RequestError } from './control.mjs'
import { filePicker, interceptTabs } from './web-dialogs.mjs'
import { deviceOptions, previewSpec } from './preview.mjs'
import { localSite } from './web-sessions.mjs'
import { readWindowsClipboard } from './windows/clipboard.mjs'

const navigation = { waitUntil: 'domcontentloaded', timeout: 12000 }

function webSpec(input, blockedPorts, host) {
  try {
    const spec = previewSpec(input, blockedPorts, true)
    const target = new URL(spec.url)
    const port = Number(target.port || (target.protocol === 'https:' ? 443 : 80))
    if (!blockedPorts.includes(port)) return { ...spec, target, port }
  } catch {
    // URL 파싱 오류에 주소나 로그인 정보가 포함될 수 있다.
  }
  throw Error(`${host}에서 실행 중인 localhost 웹 주소와 기기를 확인하세요.`)
}

async function isolate(page, cdp, origin) {
  const policy = [
    'sandbox allow-scripts allow-same-origin allow-forms',
    "object-src 'none'",
    "frame-src 'self'",
    "form-action 'self'",
    `connect-src 'self' blob: data: ${origin.replace(/^http/, 'ws')}`,
  ].join('; ')
  // Playwright의 route는 첫 요청만 검사한다. Chrome에서 리디렉션도 매번 검사한다.
  async function intercept({ requestId, request, resourceType, responseStatusCode, responseHeaders }) {
    if (!request.url.startsWith(origin + '/')) {
      return cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' })
    }
    if (!responseStatusCode) {
      return cdp.send('Fetch.continueRequest', { requestId, interceptResponse: resourceType === 'Document' })
    }
    const redirect =
      [301, 302, 303, 307, 308].includes(responseStatusCode) &&
      responseHeaders.some(({ name, value }) => name.toLowerCase() === 'location' && value.trim())
    if (redirect || responseStatusCode === 304) {
      return cdp.send('Fetch.continueResponse', { requestId })
    }
    // 헤더만 교체하면 Chrome은 이미 파싱한 정책을 쓴다. 문서 본문과 함께 sandbox를 적용한다.
    const { body, base64Encoded } = await cdp.send('Fetch.getResponseBody', { requestId })
    return cdp.send('Fetch.fulfillRequest', {
      requestId,
      responseCode: responseStatusCode,
      body: base64Encoded ? body : Buffer.from(body).toString('base64'),
      responseHeaders: [
        ...responseHeaders.filter(
          ({ name }) => !/^(content-encoding|content-length|transfer-encoding)$/i.test(name),
        ),
        { name: 'Content-Security-Policy', value: policy },
        {
          name: 'Permissions-Policy',
          value:
            'clipboard-read=(), clipboard-write=(), camera=(), microphone=(), display-capture=(), web-share=()',
        },
      ],
    })
  }
  cdp.on('Fetch.requestPaused', (event) => {
    intercept(event).catch(() => {
      // 탐색 취소·세션 종료와 응답 처리가 겹치더라도 요청을 허용하지 않는다.
      cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Aborted' }).catch(() => {})
    })
  })
  await cdp.send('Fetch.enable')
  // 다시 전달한 문서는 Chrome이 로컬로 인식하지 않는다. 개발 서버의 WebSocket에 필요한
  // 루프백 권한만 선택한 출처에 부여한다. 실제 연결 대상은 위 정책과 프록시에서 제한한다.
  const { targetInfo } = await cdp.send('Target.getTargetInfo')
  if (['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname))
    await cdp.send('Browser.grantPermissions', {
      browserContextId: targetInfo.browserContextId,
      origin,
      permissions: ['loopbackNetwork'],
    })
  page.on('popup', (popup) => popup.close().catch(() => {}))
  // about:blank, blob: 등 네트워크 요청이 없는 이동도 현재 화면에서 막는다.
  await page.addInitScript((origin) => {
    window.navigation?.addEventListener('navigate', (event) => {
      if (!event.destination.url.startsWith(origin + '/')) event.preventDefault()
    })
  }, origin)
}

async function emulate(cdp, { viewport, isMobile, hasTouch, deviceScaleFactor }) {
  const { width, height } = viewport
  // resize 핸들러에서도 전환된 기기의 터치 지원 여부를 읽을 수 있게 한다.
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: hasTouch })
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    screenWidth: width,
    screenHeight: height,
    screenOrientation: { type: width > height ? 'landscapePrimary' : 'portraitPrimary', angle: 0 },
    mobile: isMobile,
    deviceScaleFactor,
  })
}

const position = (n, size) => Math.min(n * size, size - 1)
const sendTouch = (cdp, type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })

async function screenshot(cdp) {
  // 명시적인 CSS 영역 없이 캡처하면 Chrome이 그동안 들어오는 터치 좌표를 DPR로 한 번 더 나눈다.
  const { cssVisualViewport: view } = await cdp.send('Page.getLayoutMetrics', {}, { timeout: 5000 })
  const clip = {
    x: view.pageX,
    y: view.pageY,
    width: view.clientWidth,
    height: view.clientHeight,
    scale: view.scale,
  }
  const { data } = await cdp.send(
    'Page.captureScreenshot',
    { format: 'png', optimizeForSpeed: true, clip },
    { timeout: 5000 },
  )
  return Buffer.from(data, 'base64')
}

// Chrome pushes changes while the page is moving. Keep only the newest preview, then
// replace it with one lossless capture once the page has settled.
function liveFrames(cdp, viewport) {
  let running = false
  let timer, preview, original
  let changed = -Infinity
  let movingUntil = 0
  const waiting = new Set()
  function wake() {
    for (const done of waiting) done()
  }
  cdp.on('Page.screencastFrame', ({ sessionId, metadata, data }) => {
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
    // A clipped PNG capture temporarily changes the surface size. Never publish that surface.
    const { width, height } = viewport()
    if (!running || metadata.deviceWidth !== width || metadata.deviceHeight !== height) return
    const bytes = Buffer.from(data, 'base64')
    if (preview?.equals(bytes)) return
    // Single updates like a blinking caret shouldn't repeatedly drop a sharp page back to JPEG.
    const now = performance.now()
    if (!preview || now < movingUntil || now - changed < 160) movingUntil = now + 200
    preview = bytes
    original = undefined
    changed = now
    wake()
  })
  function stop() {
    clearTimeout(timer)
    if (running) void cdp.send('Page.stopScreencast').catch(() => {})
    running = false
    preview = original = undefined
    wake()
  }
  function wait(ms) {
    return new Promise((resolve) => {
      function done() {
        clearTimeout(timeout)
        waiting.delete(done)
        resolve()
      }
      const timeout = setTimeout(done, ms)
      waiting.add(done)
    })
  }
  const settling = () => movingUntil - performance.now()
  return {
    stop,
    interacting() {
      movingUntil = performance.now() + 200
    },
    async next(previous) {
      clearTimeout(timer)
      timer = setTimeout(stop, 2500)
      timer.unref()
      if (!running) {
        running = true
        await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 86 }).catch(stop)
      }
      if (!running) return
      if (!preview) await wait(100)
      else if (previous === original && original) await wait(600)
      else if (previous === preview && settling() > 0) await wait(settling())
      return original ?? (settling() > 0 ? preview : undefined)
    },
    async capture() {
      const before = preview
      const bytes = await screenshot(cdp)
      if (running && before && before === preview) original = bytes
      return bytes
    },
  }
}

async function drag(page, cdp, touch, x, y, toX, toY, duration) {
  const steps = Math.max(2, Math.ceil(duration / 16))
  if (touch) await sendTouch(cdp, 'touchStart', [{ x, y }])
  else {
    await page.mouse.move(x, y)
    await page.mouse.down()
  }
  try {
    const start = performance.now()
    for (let i = 1; i <= steps; i++) {
      const fraction = i / steps
      const wait = start + duration * fraction - performance.now()
      if (wait > 0) await delay(wait)
      const nextX = x + (toX - x) * fraction
      const nextY = y + (toY - y) * fraction
      if (touch) await sendTouch(cdp, 'touchMove', [{ x: nextX, y: nextY }])
      else await page.mouse.move(nextX, nextY)
    }
  } finally {
    if (touch) await sendTouch(cdp, 'touchEnd', [])
    else await page.mouse.up()
  }
}

const run = promisify(execFile)
const clipboardScript = fileURLToPath(new URL('./read-clipboard.js', import.meta.url))

async function readMacClipboard(since) {
  if (process.platform !== 'darwin') return { change: 'local' }
  const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', clipboardScript, since ?? 'read'], {
    timeout: 5000,
    maxBuffer: 21 * 1024 * 1024,
  })
  return JSON.parse(stdout)
}

// 붙여넣기를 누른 시점의 입력 대상을 유지한다. 클립보드를 읽는 동안 다른 곳으로 이동할 수 있다.
function focusedElement() {
  let element = document.activeElement
  while (element) {
    if (element.shadowRoot?.activeElement) element = element.shadowRoot.activeElement
    else if (element.tagName === 'IFRAME' && element.contentDocument)
      element = element.contentDocument.activeElement
    else break
  }
  return element
}

// 페이지에 클립보드 권한을 부여하지 않고 사용자가 요청한 편집 이벤트만 전달한다.
function editClipboard(element, { key, text, png }) {
  if (!element?.isConnected || (key === 'paste' && !element.matches(':focus'))) return false
  if (key !== 'paste' && element.type === 'password') return
  const doc = element.ownerDocument
  const clipboardData = new DataTransfer()
  if (png) {
    const binary = atob(png)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
    clipboardData.items.add(new File([bytes], 'image.png', { type: 'image/png' }))
  } else if (key === 'paste') clipboardData.setData('text/plain', text)
  const event = new ClipboardEvent(key, { clipboardData, bubbles: true, cancelable: true, composed: true })
  if (!element.dispatchEvent(event)) {
    // 자체 편집기가 기본 동작을 취소했다면 직접 제공한 일반 텍스트만 사용한다.
    if (key !== 'paste') return clipboardData.getData('text/plain')
    return true
  }
  // value를 직접 바꾸지 않아야 입력 이벤트와 실행 취소 기록이 유지된다.
  if (key === 'paste') {
    if (!element.matches(':focus')) return false
    if (png) {
      if (element.isContentEditable) doc.execCommand('insertImage', false, 'data:image/png;base64,' + png)
    } else doc.execCommand('insertText', false, text)
    return true
  }
  const selected =
    element.selectionStart != null
      ? element.value.slice(element.selectionStart, element.selectionEnd)
      : doc.getSelection()?.toString()
  if (!selected) return
  if (key === 'cut') doc.execCommand('delete')
  return selected
}

async function shortcut(page, key, clipboard) {
  if (key === 'selectAll') return page.keyboard.press('ControlOrMeta+a')
  if (key === 'undo') return page.keyboard.press('ControlOrMeta+z')
  if (key === 'redo') return page.keyboard.press('ControlOrMeta+Shift+z')
  const target = await page.evaluateHandle(focusedElement)
  try {
    if (key !== 'paste') {
      const copied = await target.evaluate(editClipboard, { key })
      if (typeof copied === 'string' && copied) {
        clipboard.text = copied
        // 웹 복사본은 이 세션에만 둔다. 호스트에서 이후에 복사한 경우에만 우선순위가 바뀐다.
        clipboard.change = await clipboard.read('mark').then(
          (item) => item.change,
          () => undefined,
        )
      }
      return
    }
    const editable = await target.evaluate((el) => {
      if (!el || el.matches(':disabled,[readonly],[aria-readonly="true"]')) return false
      if (el.tagName === 'INPUT')
        return ['text', 'password', 'tel', 'url', 'email', 'search', 'number'].includes(el.type)
      return el.isContentEditable || el.matches('textarea,[role="textbox"],canvas')
    })
    if (!editable) throw new RequestError(409, '붙여넣을 입력란을 먼저 선택하세요.')
    // 변경 번호를 얻지 못한 경우 이전 호스트 내용을 웹에서 방금 복사한 글보다 우선하지 않는다.
    let text = clipboard.text,
      png
    if (!text || clipboard.change !== undefined) {
      const item = await clipboard.read(clipboard.change).catch(() => {
        throw new RequestError(409, `${clipboard.host} 클립보드를 읽지 못했습니다. 복사한 뒤 다시 시도하세요.`)
      })
      if (!text || clipboard.change !== item.change) {
        clipboard.text = ''
        clipboard.change = undefined
        text = item.text
        png = item.png
      }
    }
    if (!text && !png)
      throw new RequestError(409, `${clipboard.host}에서 텍스트나 이미지를 복사한 뒤 붙여넣으세요.`)
    if (!(await target.evaluate(editClipboard, { key, text, png })))
      throw new RequestError(409, '입력란이 바뀌었습니다. 다시 선택한 뒤 붙여넣으세요.')
  } finally {
    await target.dispose()
  }
}

async function releaseSelection(tab) {
  if (!tab.selection) return
  clearTimeout(tab.selection.timer)
  tab.selection = undefined
  await tab.page.mouse.up()
}

// Use a real mouse even on touch-emulated pages so the browser and native inputs
// paint their own selection. A disconnected tablet must not leave the button down.
async function selectText(tab, client, event, view) {
  const { phase, gesture, startX, startY, x, y } = event
  const mouse = tab.page.mouse
  const move = (x, y) => mouse.move(position(x, view.clientWidth), position(y, view.clientHeight))
  if (phase === 'start') {
    await releaseSelection(tab)
    await move(startX, startY)
    await mouse.down()
    tab.selection = { client, gesture }
  }
  const selection = tab.selection
  if (!selection || selection.client !== client || selection.gesture !== gesture) return
  clearTimeout(selection.timer)
  try {
    await move(x, y)
    if (tab.selection !== selection) return
    if (phase === 'end') return await releaseSelection(tab)
    selection.timer = setTimeout(() => {
      if (tab.selection === selection) void releaseSelection(tab).catch(() => {})
    }, 8000)
    selection.timer.unref()
  } catch (error) {
    await releaseSelection(tab).catch(() => {})
    throw error
  }
}

async function dispatch(tab, touch, event, client) {
  const { page, cdp } = tab
  const { type, key, text, dx, dy, duration } = event
  if (type === 'text') return page.keyboard.insertText(text)
  if (type === 'key') return page.keyboard.press(key)
  if (type === 'back') return page.goBack(navigation)
  if (type === 'forward') return page.goForward(navigation)
  if (type === 'reload') return page.reload(navigation)
  if (type === 'leave') return page.mouse.move(-1, -1)

  // 모바일에서 viewport 메타 태그나 확대 배율에 따라 보이는 CSS 영역이 달라진다.
  // Chrome 입력은 이 영역의 좌상단 기준이므로 DPR과 문서 스크롤을 더하지 않는다.
  const { cssVisualViewport: view } = await cdp.send('Page.getLayoutMetrics')
  if (type === 'selectText') return selectText(tab, client, event, view)
  const x = position(event.x, view.clientWidth)
  const y = position(event.y, view.clientHeight)
  if (type === 'hover') return page.mouse.move(x, y)
  if (type === 'tap') {
    if (!touch) return page.mouse.click(x, y)
    await sendTouch(cdp, 'touchStart', [{ x, y }])
    return sendTouch(cdp, 'touchEnd', [])
  }
  if (type === 'double') return page.mouse.dblclick(x, y)
  if (type === 'secondary') return page.mouse.click(x, y, { button: 'right' })
  if (type === 'scroll') {
    return cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: dx, deltaY: dy })
  }
  if (type === 'drag') {
    const toX = position(event.toX, view.clientWidth)
    const toY = position(event.toY, view.clientHeight)
    return drag(page, cdp, touch, x, y, toX, toY, duration)
  }
  throw Error()
}

export async function openWeb(input, blockedPorts, readClipboard, sessions, platform = process.platform) {
  const windows = platform === 'win32'
  const host = windows ? 'Windows' : 'Mac'
  const { url, target, port, options } = webSpec(input, blockedPorts, host)
  const { origin } = target
  const address = target.hostname + ':' + port
  const socket = target.protocol === 'https:' ? 'wss:' : 'ws:'
  const clipboard = { host, text: '', read: readClipboard ?? (windows ? readWindowsClipboard : readMacClipboard) }
  const tabs = []
  let browser, context, profile, closing, switching
  let current = options
  let sequence = 0
  let state = {}
  const picker = filePicker((chooser) => {
    state = { ...state, chooser }
  })
  const active = () => tabs.at(-1)
  // Native title balloons are outside Chrome's captured surface. Read only the
  // hovered title after a pause, without inserting anything in the user's page.
  let titleTimer
  function clearTitle() {
    clearTimeout(titleTimer)
    titleTimer = undefined
    if (state.tooltip) state = { ...state, tooltip: undefined }
  }
  function scheduleTitle(tab, client, { x, y }) {
    const timer = setTimeout(async () => {
      const text = await tab.page
        .evaluate(() => {
          const hovered = document.querySelectorAll(':hover')
          return hovered[hovered.length - 1]?.closest('[title]')?.getAttribute('title')?.slice(0, 256)
        })
        .catch(() => undefined)
      if (titleTimer !== timer || tab !== active() || typeof text !== 'string' || !text.trim()) return
      state = { ...state, tooltip: { client, x, y, text: text.slice(0, 256).toWellFormed() } }
    }, 450)
    titleTimer = timer
    timer.unref()
  }
  function checkPage(tab = active()) {
    if (closing || tab.page.isClosed() || !tab.page.url().startsWith(origin + '/'))
      throw Error('웹 조작 세션이 종료되었거나 허용된 주소를 벗어났습니다.')
  }
  async function createTab(destination) {
    const page = await context.newPage()
    try {
      const cdp = await context.newCDPSession(page)
      const tab = { page, cdp, id: sequence++, frames: liveFrames(cdp, () => current.viewport) }
      await isolate(page, cdp, origin)
      await emulate(cdp, current)
      await page.exposeBinding('tabletOpenTab', async (_, href, requestId) => {
        if (!consumeGesture(tab)) return
        const next = typeof href === 'string' && URL.parse(href)
        if (
          !next ||
          next.origin !== origin ||
          next.username ||
          next.password ||
          !next.href.startsWith(origin + '/')
        ) {
          state = { ...state, notice: '연결한 웹 주소와 같은 출처의 탭만 열 수 있습니다.' }
          return
        }
        if (tabs.length >= 6) {
          state = { ...state, notice: '현재 탭을 닫고 다시 시도하세요. 탭은 6개까지 열 수 있습니다.' }
          return
        }
        let child
        await switchTab(async () => {
          child = await createTab(next.href)
          child.requestId = requestId
          tab.frames.stop()
          tabs.push(child)
        })
        if (child && !child.page.isClosed())
          await child.page.waitForEvent('close', { timeout: 0 }).catch(() => {})
      })
      await page.exposeBinding('tabletCloseTab', (_, requestId) => {
        if (switching || closing || tabs.length < 2) return
        const self = tab === active() && requestId === undefined
        const opener = tab === tabs.at(-2) && requestId === active().requestId
        if (self || opener) switchTab(closeTab)
      })
      await page.addInitScript(interceptTabs, !!tab.id)
      page.on('filechooser', (chooser) => {
        if (consumeGesture(tab)) void picker.open(chooser, tab.client)
        else
          void chooser
            .element()
            .dispose()
            .catch(() => {})
      })
      page.on('framenavigated', (frame) => {
        if (frame !== page.mainFrame()) return
        void releaseSelection(tab).catch(() => {})
        if (active() === tab) {
          clearTitle()
          picker.reset()
        }
      })
      await page.goto(destination, navigation)
      checkPage(tab)
      return tab
    } catch (error) {
      await page.close().catch(() => {})
      throw error
    }
  }
  // 페이지에서 직접 호출한 바인딩도 최근 조작 한 번당 하나만 처리한다.
  function consumeGesture(tab) {
    if (tab !== active() || closing || switching || !(tab.until > performance.now())) return false
    tab.until = 0
    return true
  }
  function switchTab(action) {
    clearTitle()
    void releaseSelection(active()).catch(() => {})
    picker.reset()
    state = { ...state, switching: true }
    switching = action()
      .then(
        () => {
          state = { tab: active().id }
        },
        () => {
          state = { tab: active().id, notice: '탭을 전환하지 못했습니다. 웹 주소를 확인하세요.' }
        },
      )
      .finally(() => {
        switching = undefined
      })
    return switching
  }
  async function closeTab() {
    const tab = active()
    const parent = tabs.at(-2)
    checkPage(parent)
    await emulate(parent.cdp, current)
    await parent.page.bringToFront()
    tab.frames.stop()
    tabs.pop()
    await tab.page.close().catch(() => {})
  }
  async function shutdown() {
    clearTitle()
    picker.reset()
    active()?.frames.stop()
    clipboard.text = ''
    // Chrome 프로세스 종료에는 수 초가 걸릴 수 있다. 세션과 모든 탭은 먼저 닫는다.
    try {
      if (profile) await profile.close()
      else await context?.close()
    } catch {
      throw Error('웹 조작 세션을 닫지 못했습니다.')
    } finally {
      void browser?.close().catch(() => {})
    }
  }
  try {
    const launch = {
      channel: 'chrome',
      headless: true,
      chromiumSandbox: true,
      timeout: 12000,
      // 페이지 가로채기 밖의 워커와 WebSocket도 지정한 주소로만 직접 연결한다.
      args: [
        '--proxy-server=http://127.0.0.1:0',
        `--proxy-bypass-list=<-loopback>;${target.protocol}//${address};${socket}//${address}`,
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      ],
    }
    const settings = {
      viewport: null,
      acceptDownloads: false,
      serviceWorkers: 'block',
      permissions: [],
    }
    if (sessions && localSite(origin)) {
      profile = await sessions.open(origin, { ...launch, ...settings })
      context = profile.context
    } else {
      browser = await chromium.launch(launch)
      context = await browser.newContext(settings)
    }
    tabs.push(await createTab(url))
    return {
      get webState() {
        return state
      },
      chooseFiles: picker.choose,
      async liveFrame(previous) {
        checkPage()
        const tab = active()
        const bytes = await tab.frames.next(previous)
        checkPage()
        if (tab === active()) return bytes
      },
      async frame() {
        while (true) {
          checkPage()
          const tab = active()
          const bytes = await tab.frames.capture().catch(() => {
            if (tab === active()) throw Error('웹 화면을 가져오지 못했습니다.')
          })
          if (tab === active()) {
            checkPage()
            return bytes
          }
        }
      },
      async input(raw, client) {
        checkPage()
        if (switching) throw new RequestError(409, '탭을 전환하는 중입니다.')
        const tab = active()
        const { page, cdp, frames } = tab
        try {
          const event = parseEvent(raw, 'web')
          if (event.type === 'hover' || event.type === 'leave') {
            // Another viewer moving their pointer must not release a drag in progress.
            if (tab.selection) return
            if (event.type === 'leave' && tab.pointerClient !== client) return
          } else {
            if (event.type !== 'selectText') await releaseSelection(tab)
            if (state.notice) state = { ...state, notice: undefined }
          }
          clearTitle()
          if (event.type === 'closeTab') {
            if (tab.id !== event.tab) throw new RequestError(409, '조작할 탭이 바뀌었습니다.')
            return await switchTab(closeTab)
          }
          frames.interacting()
          if (event.type === 'shortcut') return await shortcut(page, event.key, clipboard)
          if (event.type === 'device') {
            const next = deviceOptions(event.device)
            frames.stop()
            try {
              await emulate(cdp, next)
              current = next
            } catch (error) {
              await emulate(cdp, current).catch(() => (closing ??= shutdown()))
              throw error
            }
            return
          }
          if (event.type === 'back' && tab.id) {
            const { currentIndex, entries } = await cdp.send('Page.getNavigationHistory')
            if (!entries[currentIndex - 1]?.url.startsWith(origin + '/')) return await switchTab(closeTab)
          }
          if (['tap', 'double', 'key'].includes(event.type)) {
            tab.until = performance.now() + 1500
            tab.client = client
          }
          if (event.type === 'leave') tab.pointerClient = undefined
          else if ('x' in event && (event.type !== 'selectText' || event.phase === 'start'))
            tab.pointerClient = client
          await dispatch(tab, current.hasTouch, event, client)
          if (event.type === 'hover' && !closing && !switching && active() === tab)
            scheduleTitle(tab, client, event)
          if (switching) await switching
        } catch (error) {
          if (error instanceof RequestError && error.status === 409) throw error
          throw Error('웹 입력을 처리하지 못했습니다.')
        }
      },
      async close() {
        closing ??= shutdown()
        await closing
      },
    }
  } catch (error) {
    await shutdown().catch(() => {})
    if (error instanceof RequestError) throw error
    throw Error('웹 화면을 열지 못했습니다. localhost 주소와 Chrome 설치 여부를 확인해 주세요.')
  }
}
