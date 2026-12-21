import { test, expect, type Page } from '@playwright/test'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { resolve } from 'node:path'
import { createHandler } from '../server/relay.mjs'

let server: Server, url: string
test.beforeAll(async () => {
  server = createServer(createHandler({ dist: resolve('dist'), lan: false }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  url = 'http://127.0.0.1:' + (server.address() as { port: number }).port
})
test.afterAll(() => {
  server.close()
})

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const layers = (p: Page) => p.locator('.layer-name')

async function board(page: Page) {
  await page.goto(url)
  await expect(layers(page)).toHaveCount(2)
  const canvas = page.locator('.art canvas')
  // Synthetic pointer IDs aren't registered with the browser's native pointer capture.
  await page.locator('.stage').evaluate((stage) => {
    const capture = stage.setPointerCapture.bind(stage)
    stage.setPointerCapture = (id) => {
      if (id !== 77) capture(id)
    }
  })
  const pixel = (x: number) =>
    canvas.evaluate(
      (c: HTMLCanvasElement, x) =>
        Array.from(c.getContext('2d')!.getImageData(c.width * x, c.height * 0.4, 1, 1).data),
      x,
    )
  const send = (type: string, x: number, button: number, buttons: number, pressure = 0) =>
    canvas.evaluate(
      (c, event) => {
        const r = c.getBoundingClientRect()
        return c.dispatchEvent(
          new PointerEvent(event.type, {
            ...event,
            pointerType: 'pen',
            pointerId: 77,
            isPrimary: true,
            bubbles: true,
            cancelable: true,
            clientX: r.left + event.x * r.width,
            clientY: r.top + 0.4 * r.height,
          }),
        )
      },
      { type, x, button, buttons, pressure },
    )
  return { send, pixel, canvas }
}

test('펜 전용 모드에서 옆 버튼으로 내 표시를 지우고 형광펜으로 돌아온다', async ({ page }) => {
  const { send, pixel } = await board(page)
  await button(page, '펜 전용 모드').click()
  await button(page, '형광펜').click()
  const base = await pixel(0.25)
  await send('pointerdown', 0.15, 0, 1, 0.5)
  await send('pointermove', 0.35, -1, 1, 0.5)
  await send('pointerup', 0.35, 0, 0)
  await expect(layers(page).first()).toHaveText('형광펜')
  const marked = await pixel(0.25)
  expect(marked).not.toEqual(base)

  await send('pointerdown', 0.2, 2, 2, 0.4)
  expect(await send('contextmenu', 0.2, 2, 2)).toBe(false)
  await send('pointermove', 0.3, -1, 2, 0.4)
  await send('pointerup', 0.3, 2, 0)
  await expect(layers(page).first()).toHaveText('지우개')
  expect(await pixel(0.25)).toEqual(base)
  await expect(page.locator('.toolbar').getByLabel('형광펜')).toHaveAttribute('aria-pressed', 'true')
  await send('pointerdown', 0.25, 0, 1, 0.5)
  await send('pointerup', 0.25, 0, 0)
  await expect(layers(page).first()).toHaveText('형광펜')
  expect(await pixel(0.25)).toEqual(marked)
})

test('옆 버튼을 누른 채 호버해도 펜촉이 닿은 구간만 지운다', async ({ page }) => {
  const { send, pixel } = await board(page)
  await send('pointerdown', 0.1, 0, 1, 0.5)
  await send('pointermove', 0.6, -1, 1, 0.5)
  await send('pointerup', 0.6, 0, 0)
  await expect(layers(page)).toHaveCount(3)
  const marked = await pixel(0.35)
  await send('pointerdown', 0.1, 2, 2)
  await send('pointermove', 0.5, -1, 2)
  await send('pointerup', 0.5, 2, 0)
  await expect(layers(page)).toHaveCount(3)
  expect(await pixel(0.35)).toEqual(marked)

  await send('pointerdown', 0.1, 2, 2)
  await send('pointermove', 0.15, 0, 3)
  await send('pointermove', 0.25, -1, 3, 0.6)
  await send('pointermove', 0.4, 0, 2)
  await expect(layers(page)).toHaveCount(4)
  await send('pointermove', 0.45, -1, 2)
  await send('pointermove', 0.45, 0, 3, 0.6)
  await send('pointermove', 0.55, -1, 3, 0.6)
  await send('pointerup', 0.55, 0, 0)
  await expect(layers(page)).toHaveCount(5)
  await expect(layers(page).first()).toHaveText('지우개')
  expect(await pixel(0.2)).not.toEqual(marked)
  expect(await pixel(0.35)).toEqual(marked)
  expect(await pixel(0.5)).not.toEqual(marked)
})

test('한 획 안에서 형광펜과 지우개를 전환하고 한 번에 실행 취소한다', async ({ page }) => {
  const { send, pixel } = await board(page)
  await button(page, '형광펜').click()
  const base = await pixel(0.25)
  await send('pointerdown', 0.1, 0, 1, 0.6)
  await send('pointermove', 0.3, -1, 1, 0.6)
  await expect.poll(() => pixel(0.25)).not.toEqual(base)
  await send('pointermove', 0.3, 2, 3, 0.6)
  await send('pointermove', 0.2, -1, 3, 0.6)
  await expect.poll(() => pixel(0.25)).toEqual(base)
  await send('pointermove', 0.2, 2, 1, 0.6)
  await send('pointermove', 0.15, -1, 1, 0.6)
  await send('pointerup', 0.15, 0, 0)
  await expect(layers(page)).toHaveCount(5)
  expect((await layers(page).allTextContents()).slice(0, 3)).toEqual(['형광펜', '지우개', '형광펜'])
  expect(await pixel(0.25)).toEqual(base)
  await button(page, '실행 취소').click()
  await expect(layers(page)).toHaveCount(2)
  await button(page, '다시 실행').click()
  await expect(layers(page)).toHaveCount(5)
})

test('입력 취소와 캡처 손실은 전환 전후의 미리보기를 함께 버린다', async ({ page }) => {
  const { send, pixel } = await board(page)
  const base = await pixel(0.2)
  for (const cancel of ['pointercancel', 'lostpointercapture']) {
    await send('pointerdown', 0.15, 0, 1, 0.6)
    await send('pointermove', 0.25, -1, 1, 0.6)
    await send('pointermove', 0.3, -1, 3, 0.6)
    await expect.poll(() => pixel(0.2)).not.toEqual(base)
    await send(cancel, 0.3, 0, 0)
    await send('pointerup', 0.3, 0, 0)
    await expect(layers(page)).toHaveCount(2)
    await expect.poll(() => pixel(0.2)).toEqual(base)
  }
})

test('버튼을 놓아도 텍스트 입력을 열지 않고 원본 비교 중에는 지우지 않는다', async ({ page }) => {
  const { send } = await board(page)
  await button(page, '텍스트').click()
  await send('pointerdown', 0.2, 0, 3, 0.5)
  await send('pointermove', 0.3, -1, 3, 0.5)
  await send('pointermove', 0.3, 2, 1, 0.5)
  await send('pointerup', 0.35, 0, 0)
  await expect(layers(page).first()).toHaveText('지우개')
  await expect(page.getByLabel('텍스트 내용')).toHaveCount(0)
  await expect(button(page, '텍스트')).toHaveAttribute('aria-pressed', 'true')

  await button(page, '원본 비교').click()
  await send('pointerdown', 0.2, 2, 3, 0.5)
  await send('pointerup', 0.2, 0, 0)
  await expect(layers(page)).toHaveCount(3)
  await expect(button(page, '원본 비교')).toHaveAttribute('aria-pressed', 'true')
})

test('지우개 팁과 버튼 비트는 펜에만 적용한다', async ({ page }) => {
  const { send, canvas } = await board(page)
  for (const [button, buttons] of [
    [5, 1],
    [0, 32],
    [0, 3],
    [2, 1],
  ]) {
    await send('pointerdown', 0.2, button, buttons, 0.5)
    await send('pointermove', 0.25, -1, buttons, 0.5)
    await send('pointerup', 0.25, button, 0)
  }
  await expect(layers(page).filter({ hasText: '지우개' })).toHaveCount(4)
  await expect(layers(page)).toHaveCount(6)
  await canvas.click({ button: 'right' })
  await expect(layers(page)).toHaveCount(6)
  await canvas.click()
  await canvas.tap()
  await expect(layers(page)).toHaveCount(8)
  expect((await layers(page).allTextContents()).slice(0, 2)).toEqual(['펜', '펜'])
})
