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
const tool = (p: Page, name: string) => p.locator('.toolbar').getByRole('button', { name, exact: true })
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
  await expect(layers(page).first()).toHaveText('형광펜')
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
  await expect(layers(page)).toHaveCount(3)
  await send('pointermove', 0.45, -1, 2)
  await send('pointermove', 0.45, 0, 3, 0.6)
  await send('pointermove', 0.55, -1, 3, 0.6)
  await send('pointerup', 0.55, 0, 0)
  await expect(layers(page)).toHaveCount(3)
  await expect(layers(page).first()).toHaveText('펜')
  expect(await pixel(0.2)).not.toEqual(marked)
  expect(await pixel(0.35)).toEqual(marked)
  expect(await pixel(0.5)).not.toEqual(marked)
})

test('앱에서 호버 버튼은 도구만 바꾸고 접촉 중 버튼을 놓아도 펜을 뗄 때까지 지운다', async ({ page }) => {
  const { send, pixel } = await board(page)
  const press = (detail: boolean) =>
    page.evaluate(
      (detail) => window.dispatchEvent(new CustomEvent('tabletcontrol:pen-button', { detail })),
      detail,
    )
  const eraser = tool(page, '지우개')
  const base = await pixel(0.39)
  await send('pointerdown', 0.15, 0, 1, 0.6)
  await send('pointermove', 0.5, -1, 1, 0.6)
  await send('pointerup', 0.5, 0, 0)
  await press(true)
  await expect(eraser).toHaveAttribute('aria-pressed', 'true')
  expect(await pixel(0.39)).not.toEqual(base)
  await press(false)
  await expect(tool(page, '펜')).toHaveAttribute('aria-pressed', 'true')
  await press(true)
  await send('pointerdown', 0.2, 0, 1, 0.5)
  await press(false)
  await send('pointermove', 0.45, -1, 1, 0.6)
  await expect(eraser).toHaveAttribute('aria-pressed', 'true')
  await send('pointerup', 0.45, 0, 0)
  expect(await pixel(0.39)).toEqual(base)
  await expect(tool(page, '펜')).toHaveAttribute('aria-pressed', 'true')
  await send('pointerdown', 0.39, 0, 1, 0.6)
  await send('pointerup', 0.39, 0, 0)
  expect(await pixel(0.39)).not.toEqual(base)
})

test('형광펜에서 지우개로 전환하면 버튼을 놓아도 계속 지우고 한 번에 실행 취소한다', async ({ page }) => {
  const { send, pixel } = await board(page)
  await button(page, '형광펜').click()
  const base = await pixel(0.25)
  const before = await pixel(0.16)
  await send('pointerdown', 0.1, 0, 1, 0.6)
  await send('pointermove', 0.3, -1, 1, 0.6)
  await expect.poll(() => pixel(0.25)).not.toEqual(base)
  await send('pointermove', 0.3, 2, 3, 0.6)
  await send('pointermove', 0.2, -1, 3, 0.6)
  await expect.poll(() => pixel(0.25)).toEqual(base)
  await send('pointermove', 0.2, 2, 1, 0.6)
  await send('pointermove', 0.15, -1, 1, 0.6)
  await expect(tool(page, '지우개')).toHaveAttribute('aria-pressed', 'true')
  await send('pointerup', 0.15, 0, 0)
  await expect(layers(page)).toHaveCount(3)
  await expect(layers(page).first()).toHaveText('형광펜')
  expect(await pixel(0.16)).toEqual(before)
  expect(await pixel(0.25)).toEqual(base)
  await button(page, '실행 취소').click()
  await expect(layers(page)).toHaveCount(2)
  await button(page, '다시 실행').click()
  await expect(layers(page)).toHaveCount(3)
  expect(await pixel(0.16)).toEqual(before)
  expect(await pixel(0.25)).toEqual(base)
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
  await send('pointerdown', 0.2, 0, 1, 0.5)
  await send('pointerup', 0.2, 0, 0)
  await button(page, '텍스트').click()
  await send('pointerdown', 0.2, 0, 3, 0.5)
  await send('pointermove', 0.3, -1, 3, 0.5)
  await send('pointermove', 0.3, 2, 1, 0.5)
  await send('pointerup', 0.35, 0, 0)
  await expect(layers(page).first()).toHaveText('펜')
  await expect(page.getByLabel('텍스트 내용')).toHaveCount(0)
  await expect(button(page, '텍스트')).toHaveAttribute('aria-pressed', 'true')

  await button(page, '원본 비교').click()
  await send('pointerdown', 0.2, 2, 3, 0.5)
  await send('pointerup', 0.2, 0, 0)
  await expect(layers(page)).toHaveCount(3)
  await expect(button(page, '원본 비교')).toHaveAttribute('aria-pressed', 'true')
})

