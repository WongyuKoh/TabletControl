import type { Page } from '@playwright/test'

export async function matchesMonitor(page: Page, bytes: Buffer | undefined, area: string): Promise<boolean> {
  if (bytes?.[0] !== 0xff || bytes[1] !== 0xd8) return false
  return page.evaluate(
    async ({ jpeg, area }) => {
      const image = new Image()
      image.src = 'data:image/jpeg;base64,' + jpeg
      try {
        await image.decode()
      } catch {
        return false
      }
      // Allow one pixel of rounding when the viewport is scaled for transmission.
      const error = Math.abs(image.naturalWidth * innerHeight - image.naturalHeight * innerWidth)
      if (error > Math.max(innerWidth, innerHeight)) return false

      const element = document.querySelector(area)
      if (!element?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
      const { left, top, width, height } = element.getBoundingClientRect()
      if (!width || !height) return false
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(width)
      canvas.height = Math.ceil(height)
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      ctx.fillStyle = getComputedStyle(element).backgroundColor
      ctx.fillRect(0, 0, 1, 1)
      const background = ctx.getImageData(0, 0, 1, 1).data
      if (background[3] !== 255) return false
      ctx.drawImage(image, -left, -top, innerWidth, innerHeight)

      // Sample above and below the label/icon, allowing JPEG noise and one outlier per row.
      const buttonVisible = [0.18, 0.82].every((y) => {
        const matches = [0.2, 0.5, 0.8].filter((x) => {
          const pixel = ctx.getImageData(x * width, y * height, 1, 1).data
          return pixel.every((value, i) => Math.abs(value - background[i]) <= 30)
        })
        return matches.length >= 2
      })
      if (!buttonVisible) return false

      // A correctly rendered toolbar must not cover the underlying page or drawing.
      const work =
        document.querySelector<HTMLImageElement>('.screen img') ??
        document.querySelector<HTMLCanvasElement>('.art canvas')
      if (!work) return false
      const box = work.getBoundingClientRect()
      const w = work instanceof HTMLImageElement ? work.naturalWidth : work.width
      const h = work instanceof HTMLImageElement ? work.naturalHeight : work.height
      if (!w || !h) return false
      const scale = Math.min(box.width / w, box.height / h)
      const center = (source: CanvasImageSource, x: number, y: number, size: number) => {
        ctx.drawImage(source, x - size / 2, y - size / 2, size, size, 0, 0, 12, 12)
        return ctx.getImageData(0, 0, 12, 12).data
      }
      if (!scale) return false
      const expected = center(work, w / 2, h / 2, 12 / scale)
      const ratio = image.naturalWidth / innerWidth
      const actual = center(
        image,
        (box.x + box.width / 2) * ratio,
        (box.y + box.height / 2) * ratio,
        12 * ratio,
      )
      const difference = actual.reduce((sum, value, i) => sum + Math.abs(value - expected[i]), 0)
      return difference / (12 * 12 * 3) < 35
    },
    { jpeg: bytes.toString('base64'), area },
  )
}
