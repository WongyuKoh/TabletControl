import type { Page } from '@playwright/test'
import jsQR from 'jsqr'

export async function readCode(page: Page, selector: string) {
  const pixels = await page.locator(selector).evaluate(async (svg) => {
    const image = new Image()
    image.src =
      'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg))
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 240
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(image, 0, 0, 240, 240)
    return Array.from(ctx.getImageData(0, 0, 240, 240).data)
  })
  const code = jsQR(Uint8ClampedArray.from(pixels), 240, 240)
  if (!code) throw Error('Mac 화면의 QR 코드를 읽을 수 없습니다.')
  return code.data
}
