import { surface } from './model'

// Only the visible workspace is mirrored. Dialogs can contain pairing codes,
// invitation links or an unsent message, so never copy the whole document.
function workspace(app: HTMLElement) {
  const live = app.querySelector<HTMLElement>('.live')
  return live ? [live] : Array.from(app.querySelectorAll<HTMLElement>(':scope > .top, :scope > .body'))
}

function thumbnail(node: HTMLImageElement | HTMLCanvasElement) {
  const w = node instanceof HTMLImageElement ? node.naturalWidth : node.width
  const h = node instanceof HTMLImageElement ? node.naturalHeight : node.height
  if (!w || !h) return ''
  const scale = Math.min(1, (node.clientWidth * 2) / w, (node.clientHeight * 2) / h)
  const image = surface(w * scale, h * scale)
  image.getContext('2d')!.drawImage(node, 0, 0, image.width, image.height)
  return image.toDataURL()
}

function copyTools(original: HTMLElement) {
  const copy = original.cloneNode(true) as HTMLElement
  const media = 'img, canvas'
  const sources = original.querySelectorAll<HTMLImageElement | HTMLCanvasElement>(media)
  copy.querySelectorAll<HTMLImageElement | HTMLCanvasElement>(media).forEach((node, i) => {
    // The large live frame or drawing is composited directly at display resolution.
    if (node.matches('.screen img, .art canvas')) {
      node.removeAttribute('src')
      node.style.visibility = 'hidden'
    } else {
      const src = thumbnail(sources[i])
      if (node instanceof HTMLImageElement) node.src = src
      else node.style.background = 'url(' + src + ') center / contain no-repeat'
    }
  })
  for (const input of copy.querySelectorAll('input:not([type=range], [type=color])'))
    input.removeAttribute('value')
  const scrollable = '.toolbar, aside, .remote-tools, .waiting'
  const panels = original.querySelectorAll(scrollable)
  copy.querySelectorAll(scrollable).forEach((panel, i) => {
    const { scrollLeft, scrollTop } = panels[i]
    if (scrollLeft || scrollTop)
      for (const child of panel.children)
        if (child instanceof HTMLElement) child.style.translate = -scrollLeft + 'px ' + -scrollTop + 'px'
  })
  return copy
}

function styles() {
  const rules = Array.from(document.styleSheets)
    .filter((sheet) => !sheet.href || new URL(sheet.href).origin === location.origin)
    .flatMap((sheet) => Array.from(sheet.cssRules))
    .filter((rule) => rule.type !== CSSRule.FONT_FACE_RULE)
  return (
    rules.map((rule) => rule.cssText).join('\n') +
    `
    .app { position: relative }
    .live { position: absolute }
    :root, .live, .workspace, .device { background: transparent }
    * { animation: none !important; transition: none !important }
  `
  )
}

async function renderTools(app: HTMLElement, css: string) {
  const copy = app.cloneNode(false) as HTMLElement
  const style = document.createElement('style')
  style.textContent = css
  copy.append(style, ...workspace(app).map(copyTools))
  const markup = new XMLSerializer().serializeToString(copy)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${app.clientWidth}" height="${app.clientHeight}">
    <foreignObject width="100%" height="100%">${markup}</foreignObject></svg>`
  const image = new Image()
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  await image.decode()
  return image
}

function drawWork(ctx: CanvasRenderingContext2D, app: HTMLElement) {
  const live = app.querySelector('.live')
  if (live) {
    const image = live.querySelector<HTMLImageElement>('.screen img')
    if (!image) return
    if (!image.complete || !image.naturalWidth) throw Error('화면을 불러오는 중입니다.')
    const { x, y, width, height } = image.getBoundingClientRect()
    const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight)
    const w = image.naturalWidth * scale,
      h = image.naturalHeight * scale
    ctx.drawImage(image, x + (width - w) / 2, y + (height - h) / 2, w, h)
    return
  }
  const canvas = app.querySelector<HTMLCanvasElement>('.art canvas')!
  const viewport = app.querySelector<HTMLElement>('.viewport')!
  const stage = app.querySelector<HTMLElement>('.stage')!.getBoundingClientRect()
  const clip = viewport.getBoundingClientRect()
  const art = canvas.getBoundingClientRect()
  ctx.save()
  ctx.beginPath()
  ctx.rect(stage.x, stage.y, stage.width, stage.height)
  ctx.clip()
  ctx.beginPath()
  ctx.roundRect(
    clip.x,
    clip.y,
    clip.width,
    clip.height,
    parseFloat(getComputedStyle(viewport).borderTopLeftRadius),
  )
  ctx.clip()
  ctx.fillStyle = '#0f1013'
  ctx.fillRect(clip.x, clip.y, clip.width, clip.height)
  ctx.drawImage(canvas, art.x, art.y, art.width, art.height)
  ctx.restore()
}

// The expensive DOM layer only changes when controls, layout or selection change.
// Live images and in-progress pen strokes reuse the same layer.
export function monitorFrame(app: HTMLElement, schedule: () => void) {
  const css = styles()
  const scratch = surface(1, 1)
  let tools: HTMLImageElement | undefined
  let revision = 0
  function invalidate() {
    revision++
    tools = undefined
    schedule()
  }
  const observer = new MutationObserver((changes) => {
    if (
      changes.some(
        ({ target, attributeName }) =>
          !(target instanceof HTMLImageElement && attributeName === 'src' && target.matches('.screen img')),
      )
    )
      invalidate()
  })
  for (const root of workspace(app))
    observer.observe(root, { attributes: true, childList: true, characterData: true, subtree: true })
  const resize = new ResizeObserver(invalidate)
  resize.observe(app)
  function loaded(e: Event) {
    if (e.target instanceof HTMLImageElement && e.target.matches('.screen img')) schedule()
    else invalidate()
  }
  app.addEventListener('load', loaded, true)
  app.addEventListener('scroll', invalidate, true)
  return {
    dispose() {
      observer.disconnect()
      resize.disconnect()
      app.removeEventListener('load', loaded, true)
      app.removeEventListener('scroll', invalidate, true)
    },
    async capture() {
      const version = revision
      const overlay = tools ?? (await renderTools(app, css))
      if (version === revision) tools = overlay
      const width = app.clientWidth,
        height = app.clientHeight
      const scale = Math.min(devicePixelRatio, 1920 / Math.max(width, height))
      const w = Math.round(width * scale),
        h = Math.round(height * scale)
      if (scratch.width !== w) scratch.width = w
      if (scratch.height !== h) scratch.height = h
      const ctx = scratch.getContext('2d')!
      ctx.setTransform(w / width, 0, 0, h / height, 0, 0)
      ctx.fillStyle = '#191a1e'
      ctx.fillRect(0, 0, width, height)
      drawWork(ctx, app)
      ctx.drawImage(overlay, 0, 0, width, height)
      return new Promise<Blob | null>((resolve) => scratch.toBlob(resolve, 'image/jpeg', 0.9))
    },
  }
}
