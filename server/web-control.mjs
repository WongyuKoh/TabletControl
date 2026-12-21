import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { previewSpec } from './preview.mjs'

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
const navigation = { waitUntil: 'domcontentloaded', timeout: 12000 }

function webSpec(input, blockedPorts) {
  try {
    const spec = previewSpec(input, blockedPorts, true)
    const target = new URL(spec.url)
    const port = Number(target.port || (target.protocol === 'https:' ? 443 : 80))
    if (!blockedPorts.includes(port)) return { ...spec, target, port }
  } catch {
    // URL 파싱 오류에 주소나 로그인 정보가 포함될 수 있다.
  }
  throw Error('Mac에서 실행 중인 localhost 웹 주소와 기기를 확인하세요.')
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
  await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true, mode: 'cancel' })
  page.on('popup', (popup) => popup.close().catch(() => {}))
  // about:blank, blob: 등 네트워크 요청이 없는 이동도 현재 화면에서 막는다.
  await page.addInitScript((origin) => {
    window.navigation?.addEventListener('navigate', (event) => {
      if (!event.destination.url.startsWith(origin + '/')) event.preventDefault()
    })
  }, origin)
}

const normalized = (n) => Number.isFinite(n) && n >= 0 && n <= 1
const position = (n, size) => Math.min(n * size, size - 1)

async function drag(page, cdp, touch, x, y, toX, toY, duration) {
  const steps = Math.max(2, Math.ceil(duration / 16))
  const sendTouch = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  if (touch) await sendTouch('touchStart', [{ x, y }])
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
      if (touch) await sendTouch('touchMove', [{ x: nextX, y: nextY }])
      else await page.mouse.move(nextX, nextY)
    }
  } finally {
    if (touch) await sendTouch('touchEnd', [])
    else await page.mouse.up()
  }
}

async function dispatch(page, cdp, touch, event) {
  const { type, key, text, dx, dy, duration } = event
  if (type === 'text' && typeof text === 'string') return page.keyboard.insertText(text)
  if (type === 'key' && keys.has(key)) return page.keyboard.press(key)
  if (type === 'back') return page.goBack(navigation)
  if (type === 'forward') return page.goForward(navigation)
  if (type === 'reload') return page.reload(navigation)
  if (!normalized(event.x) || !normalized(event.y)) throw Error()

  // 모바일에서 viewport 메타 태그나 확대 배율에 따라 보이는 CSS 영역이 달라진다.
  // Chrome 입력은 이 영역의 좌상단 기준이므로 DPR과 문서 스크롤을 더하지 않는다.
  const { cssVisualViewport: view } = await cdp.send('Page.getLayoutMetrics')
  const x = position(event.x, view.clientWidth)
  const y = position(event.y, view.clientHeight)
  if (type === 'tap') return touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)
  if (type === 'double') return page.mouse.dblclick(x, y)
  if (type === 'secondary') return page.mouse.click(x, y, { button: 'right' })
  if (type === 'scroll' && Number.isFinite(dx) && Number.isFinite(dy)) {
    await page.mouse.move(x, y)
    return page.mouse.wheel(dx, dy)
  }
  if (
    type === 'drag' &&
    normalized(event.toX) &&
    normalized(event.toY) &&
    Number.isFinite(duration) &&
    duration >= 0
  ) {
    const toX = position(event.toX, view.clientWidth)
    const toY = position(event.toY, view.clientHeight)
    return drag(page, cdp, touch, x, y, toX, toY, duration)
  }
  throw Error()
}

export async function openWeb(input, blockedPorts) {
  const { url, target, port, options } = webSpec(input, blockedPorts)
  const { origin } = target
  const address = target.hostname + ':' + port
  const socket = target.protocol === 'https:' ? 'wss:' : 'ws:'
  let browser
  let page
  let closing
  async function shutdown() {
    // Mac에서 Chrome 프로세스 종료에는 수 초가 걸릴 수 있다. 세션과 모든 탭은 먼저 닫는다.
    try {
      await page?.context().close()
    } catch {
      throw Error('웹 조작 세션을 닫지 못했습니다.')
    } finally {
      void browser?.close().catch(() => {})
    }
  }
  try {
    browser = await chromium.launch({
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
    })
    page = await browser.newPage({
      ...options,
      acceptDownloads: false,
      serviceWorkers: 'block',
      permissions: [],
    })
    const cdp = await page.context().newCDPSession(page)
    await isolate(page, cdp, origin)
    await page.goto(url, navigation)
    function checkPage() {
      if (closing || page.isClosed() || !page.url().startsWith(origin + '/')) {
        throw Error('웹 조작 세션이 종료되었거나 허용된 주소를 벗어났습니다.')
      }
    }
    checkPage()
    return {
      async frame() {
        checkPage()
        const bytes = await page
          .screenshot({ type: 'jpeg', quality: 80, caret: 'initial', timeout: 5000 })
          .catch(() => {
            throw Error('웹 화면을 가져오지 못했습니다.')
          })
        checkPage()
        return bytes
      },
      async input(event) {
        checkPage()
        try {
          await dispatch(page, cdp, options.hasTouch, event)
        } catch {
          throw Error('웹 입력을 처리하지 못했습니다.')
        }
      },
      async close() {
        closing ??= shutdown()
        await closing
      },
    }
  } catch {
    await shutdown().catch(() => {})
    throw Error('웹 화면을 열지 못했습니다. localhost 주소와 Chrome 설치 여부를 확인해 주세요.')
  }
}