test('지우개 팁과 버튼 비트는 펜에만 적용한다', async ({ page }) => {
  const { send, canvas, pixel } = await board(page)
  const base = await pixel(0.22)
  for (const [button, buttons] of [
    [5, 1],
    [0, 32],
    [0, 3],
    [2, 1],
  ]) {
    await send('pointerdown', 0.2, 0, 1, 0.5)
    await send('pointermove', 0.25, -1, 1, 0.5)
    await send('pointerup', 0.25, 0, 0)
    expect(await pixel(0.22)).not.toEqual(base)
    await send('pointerdown', 0.2, button, buttons, 0.5)
    await send('pointermove', 0.25, -1, buttons, 0.5)
    await send('pointerup', 0.25, button, 0)
    expect(await pixel(0.22)).toEqual(base)
  }
  await expect(layers(page).filter({ hasText: '지우개' })).toHaveCount(0)
  await expect(layers(page)).toHaveCount(3)
  await canvas.click({ button: 'right' })
  await expect(layers(page)).toHaveCount(3)
  await canvas.click()
  await canvas.tap()
  await expect(layers(page)).toHaveCount(3)
  await expect(layers(page).first()).toHaveText('펜')
})

test('옆 버튼 접촉이 이동으로 시작되거나 호버 뒤 버튼 비트가 빠져도 지우개 굵기를 쓴다', async ({ page }) => {
  const { send, pixel } = await board(page)
  const eraser = tool(page, '지우개')
  const base = await pixel(0.25)
  await send('pointerdown', 0.25, 0, 1, 0.6)
  await send('pointerup', 0.25, 0, 0)
  expect(await pixel(0.25)).not.toEqual(base)

  // The pen is 8px wide. The default 48px eraser reaches a mark 15px away.
  await send('pointermove', 0.26, -1, 3, 0.5)
  await expect(eraser).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => pixel(0.25)).toEqual(base)
  await send('pointerup', 0.26, 0, 0)
  await expect(tool(page, '펜')).toHaveAttribute('aria-pressed', 'true')
  await button(page, '실행 취소').click()

  await send('pointerdown', 0.1, 2, 2)
  await expect(eraser).toHaveAttribute('aria-pressed', 'true')
  expect(await pixel(0.25)).not.toEqual(base)
  await send('pointermove', 0.21, -1, 1, 0.5)
  await send('pointermove', 0.29, -1, 1, 0.5)
  await send('pointerup', 0.29, 0, 0)
  await expect(layers(page).first()).toHaveText('펜')
  expect(await pixel(0.25)).toEqual(base)
  await expect(tool(page, '펜')).toHaveAttribute('aria-pressed', 'true')
})

test('패널을 접고 선택한 레이어별 삭제를 S펜에도 적용하고 취소·복구한다', async ({ page }) => {
  const { send, pixel } = await board(page)
  const base = await pixel(0.11)
  for (const x of [0.11, 0.23, 0.38]) {
    await button(page, '레이어 추가').click()
    await send('pointerdown', x, 0, 1, 0.6)
    await send('pointermove', x + 0.06, -1, 1, 0.6)
    await send('pointerup', x + 0.06, 0, 0)
  }
  await button(page, '패널 접기').tap()
  await tool(page, '지우개').tap()
  await expect(button(page, '영역 삭제')).toHaveAttribute('aria-pressed', 'true')
  await button(page, '레이어별 삭제').tap()
  await expect(button(page, '영역 삭제')).toBeHidden()
  await button(page, '패널 펼치기').tap()
  await button(page, '형광펜').click()
  await send('pointerdown', 0.16, 5, 32, 0.5)
  await expect.poll(() => pixel(0.11)).toEqual(base)
  await send('pointercancel', 0.16, 0, 0)
  await expect.poll(() => pixel(0.11)).not.toEqual(base)
  await expect(layers(page)).toHaveCount(5)
  await send('pointerdown', 0.16, 5, 32, 0.5)
  await send('pointermove', 0.34, -1, 32, 0.5)
  await send('pointerup', 0.34, 5, 0)
  await expect(layers(page)).toHaveCount(3)
  await expect(button(page, '형광펜')).toHaveAttribute('aria-pressed', 'true')
  await button(page, '실행 취소').click()
  await expect(layers(page)).toHaveCount(5)
  await button(page, '다시 실행').click()
  await expect(layers(page)).toHaveCount(3)
  await button(page, '파일 메뉴').click()
  await expect(page.getByText(/마지막 작업 하나가 자동 저장됩니다/)).toBeVisible()
  await page.reload()
  await tool(page, '지우개').click()
  await expect(button(page, '레이어별 삭제')).toHaveAttribute('aria-pressed', 'true')
  await button(page, '영역 삭제').click()
  await page.locator('.art canvas').click()
  await expect(layers(page).first()).toHaveText('레이어 3')
})

