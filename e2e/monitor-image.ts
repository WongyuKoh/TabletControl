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
      return [0.18, 0.82].every((y) => {
        const matches = [0.2, 0.5, 0.8].filter((x) => {
          const pixel = ctx.getImageData(x * width, y * height, 1, 1).data
          return pixel.every((value, i) => Math.abs(value - background[i]) <= 30)
        })
        return matches.length >= 2
      })
    },
    { jpeg: bytes.toString('base64'), area },
  )
}
