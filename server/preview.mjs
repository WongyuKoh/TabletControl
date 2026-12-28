import { chromium } from 'playwright-core'

const sizes = {
  web: [1440, 900],
  desktop: [1440, 900],
  tablet: [1024, 1366],
  phone: [390, 844],
}
export function deviceOptions(device) {
  if (typeof device !== 'string' || !Object.hasOwn(sizes, device)) throw Error('기기를 확인하세요.')
  const [width, height] = sizes[device]
  const mobile = device === 'phone' || device === 'tablet'
  return {
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: 2,
  }
}

export function previewSpec({ url, device }, blockedPorts, allowHttps = false, platform = process.platform) {
  const target = new URL(url)
  if (
    !['http:', 'https:'].includes(target.protocol) ||
    (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) &&
      !(allowHttps && target.protocol === 'https:' && /^[a-z0-9.-]+$/i.test(target.hostname))) ||
    target.username ||
    target.password ||
    blockedPorts.includes(Number(target.port))
  )
    throw Error(`${platform === 'win32' ? 'Windows' : 'Mac'}에서 실행 중인 localhost 웹 주소와 기기를 확인하세요.`)
  return { url: target.href, options: deviceOptions(device) }
}

export async function preview(input, ports, platform = process.platform) {
  const spec = previewSpec(input, ports, false, platform)
  const browser = await chromium.launch({ channel: 'chrome', timeout: 12000 })
  try {
    const page = await browser.newPage({ ...spec.options, acceptDownloads: false, serviceWorkers: 'block' })
    await page.route('**/*', (route) => {
      const request = route.request()
      const target = new URL(request.url())
      if (
        ports.includes(Number(target.port)) ||
        (request.isNavigationRequest() && target.origin !== new URL(spec.url).origin)
      )
        return route.abort()
      return route.continue()
    })
    await page.goto(spec.url, { waitUntil: 'load', timeout: 15000 })
    await page.waitForLoadState('networkidle', { timeout: 2200 }).catch(() => {})
    return await page.screenshot({ animations: 'disabled', timeout: 5000, type: 'png' })
  } finally {
    await browser.close()
  }
}