test('레이어별 지우개는 빈 곳과 영역 삭제된 부분, 잠금·숨김 레이어를 건너뛴다', async ({ page }) => {
  const { send, pixel } = await board(page)
  await send('pointerdown', 0.1, 0, 1, 0.5)
  await send('pointermove', 0.42, -1, 1, 0.5)
  await send('pointerup', 0.42, 0, 0)
  const marked = await pixel(0.25)
  await tool(page, '지우개').click()
  await button(page, '영역 삭제').click()
  await send('pointerdown', 0.18, 0, 1, 0.5)
  await send('pointermove', 0.32, -1, 1, 0.5)
  await send('pointerup', 0.32, 0, 0)
  await tool(page, '지우개').click()
  await button(page, '레이어별 삭제').click()
  const tap = async (x: number) => {
    await send('pointerdown', x, 0, 1, 0.5)
    await send('pointerup', x, 0, 0)
  }
  await tap(0.25)
  await tap(0.05)
  await expect(layers(page)).toHaveCount(3)
  expect(await pixel(0.25)).not.toEqual(marked)
  await button(page, '실행 취소').click()
  await expect(layers(page)).toHaveCount(3)
  expect(await pixel(0.25)).toEqual(marked)
  await button(page, '잠금 · 펜').click()
  await tap(0.25)
  await button(page, '잠금 해제 · 펜').click()
  await button(page, '숨기기 · 펜').click()
  await tap(0.25)
  await button(page, '표시 · 펜').click()
  await tap(0.25)
  await expect(layers(page)).toHaveCount(2)
})

test('레이어별 삭제는 빈 도형의 안쪽을 건너뛰고 테두리에 닿으면 전체를 지운다', async ({ page }) => {
  const { canvas } = await board(page)
  await tool(page, '사각형').click()
  const r = (await canvas.boundingBox())!
  await page.mouse.move(r.x + 50, r.y + 60)
  await page.mouse.down()
  await page.mouse.move(r.x + 210, r.y + 190)
  await page.mouse.up()
  await tool(page, '지우개').click()
  await button(page, '레이어별 삭제').click()
  await canvas.tap({ position: { x: 130, y: 125 } })
  await expect(layers(page).first()).toHaveText('사각형')
  await canvas.tap({ position: { x: 210, y: 125 } })
  await expect(layers(page)).toHaveCount(2)
})

test('한 획에서 레이어별 삭제로 바꾸면 다음 접촉부터 다시 그린다', async ({ page }) => {
  const { send, pixel } = await board(page)
  await tool(page, '지우개').click()
  await button(page, '레이어별 삭제').click()
  await tool(page, '펜').click()
  const base = await pixel(0.15)
  await send('pointerdown', 0.1, 0, 1, 0.5)
  await send('pointermove', 0.2, -1, 1, 0.5)
  await expect.poll(() => pixel(0.15)).not.toEqual(base)
  await send('pointermove', 0.2, -1, 32, 0.5)
  await expect.poll(() => pixel(0.15)).toEqual(base)
  await send('pointermove', 0.33, -1, 1, 0.5)
  await send('pointerup', 0.4, 0, 0)
  await expect(layers(page)).toHaveCount(2)
  await expect(tool(page, '펜')).toHaveAttribute('aria-pressed', 'true')
  await send('pointerdown', 0.4, 0, 1, 0.5)
  await send('pointerup', 0.4, 0, 0)
  await expect(layers(page)).toHaveCount(3)
  await expect(layers(page).first()).toHaveText('펜')
  await button(page, '실행 취소').click()
  await expect(layers(page)).toHaveCount(2)
})

test('펜을 뗀 뒤 텍스트 추가가 유지되고 손가락으로 한 번 눌러서도 바로 입력한다', async ({ page }) => {
  const { send, canvas } = await board(page)
  await tool(page, '텍스트').tap()
  const dialog = page.getByRole('dialog', { name: '텍스트 추가' })
  const field = page.getByLabel('텍스트 내용')
  await send('pointerdown', 0.1, 0, 1, 0.5)
  await expect(dialog).toHaveCount(0)
  await send('pointercancel', 0.1, 0, 0)
  await expect(dialog).toHaveCount(0)
  await send('pointerdown', 0.1, 0, 1, 0.5)
  await send('pointerup', 0.1, 0, 0)
  await expect(field).toBeFocused()
  // Some tablet WebViews retarget the original compatibility click to the new backdrop.
  await dialog.dispatchEvent('click')
  await expect(field).toBeFocused()
  await page.keyboard.insertText('버튼 위치')
  await button(page, '텍스트 적용').tap()
  await expect(layers(page).first()).toHaveText('버튼 위치')
  await tool(page, '텍스트').tap()
  await canvas.tap({ position: { x: 12, y: 24 } })
  await expect(field).toBeFocused()
  await page.keyboard.insertText('간격 수정')
  await button(page, '텍스트 적용').tap()
  await expect(dialog).toHaveCount(0)
  await button(page, '텍스트 수정').tap()
  await expect(field).toHaveValue('간격 수정')
})

test('새 창의 닫기 버튼이 나타날 자리를 탭해도 입력창이 유지된다', async ({ page }) => {
  await page.setViewportSize({ width: 1320, height: 860 })
  const { canvas } = await board(page)
  await tool(page, '텍스트').tap()
  await canvas.tap({ position: { x: 40, y: 50 } })
  const close = button(page, '닫기')
  const r = (await close.boundingBox())!
  await close.tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const point = { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  expect(await canvas.evaluate((c, p) => document.elementFromPoint(p.x, p.y) === c, point)).toBe(true)
  await page.touchscreen.tap(point.x, point.y)
  await expect(page.getByLabel('텍스트 내용')).toBeFocused()
  await close.tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('클릭 이벤트가 없는 펜 입력으로도 모달 밖을 눌렀다 떼면 닫힌다', async ({ page }) => {
  const { canvas } = await board(page)
  await tool(page, '텍스트').tap()
  await canvas.tap({ position: { x: 40, y: 60 } })
  const dialog = page.getByRole('dialog', { name: '텍스트 추가' })
  const text = page.getByLabel('텍스트 내용')
  await expect(text).toBeFocused()
  await text.fill('입력 중')
  const pen = (type: string, pointerId = 77) =>
    dialog.dispatchEvent(type, {
      pointerType: 'pen',
      pointerId,
      isPrimary: true,
      button: 0,
      buttons: type === 'pointerdown' ? 1 : 0,
      clientX: 12,
      clientY: 180,
    })
  await pen('pointerup')
  await pen('pointerdown')
  await pen('pointercancel')
  await pen('pointerup')
  await expect(text).toHaveValue('입력 중')
  await pen('pointerdown')
  await pen('pointerup', 78)
  await expect(text).toHaveValue('입력 중')
  await pen('pointerup')
  await expect(dialog).toHaveCount(0)
  await expect(layers(page)).toHaveCount(2)
})

test('창 안을 누르거나 경계를 넘어 드래그하면 유지되고 바깥 탭은 뒤의 도구를 실행하지 않는다', async ({
  page,
}) => {
  await board(page)
  const dialog = page.getByRole('dialog', { name: '화면 가져오기' })
  const arrow = tool(page, '화살표')
  const point = (await arrow.boundingBox())!
  const x = point.x + point.width / 2,
    y = point.y + point.height / 2
  await button(page, '파일 메뉴').tap()
  await dialog.locator('h2').tap()
  const bounds = (await dialog.boundingBox())!
  await page.mouse.move(bounds.x + 24, bounds.y + 26)
  await page.mouse.down()
  await page.mouse.move(x, y, { steps: 5 })
  await page.mouse.up()
  await expect(dialog).toBeVisible()
  await page.mouse.down()
  await page.mouse.move(bounds.x + 24, bounds.y + 26, { steps: 5 })
  await page.mouse.up()
  await expect(dialog).toBeVisible()
  await page.touchscreen.tap(x, y)
  await expect(dialog).toHaveCount(0)
  await expect(tool(page, '펜')).toHaveAttribute('aria-pressed', 'true')
  await button(page, '파일 메뉴').click()
  await dialog.getByRole('button', { name: '연결 가이드' }).click()
  await expect(page.getByRole('dialog', { name: '연결 가이드' })).toBeVisible()
  await page.mouse.click(x, y)
  await expect(page.getByRole('dialog', { name: '연결 가이드' })).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await page.mouse.click(x, y)
  await expect(dialog).toHaveCount(0)
  await expect(tool(page, '펜')).toHaveAttribute('aria-pressed', 'true')
})
